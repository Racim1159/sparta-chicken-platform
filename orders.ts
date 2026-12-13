import type { Env } from "../env";
import { newId, randomToken, sha256Hex } from "../lib/crypto";
import { all, first } from "../lib/db";
import { badRequest, conflict, notFound, unavailable } from "../lib/errors";
import { getSetting } from "../lib/settings";
import { toLocal } from "../lib/time";
import { isOpenAt, hoursConfigured } from "./hours";
import { quoteDelivery, type DeliveryQuote } from "./delivery";
import { computeTotals, ingredientNeeds, loadCoupon, priceLines, type CartLineInput, type PricedLine, type Totals } from "./pricing";
import { availableSlots, type Fulfillment } from "./slots";
import { enqueueNotification } from "./notifications";
import { smsWorthy } from "./messaging";

export type OrderStatus =
  | "received" | "payment_confirmed" | "accepted" | "preparing" | "ready" | "driver_assigned"
  | "picked_up" | "en_route" | "delivered" | "completed" | "cancelled" | "rejected";

export type PaymentMethod = "card" | "cash_on_delivery" | "pay_at_pickup";

export interface PlaceOrderInput {
  items: CartLineInput[];
  fulfillment: Fulfillment;
  timing: "asap" | "scheduled";
  scheduledDate?: string;
  scheduledTime?: string;
  address?: { streetNumber: string; street: string; apartment?: string; city: string; postalCode: string; instructions?: string };
  customer: { name: string; email: string; phone: string };
  paymentMethod: PaymentMethod;
  couponCode?: string;
  tipCents?: number;
  notes?: string;
  locale: "fr" | "en" | "ar";
  idempotencyKey: string;
}

export interface Quote {
  lines: PricedLine[]; totals: Totals; delivery: DeliveryQuote | null; coupon: { code: string; kind: string } | null;
  promisedAt: number; slot: { date: string; time: string; startsAt: number } | null; releaseAt: number | null; prepMinutes: number;
}

/** Transitions autorisées. Toute autre transition est refusée côté serveur. */
const TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  received: ["payment_confirmed", "accepted", "rejected", "cancelled"],
  payment_confirmed: ["accepted", "rejected", "cancelled"],
  accepted: ["preparing", "cancelled"],
  preparing: ["ready", "cancelled"],
  ready: ["driver_assigned", "picked_up", "cancelled"],
  driver_assigned: ["picked_up", "cancelled"],
  picked_up: ["en_route", "completed"],
  en_route: ["delivered"],
  delivered: ["completed"],
  completed: [],
  cancelled: [],
  rejected: [],
};

export function canTransition(from: OrderStatus, to: OrderStatus, fulfillment: Fulfillment): boolean {
  if (!TRANSITIONS[from].includes(to)) return false;
  if (fulfillment === "pickup" && ["driver_assigned", "en_route", "delivered"].includes(to)) return false;
  return true;
}

async function kitchenLoad(db: D1Database): Promise<number> {
  const r = await first<{ n: number }>(db,
    `SELECT COUNT(*) AS n FROM orders o LEFT JOIN scheduled_orders s ON s.order_id = o.id
     WHERE o.status IN ('received','payment_confirmed','accepted','preparing')
       AND (s.order_id IS NULL OR s.released_at IS NOT NULL)
       AND (o.payment_method != 'card' OR o.payment_status = 'paid')`);
  return r?.n ?? 0;
}

