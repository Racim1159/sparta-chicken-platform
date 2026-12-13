import type { Env } from "../env";
import { newId, randomToken } from "../lib/crypto";
import { first, run } from "../lib/db";
import { badRequest, conflict, notFound } from "../lib/errors";
import { getSetting } from "../lib/settings";
import { enqueueNotification } from "./notifications";

/**
 * Attribue les points d'une commande terminée, une seule fois (index unique user/kind/reference + orders.loyalty_awarded_at).
 * Base : sous-total moins réductions (hors taxes, livraison et pourboire), en dollars entiers.
 */
export async function awardOrderPoints(env: Env, orderId: string): Promise<number> {
  const rules = await getSetting(env.DB, "loyalty.rules");
  if (!rules.enabled) return 0;
  const o = await first<{ user_id: string | null; subtotal_cents: number; discount_cents: number; status: string; loyalty_awarded_at: number | null }>(env.DB,
    "SELECT user_id, subtotal_cents, discount_cents, status, loyalty_awarded_at FROM orders WHERE id = ?", orderId);
  if (!o?.user_id || o.status !== "completed" || o.loyalty_awarded_at) return 0;
  const points = Math.floor((o.subtotal_cents - o.discount_cents) / 100) * rules.pointsPerDollar;
  const now = Date.now();
  const stmts = [
    env.DB.prepare("INSERT OR IGNORE INTO loyalty_accounts (user_id, updated_at) VALUES (?, ?)").bind(o.user_id, now),
    env.DB.prepare("UPDATE orders SET loyalty_awarded_at = ? WHERE id = ? AND loyalty_awarded_at IS NULL").bind(now, orderId),
    env.DB.prepare("INSERT INTO loyalty_transactions (id, user_id, order_id, kind, points, reference, note, created_at) VALUES (?, ?, ?, 'earn', ?, ?, 'Commande', ?)")
      .bind(newId("lyt"), o.user_id, orderId, points, `order:${orderId}`, now),
    env.DB.prepare("UPDATE loyalty_accounts SET points_balance = points_balance + ?, lifetime_points = lifetime_points + ?, orders_count = orders_count + 1, updated_at = ? WHERE user_id = ?")
      .bind(points, points, now, o.user_id),
  ];
  try {
    await env.DB.batch(stmts);
  } catch (e) {
    if (String((e as Error).message).includes("UNIQUE")) return 0; // déjà attribué
    throw e;
  }
  if (rules.milestoneEvery > 0 && rules.milestonePoints > 0) {
    const acc = await first<{ orders_count: number }>(env.DB, "SELECT orders_count FROM loyalty_accounts WHERE user_id = ?", o.user_id);
    if (acc && acc.orders_count % rules.milestoneEvery === 0) await grantPoints(env, o.user_id, "milestone", rules.milestonePoints, `milestone:${acc.orders_count}`, `Récompense ${acc.orders_count} commandes`);
  }
  return points;
}

export async function grantPoints(env: Env, userId: string, kind: "welcome" | "birthday" | "milestone" | "adjust", points: number, reference: string | null, note: string, actorId: string | null = null) {
  const now = Date.now();
  try {
    await env.DB.batch([
      env.DB.prepare("INSERT OR IGNORE INTO loyalty_accounts (user_id, updated_at) VALUES (?, ?)").bind(userId, now),
      env.DB.prepare("INSERT INTO loyalty_transactions (id, user_id, kind, points, reference, note, actor_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(newId("lyt"), userId, kind, points, reference, note, actorId, now),
      env.DB.prepare("UPDATE loyalty_accounts SET points_balance = points_balance + ?, lifetime_points = lifetime_points + MAX(?, 0), updated_at = ? WHERE user_id = ?")
        .bind(points, points, now, userId),
    ]);
    return true;
  } catch (e) {
    const m = String((e as Error).message);
    if (m.includes("UNIQUE")) return false;
    if (m.includes("points_balance >= 0")) throw conflict("insufficient_points", "Solde de points insuffisant.");
    throw e;
  }
}

/** Échange de points contre un coupon personnel à usage unique. */
export async function redeemReward(env: Env, userId: string, rewardId: string) {
  const rules = await getSetting(env.DB, "loyalty.rules");
  if (!rules.enabled) throw conflict("loyalty_disabled", "Le programme de fidélité n'est pas actif.");
  const r = await first<{ id: string; name_fr: string; points_cost: number; reward_kind: "fixed" | "percent" | "free_delivery"; value: number; valid_days: number; active: number }>(env.DB,
    "SELECT * FROM loyalty_rewards WHERE id = ?", rewardId);
  if (!r || !r.active) throw notFound("Récompense introuvable.");
  const code = `SPARTA-${randomToken(6).toUpperCase().replace(/[^A-Z0-9]/g, "X")}`;
  const couponId = newId("cpn");
  const now = Date.now();
  try {
    await env.DB.batch([
      env.DB.prepare("UPDATE loyalty_accounts SET points_balance = points_balance - ?, updated_at = ? WHERE user_id = ?").bind(r.points_cost, now, userId),
      env.DB.prepare("INSERT INTO loyalty_transactions (id, user_id, kind, points, reference, note, created_at) VALUES (?, ?, 'redeem', ?, ?, ?, ?)")
        .bind(newId("lyt"), userId, -r.points_cost, `redeem:${couponId}`, r.name_fr, now),
      env.DB.prepare(`INSERT INTO coupons (id, code, description, kind, value, starts_at, ends_at, max_redemptions, per_customer_limit, user_id, source, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, ?, 'loyalty', ?, ?)`).bind(couponId, code, r.name_fr, r.reward_kind, r.value, now, now + r.valid_days * 86400e3, userId, now, now),
    ]);
  } catch (e) {
    if (String((e as Error).message).includes("points_balance >= 0")) throw badRequest("insufficient_points", "Solde de points insuffisant.");
    throw e;
  }
  const u = await first<{ email: string; locale: string; first_name: string }>(env.DB, "SELECT email, locale, first_name FROM users WHERE id = ?", userId);
  if (u) await enqueueNotification(env, { userId, audience: "customer", channel: "email", recipient: u.email, template: "reward_coupon", payload: { code, name: u.first_name, locale: u.locale, reward: r.name_fr } });
  return { code, expiresAt: now + r.valid_days * 86400e3 };
}

export { run };
