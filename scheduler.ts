import type { Env } from "../env";
import { newId } from "../lib/crypto";
import { all, first, run } from "../lib/db";
import { getSetting } from "../lib/settings";
import { addDays, toLocal } from "../lib/time";
import { ensureAssignment } from "../routes/ops";
import { awardOrderPoints, grantPoints } from "./loyalty";
import { enqueueNotification } from "./notifications";
import { transitionOrder } from "./orders";
import { placeRecurringOrder } from "./recurring";

const UNPAID_CARD_TIMEOUT_MS = 30 * 60e3;
const AUTO_COMPLETE_AFTER_MS = 20 * 60e3;

/**
 * Traitement exécuté chaque minute (Cron Trigger). Chaque étape est idempotente : si deux exécutions se chevauchent,
 * les mises à jour conditionnelles (… WHERE released_at IS NULL) garantissent qu'une commande n'est traitée qu'une fois.
 */
export async function runMinuteJobs(env: Env, now = Date.now()) {
  const report = { released: 0, reminders: 0, expiredUnpaid: 0, completed: 0, retried: 0, reservationReminders: 0, noShows: 0, recurring: 0 };
  const db = env.DB;

  // 1) Commandes programmées : envoi en cuisine au bon moment (heure de remise − préparation − trajet − marge).
  const due = await all<{ order_id: string; fulfillment: string; status: string; payment_method: string; payment_status: string }>(db,
    `SELECT s.order_id, o.fulfillment, o.status, o.payment_method, o.payment_status FROM scheduled_orders s JOIN orders o ON o.id = s.order_id
     WHERE s.released_at IS NULL AND s.release_at <= ? LIMIT 200`, now);
  for (const d of due) {
    const res = await run(db, "UPDATE scheduled_orders SET released_at = ? WHERE order_id = ? AND released_at IS NULL", now, d.order_id);
    if (!res.meta.changes) continue;
    if (["cancelled", "rejected"].includes(d.status)) continue;
    await run(db, "INSERT INTO order_events (id, order_id, from_status, to_status, note, internal, created_at) VALUES (?, ?, ?, ?, 'Envoyée en cuisine (commande programmée)', 1, ?)",
      newId("oev"), d.order_id, d.status, d.status, now);
    await run(db, "UPDATE orders SET updated_at = ? WHERE id = ?", now, d.order_id);
    if (d.fulfillment === "delivery") await ensureAssignment(db, d.order_id, null);
    await enqueueNotification(env, { audience: "staff", channel: "internal", template: "staff_scheduled_released", payload: { orderId: d.order_id }, dedupeKey: `released:${d.order_id}` });
    report.released++;
  }

  // 2) Rappels client avant une commande programmée.
  const reminders = await all<{ order_id: string; number: number; customer_email: string; customer_phone: string; user_id: string | null; locale: string; customer_name: string; scheduled_for: number }>(db,
    `SELECT s.order_id, o.number, o.customer_email, o.customer_phone, o.user_id, o.locale, o.customer_name, s.scheduled_for FROM scheduled_orders s JOIN orders o ON o.id = s.order_id
     WHERE s.reminder_at IS NOT NULL AND s.reminder_at <= ? AND s.reminder_sent_at IS NULL AND o.status NOT IN ('cancelled','rejected')
       AND (o.payment_method != 'card' OR o.payment_status = 'paid') LIMIT 200`, now);
  for (const r of reminders) {
    const res = await run(db, "UPDATE scheduled_orders SET reminder_sent_at = ? WHERE order_id = ? AND reminder_sent_at IS NULL", now, r.order_id);
    if (!res.meta.changes) continue;
    const payload = { orderId: r.order_id, number: r.number, name: r.customer_name, locale: r.locale, promisedAt: r.scheduled_for };
    await enqueueNotification(env, { userId: r.user_id, audience: "customer", channel: "email", recipient: r.customer_email, template: "order_reminder", payload, dedupeKey: `reminder:${r.order_id}` });
    await enqueueNotification(env, { userId: r.user_id, audience: "customer", channel: "sms", recipient: r.customer_phone, template: "order_reminder", payload, dedupeKey: `reminder:sms:${r.order_id}` });
    report.reminders++;
  }

  // 3) Commandes par carte jamais payées : annulées après 30 min (créneau et stock libérés).
  const unpaid = await all<{ id: string }>(db,
    "SELECT id FROM orders WHERE payment_method = 'card' AND payment_status IN ('pending','failed') AND status = 'received' AND created_at < ? LIMIT 100", now - UNPAID_CARD_TIMEOUT_MS);
  for (const o of unpaid) {
    try { await transitionOrder(env, o.id, "cancelled", null, "Paiement non complété"); report.expiredUnpaid++; } catch { /* modifiée entre-temps */ }
  }

  // 4) Commandes livrées → terminées (puis points de fidélité).
  const delivered = await all<{ id: string }>(db, "SELECT id FROM orders WHERE status = 'delivered' AND updated_at < ? LIMIT 100", now - AUTO_COMPLETE_AFTER_MS);
  for (const o of delivered) {
    try { await transitionOrder(env, o.id, "completed", null, null); report.completed++; } catch { /* ignoré */ }
  }
  const toAward = await all<{ id: string }>(db, "SELECT id FROM orders WHERE status = 'completed' AND loyalty_awarded_at IS NULL AND user_id IS NOT NULL AND completed_at > ? LIMIT 100", now - 7 * 86400e3);
  for (const o of toAward) await awardOrderPoints(env, o.id);

  // 5) Relance des notifications en échec (repli si la file a perdu un message).
  const retry = await all<{ id: string }>(db,
    "SELECT id FROM notifications WHERE status IN ('queued','failed') AND next_attempt_at IS NOT NULL AND next_attempt_at <= ? AND created_at < ? AND channel != 'internal' LIMIT 50",
    now, now - 60e3);
  for (const n of retry) { await env.JOBS.send({ type: "notification.send", notificationId: n.id }); report.retried++; }

  // 6) Réservations : rappels et absences.
  const resRules = await getSetting(db, "reservations.rules");
  const resReminders = await all<{ id: string; name: string; email: string; phone: string; party_size: number; local_date: string; local_time: string; locale: string; user_id: string | null }>(db,
    `SELECT id, name, email, phone, party_size, local_date, local_time, locale, user_id FROM reservations
     WHERE status = 'confirmed' AND reminder_sent_at IS NULL AND starts_at - ? <= ? AND starts_at > ? LIMIT 100`, resRules.reminderHoursBefore * 3600e3, now, now);
  for (const r of resReminders) {
    const res = await run(db, "UPDATE reservations SET reminder_sent_at = ? WHERE id = ? AND reminder_sent_at IS NULL", now, r.id);
    if (!res.meta.changes) continue;
    const payload = { name: r.name, partySize: r.party_size, date: r.local_date, time: r.local_time, locale: r.locale };
    await enqueueNotification(env, { userId: r.user_id, audience: "customer", channel: "email", recipient: r.email, template: "reservation_reminder", payload, dedupeKey: `res_reminder:${r.id}` });
    await enqueueNotification(env, { userId: r.user_id, audience: "customer", channel: "sms", recipient: r.phone, template: "reservation_reminder", payload, dedupeKey: `res_reminder:sms:${r.id}` });
    report.reservationReminders++;
  }
  const late = await run(db, "UPDATE reservations SET status = 'late', updated_at = ? WHERE status = 'confirmed' AND starts_at + ? < ?", now, resRules.lateGraceMin * 60e3, now);
  report.noShows = late.meta.changes ?? 0;

  // 7) Commandes récurrentes dues aujourd'hui (créées comme commandes programmées).
  const today = toLocal(now).date;
  // Créées la veille pour respecter les délais de préparation et les créneaux.
  const recurring = await all<{ id: string }>(db, "SELECT id FROM recurring_orders WHERE active = 1 AND next_run_date <= ? LIMIT 20", addDays(today, 1));
  for (const r of recurring) { if (await placeRecurringOrder(env, r.id, now)) report.recurring++; }

  return report;
}

/** Traitement quotidien : anniversaires (points), purge des sessions et limites expirées. */
export async function runDailyJobs(env: Env, now = Date.now()) {
  const db = env.DB;
  const rules = await getSetting(db, "loyalty.rules");
  let birthdays = 0;
  if (rules.enabled && rules.birthdayPoints > 0) {
    const local = toLocal(now);
    const mmdd = local.date.slice(5);
    const users = await all<{ user_id: string }>(db,
      "SELECT c.user_id FROM customers c JOIN users u ON u.id = c.user_id WHERE c.birthday = ? AND u.status = 'active'", mmdd);
    for (const u of users) {
      if (await grantPoints(env, u.user_id, "birthday", rules.birthdayPoints, `birthday:${local.date.slice(0, 4)}`, "Joyeux anniversaire !")) birthdays++;
    }
  }
  await run(db, "DELETE FROM sessions WHERE expires_at < ?", now - 7 * 86400e3);
  await run(db, "DELETE FROM rate_limits WHERE window_start < ?", Math.floor(now / 1000) - 2 * 86400);
  await run(db, "DELETE FROM carts WHERE expires_at < ?", now);
  return { birthdays };
}

export { first };