/** Devis complet côté serveur (utilisé par le panier, le paiement et la création de commande). */
export async function buildQuote(env: Env, input: Omit<PlaceOrderInput, "customer" | "paymentMethod" | "idempotencyKey"> & {
  userId: string | null; email: string | null; now?: number;
}): Promise<Quote> {
  const now = input.now ?? Date.now();
  const lines = await priceLines(env.DB, input.items, input.locale, now);
  const prepMinutes = Math.max(...lines.map((l) => l.prepMinutes));
  const rules = await getSetting(env.DB, "ordering.rules");

  let delivery: DeliveryQuote | null = null;
  if (input.fulfillment === "delivery") {
    if (!input.address) throw badRequest("address_required", "L'adresse de livraison est requise.");
    delivery = await quoteDelivery(env, {
      line: `${input.address.streetNumber} ${input.address.street}`, city: input.address.city, postalCode: input.address.postalCode,
    });
  }
  const travel = delivery?.travelMinutes ?? 0;

  let promisedAt: number;
  let slot: Quote["slot"] = null;
  let releaseAt: number | null = null;
  if (!(await hoursConfigured(env.DB))) throw unavailable("hours_not_configured", "Les commandes en ligne ouvriront dès que les horaires seront publiés.");
  if (input.timing === "asap") {
    if (!rules.asapEnabled) throw conflict("asap_disabled", "Les commandes immédiates sont suspendues. Vous pouvez programmer votre commande.");
    if (!(await isOpenAt(env.DB, input.fulfillment, now))) {
      throw conflict("closed", "Le restaurant est fermé pour ce service. Programmez votre commande pour plus tard.");
    }
    const load = await kitchenLoad(env.DB);
    const queueMin = Math.floor(load / Math.max(1, rules.kitchenCapacityPer15Min)) * 15;
    if (queueMin >= 90) throw conflict("kitchen_full", "La cuisine est à pleine capacité. Programmez votre commande pour un créneau plus tard.");
    promisedAt = now + (prepMinutes + queueMin + travel) * 60e3;
  } else {
    if (!input.scheduledDate || !input.scheduledTime) throw badRequest("slot_required", "Choisissez une date et une heure.");
    const slots = await availableSlots(env.DB, input.fulfillment, input.scheduledDate, now, Math.max(0, prepMinutes + travel - rules.minLeadMinutes));
    const s = slots.find((x) => x.time === input.scheduledTime);
    if (!s) throw conflict("slot_unavailable", "Ce créneau n'est plus disponible. Choisissez un autre horaire.");
    slot = { date: s.date, time: s.time, startsAt: s.startsAt };
    promisedAt = s.startsAt;
    releaseAt = s.startsAt - (prepMinutes + travel + rules.releaseBufferMin) * 60e3;
  }

  const subtotal = lines.reduce((s, l) => s + l.lineTotalCents, 0);
  const coupon = input.couponCode ? await loadCoupon(env.DB, input.couponCode, { userId: input.userId, email: input.email, subtotalCents: subtotal, at: now }) : null;
  let deliveryFee = delivery?.feeCents ?? 0;
  if (delivery?.freeOverCents !== null && delivery?.freeOverCents !== undefined && subtotal >= delivery.freeOverCents) deliveryFee = 0;
  if (delivery && subtotal < delivery.minOrderCents) {
    throw badRequest("min_order", `Montant minimum pour la livraison : ${(delivery.minOrderCents / 100).toFixed(2)} $.`);
  }
  const tax = await getSetting(env.DB, "tax.quebec");
  const totals = computeTotals({ lines, tax, deliveryFeeCents: deliveryFee, tipCents: input.tipCents ?? 0, coupon });
  return { lines, totals, delivery, coupon: coupon ? { code: coupon.coupon.code, kind: coupon.coupon.kind } : null, promisedAt, slot, releaseAt, prepMinutes };
}

export interface PlacedOrder { id: string; number: number; trackingToken: string | null; status: OrderStatus; totalCents: number; paymentMethod: PaymentMethod; existing: boolean }

/**
 * Crée une commande de manière atomique (un seul lot D1 = une transaction) :
 * commande, lignes, options, historique, réservation du créneau, déduction des stocks, utilisation du coupon.
 * Si le créneau devient complet ou si un ingrédient manque entre-temps, les contraintes CHECK font échouer
 * tout le lot : rien n'est enregistré.
 */
export async function placeOrder(env: Env, input: PlaceOrderInput, userId: string | null): Promise<PlacedOrder> {
  const existing = await first<{ id: string; number: number; status: OrderStatus; total_cents: number; payment_method: PaymentMethod }>(env.DB,
    "SELECT id, number, status, total_cents, payment_method FROM orders WHERE idempotency_key = ?", input.idempotencyKey);
  if (existing) return { id: existing.id, number: existing.number, trackingToken: null, status: existing.status, totalCents: existing.total_cents, paymentMethod: existing.payment_method, existing: true };

  const methods = await getSetting(env.DB, "payments.methods");
  const methodOk = (input.paymentMethod === "card" && methods.card && !!env.STRIPE_SECRET_KEY)
    || (input.paymentMethod === "cash_on_delivery" && methods.cashOnDelivery && input.fulfillment === "delivery")
    || (input.paymentMethod === "pay_at_pickup" && methods.payAtPickup && input.fulfillment === "pickup");
  if (!methodOk) throw badRequest("payment_method_unavailable", "Ce mode de paiement n'est pas disponible pour cette commande.");

  const now = Date.now();
  const q = await buildQuote(env, { ...input, userId, email: input.customer.email, now });

  const needs = await ingredientNeeds(env.DB, q.lines);
  if (needs.size) {
    const ids = [...needs.keys()];
    const stock = await all<{ ingredient_id: string; quantity: number }>(env.DB,
      `SELECT ingredient_id, quantity FROM inventory WHERE ingredient_id IN (${ids.map(() => "?").join(",")})`, ...ids);
    for (const [id, need] of needs) {
      if ((stock.find((s) => s.ingredient_id === id)?.quantity ?? 0) < need) {
        throw conflict("out_of_stock", "Un ou plusieurs produits viennent d'être épuisés. Modifiez votre panier.");
      }
    }
  }

  const id = newId("ord");
  const token = randomToken(24);
  const db = env.DB;
  const a = input.address;
  const rules = await getSetting(db, "ordering.rules");
  const stmts: D1PreparedStatement[] = [];
  let slotId: string | null = null;

  if (q.slot) {
    slotId = `${q.slot.date}_${q.slot.time}_${input.fulfillment}`;
    const cap = input.fulfillment === "delivery" ? rules.slotCapacityDelivery : rules.slotCapacityPickup;
    stmts.push(db.prepare(
      `INSERT INTO delivery_slots (id, local_date, local_time, fulfillment, starts_at, capacity, reserved) VALUES (?, ?, ?, ?, ?, ?, 0)
       ON CONFLICT(local_date, local_time, fulfillment) DO NOTHING`,
    ).bind(slotId, q.slot.date, q.slot.time, input.fulfillment, q.slot.startsAt, cap));
    // Échoue (CHECK reserved <= capacity) si le créneau s'est rempli entre-temps.
    stmts.push(db.prepare("UPDATE delivery_slots SET reserved = reserved + 1 WHERE id = ?").bind(slotId));
  }

  stmts.push(db.prepare(
    `INSERT INTO orders (id, number, user_id, customer_name, customer_email, customer_phone, locale, fulfillment, timing, status,
       payment_method, payment_status, subtotal_cents, discount_cents, delivery_fee_cents, tps_cents, tvq_cents, tip_cents, total_cents,
       coupon_id, address_line, apartment, city, postal_code, delivery_lat, delivery_lng, delivery_zone_id, delivery_distance_m, travel_minutes,
       delivery_instructions, notes, total_calories, nutrition_incomplete, requested_for, promised_at, slot_id, idempotency_key,
       tracking_token_hash, created_at, updated_at)
     VALUES (?, (SELECT COALESCE(MAX(number), 1000) + 1 FROM orders), ?, ?, ?, ?, ?, ?, ?, 'received', ?, ?, ?, ?, ?, ?, ?, ?, ?,
       (SELECT id FROM coupons WHERE code = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    id, userId, input.customer.name, input.customer.email, input.customer.phone, input.locale, input.fulfillment, input.timing,
    input.paymentMethod, input.paymentMethod === "card" ? "pending" : "unpaid",
    q.totals.subtotalCents, q.totals.discountCents, q.totals.deliveryFeeCents, q.totals.tpsCents, q.totals.tvqCents, q.totals.tipCents, q.totals.totalCents,
    q.coupon?.code ?? null,
    a ? `${a.streetNumber} ${a.street}` : null, a?.apartment ?? null, a?.city ?? null, a?.postalCode ?? null,
    q.delivery?.point.lat ?? null, q.delivery?.point.lng ?? null, q.delivery?.zoneId ?? null, q.delivery?.distanceM ?? null, q.delivery?.travelMinutes ?? null,
    a?.instructions ?? null, input.notes?.slice(0, 500) ?? null, q.totals.nutrition.calories, q.totals.nutritionComplete ? 0 : 1,
    q.slot?.startsAt ?? null, q.promisedAt, slotId, input.idempotencyKey, await sha256Hex(token), now, now,
  ));

  for (const l of q.lines) {
    const itemId = newId("oit");
    stmts.push(db.prepare(
      `INSERT INTO order_items (id, order_id, product_id, name, unit_price_cents, unit_cost_cents, quantity, line_total_cents, calories, protein_g, carbs_g, fat_g, instructions)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(itemId, id, l.productId, l.name, l.unitPriceCents, l.unitCostCents, l.quantity, l.lineTotalCents,
      l.unitNutrition.calories, l.unitNutrition.protein_g, l.unitNutrition.carbs_g, l.unitNutrition.fat_g, l.instructions));
    for (const o of l.options) {
      stmts.push(db.prepare(
        `INSERT INTO order_item_options (id, order_item_id, option_value_id, option_name, value_name, price_delta_cents, calories) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).bind(newId("oio"), itemId, o.optionValueId, o.optionName, o.valueName, o.priceDeltaCents, o.nutrition?.calories ?? null));
    }
  }

  stmts.push(db.prepare("INSERT INTO order_events (id, order_id, from_status, to_status, note, created_at) VALUES (?, ?, NULL, 'received', NULL, ?)")
    .bind(newId("oev"), id, now));

  if (q.slot && q.releaseAt !== null) {
    const reminderAt = rules.reminderMinutesBefore > 0 ? q.slot.startsAt - rules.reminderMinutesBefore * 60e3 : null;
    stmts.push(db.prepare(
      `INSERT INTO scheduled_orders (order_id, local_date, local_time, scheduled_for, release_at, reminder_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, q.slot.date, q.slot.time, q.slot.startsAt, Math.max(now, q.releaseAt), reminderAt && reminderAt > now ? reminderAt : null, now));
  }

  for (const [ingredientId, qty] of needs) {
    // Échoue (CHECK quantity >= 0) si le stock est insuffisant : aucune vente impossible.
    stmts.push(db.prepare("UPDATE inventory SET quantity = quantity - ?, updated_at = ? WHERE ingredient_id = ?").bind(qty, now, ingredientId));
    stmts.push(db.prepare(
      "INSERT INTO inventory_movements (id, ingredient_id, kind, quantity_delta, order_id, reason, created_at) VALUES (?, ?, 'order', ?, ?, 'Commande', ?)",
    ).bind(newId("imv"), ingredientId, -qty, id, now));
  }
  if (needs.size) stmts.push(db.prepare("UPDATE orders SET stock_deducted_at = ? WHERE id = ?").bind(now, id));

  if (q.coupon) {
    stmts.push(db.prepare(
      `INSERT INTO coupon_redemptions (id, coupon_id, order_id, user_id, customer_email, amount_cents, created_at)
       SELECT ?, id, ?, ?, ?, ?, ? FROM coupons WHERE code = ?`,
    ).bind(newId("crd"), id, userId, input.customer.email, q.totals.discountCents + (q.coupon.kind === "free_delivery" ? (q.delivery?.feeCents ?? 0) : 0), now, q.coupon.code));
  }

  try {
    await db.batch(stmts);
  } catch (e) {
    const msg = String((e as Error).message);
    if (msg.includes("idempotency_key")) return placeOrder(env, input, userId);
    if (msg.includes("reserved <= capacity")) throw conflict("slot_unavailable", "Ce créneau vient d'être complet. Choisissez un autre horaire.");
    if (msg.includes("quantity >= 0")) throw conflict("out_of_stock", "Un ou plusieurs produits viennent d'être épuisés. Modifiez votre panier.");
    throw e;
  }
  const row = await first<{ number: number }>(db, "SELECT number FROM orders WHERE id = ?", id);

  // Les commandes payées par carte ne sont confirmées au client qu'après le webhook Stripe.
  if (input.paymentMethod !== "card") await notifyOrderReceived(env, id);
  return { id, number: row!.number, trackingToken: token, status: "received", totalCents: q.totals.totalCents, paymentMethod: input.paymentMethod, existing: false };
}

export async function notifyOrderReceived(env: Env, orderId: string) {
  const o = await first<{ number: number; customer_email: string; customer_phone: string; customer_name: string; user_id: string | null; locale: string; total_cents: number; timing: string; promised_at: number; fulfillment: string }>(
    env.DB, "SELECT number, customer_email, customer_phone, customer_name, user_id, locale, total_cents, timing, promised_at, fulfillment FROM orders WHERE id = ?", orderId);
  if (!o) return;
  const local = toLocal(o.promised_at);
  const payload = { orderId, number: o.number, name: o.customer_name, locale: o.locale, totalCents: o.total_cents, timing: o.timing, fulfillment: o.fulfillment, date: local.date, time: local.time };
  await enqueueNotification(env, { userId: o.user_id, audience: "customer", channel: "email", recipient: o.customer_email, template: "order_received", payload, dedupeKey: `order_received:${orderId}` });
  await enqueueNotification(env, { audience: "staff", channel: "internal", template: "staff_new_order", payload, dedupeKey: `staff_new_order:${orderId}` });
}

const STATUS_NOTIFICATIONS: Partial<Record<OrderStatus, string>> = {
  accepted: "order_accepted", ready: "order_ready", en_route: "order_en_route", delivered: "order_delivered",
  cancelled: "order_cancelled", rejected: "order_rejected"
};

/**
 * Change le statut d'une commande avec verrou optimiste (colonne version) et effets associés :
 * historique, annulation = libération du créneau, remise en stock, annulation du coupon ; notifications client.
 */
export async function transitionOrder(env: Env, orderId: string, to: OrderStatus, actorId: string | null, note?: string | null): Promise<void> {
  const db = env.DB;
  const o = await first<{ status: OrderStatus; fulfillment: Fulfillment; version: number; slot_id: string | null; stock_deducted_at: number | null; customer_email: string; customer_phone: string; user_id: string | null; number: number; locale: string; customer_name: string }>(
    db, "SELECT status, fulfillment, version, slot_id, stock_deducted_at, customer_email, customer_phone, user_id, number, locale, customer_name FROM orders WHERE id = ?", orderId);
  if (!o) throw notFound("Commande introuvable.");
  if (o.status === to) return;
  if (!canTransition(o.status, to, o.fulfillment)) throw conflict("invalid_transition", `Impossible de passer de « ${o.status} » à « ${to} ».`);
  const now = Date.now();
  const tsCol = to === "accepted" ? "accepted_at" : to === "ready" ? "ready_at" : to === "completed" ? "completed_at" : (to === "cancelled" || to === "rejected") ? "cancelled_at" : null;
  const stmts: D1PreparedStatement[] = [
    db.prepare(
      `UPDATE orders SET status = ?, version = version + 1, updated_at = ?${tsCol ? `, ${tsCol} = ?` : ""}
       ${to === "cancelled" ? ", cancel_reason = ?" : to === "rejected" ? ", reject_reason = ?" : ""}
       WHERE id = ? AND version = ?`,
    ).bind(...[to, now, ...(tsCol ? [now] : []), ...(to === "cancelled" || to === "rejected" ? [note ?? null] : []), orderId, o.version]),
    db.prepare("INSERT INTO order_events (id, order_id, from_status, to_status, actor_user_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(newId("oev"), orderId, o.status, to, actorId, note ?? null, now),
  ];
  if (to === "cancelled" || to === "rejected") {
    if (o.slot_id) stmts.push(db.prepare("UPDATE delivery_slots SET reserved = MAX(reserved - 1, 0) WHERE id = ?").bind(o.slot_id));
    if (o.stock_deducted_at) {
      stmts.push(db.prepare(
        `INSERT INTO inventory_movements (id, ingredient_id, kind, quantity_delta, order_id, reason, actor_user_id, created_at)
         SELECT 'imv_' || lower(hex(randomblob(16))), ingredient_id, 'order_reversal', -quantity_delta, order_id, 'Annulation', ?, ?
         FROM inventory_movements WHERE order_id = ? AND kind = 'order'
         ON CONFLICT DO NOTHING`,
      ).bind(actorId, now, orderId));
      stmts.push(db.prepare(
        `UPDATE inventory SET quantity = quantity + (SELECT -quantity_delta FROM inventory_movements m WHERE m.order_id = ? AND m.kind = 'order' AND m.ingredient_id = inventory.ingredient_id), updated_at = ?
         WHERE ingredient_id IN (SELECT ingredient_id FROM inventory_movements WHERE order_id = ? AND kind = 'order')`,
      ).bind(orderId, now, orderId));
      stmts.push(db.prepare("UPDATE orders SET stock_deducted_at = NULL WHERE id = ?").bind(orderId));
    }
    stmts.push(db.prepare("UPDATE coupon_redemptions SET voided_at = ? WHERE order_id = ? AND voided_at IS NULL").bind(now, orderId));
    stmts.push(db.prepare("UPDATE delivery_assignments SET status = 'cancelled', updated_at = ? WHERE order_id = ? AND status NOT IN ('delivered','cancelled')").bind(now, orderId));
  }
  // 1) Changement de statut conditionnel (verrou optimiste). 2) Effets appliqués seulement si ce changement a réussi.
  const head = await stmts[0]!.run();
  if (!head.meta.changes) throw conflict("order_changed", "La commande vient d'être modifiée par quelqu'un d'autre. Actualisez.");
  await db.batch(stmts.slice(1));
  const template = STATUS_NOTIFICATIONS[to];
  if (template) {
    await enqueueNotification(env, {
      userId: o.user_id, audience: "customer", channel: "email", recipient: o.customer_email, template,
      payload: { orderId, number: o.number, name: o.customer_name, locale: o.locale, note: note ?? null }, dedupeKey: `${template}:${orderId}`,
    });
    if (smsWorthy(template) && o.customer_phone) {
      await enqueueNotification(env, {
        userId: o.user_id, audience: "customer", channel: "sms", recipient: o.customer_phone, template,
        payload: { orderId, number: o.number, name: o.customer_name, locale: o.locale }, dedupeKey: `${template}:sms:${orderId}`,
      });
    }
  }
}

export async function orderWithItems(db: D1Database, orderId: string) {
  const order = await first<Record<string, unknown>>(db, "SELECT * FROM orders WHERE id = ?", orderId);
  if (!order) return null;
  const items = await all<Record<string, unknown> & { id: string }>(db, "SELECT * FROM order_items WHERE order_id = ?", orderId);
  const opts = items.length
    ? await all<Record<string, unknown> & { order_item_id: string }>(db,
      `SELECT * FROM order_item_options WHERE order_item_id IN (${items.map(() => "?").join(",")})`, ...items.map((i) => i.id))
    : [];
  const events = await all(db, "SELECT from_status, to_status, note, internal, actor_user_id, created_at FROM order_events WHERE order_id = ? ORDER BY created_at", orderId);
  const scheduled = await first(db, "SELECT * FROM scheduled_orders WHERE order_id = ?", orderId);
  return { order, items: items.map((i) => ({ ...i, options: opts.filter((o) => o.order_item_id === i.id) })), events, scheduled };
}
