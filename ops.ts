import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { can, requirePermission } from "../auth/middleware";
import { audit } from "../lib/audit";
import { newId } from "../lib/crypto";
import { all, first, run } from "../lib/db";
import { badRequest, conflict, forbidden, notFound } from "../lib/errors";
import { clientIp } from "../lib/ratelimit";
import { getSetting } from "../lib/settings";
import { enqueueNotification } from "../services/notifications";
import { orderWithItems, transitionOrder, type OrderStatus } from "../services/orders";
import { refundOrder } from "../services/stripe";

/** Condition SQL : commande visible par l'équipe (payée si carte). */
const VISIBLE = "(o.payment_method != 'card' OR o.payment_status = 'paid')";

const ORDER_LIST_COLS = `o.id, o.number, o.status, o.fulfillment, o.timing, o.payment_method AS paymentMethod, o.payment_status AS paymentStatus,
  o.customer_name AS customerName, o.customer_phone AS customerPhone, o.total_cents AS totalCents, o.promised_at AS promisedAt,
  o.created_at AS createdAt, o.updated_at AS updatedAt, o.notes, o.delivery_instructions AS deliveryInstructions,
  o.address_line AS addressLine, o.apartment, o.city, o.postal_code AS postalCode,
  s.release_at AS releaseAt, s.released_at AS releasedAt, s.local_date AS scheduledDate, s.local_time AS scheduledTime`;

async function itemsFor(db: D1Database, orderIds: string[]) {
  if (!orderIds.length) return [];
  const ph = orderIds.map(() => "?").join(",");
  const items = await all<{ id: string; order_id: string }>(db,
    `SELECT oi.id, oi.order_id, oi.name, oi.quantity, oi.instructions, oi.product_id AS productId FROM order_items oi WHERE oi.order_id IN (${ph})`, ...orderIds);
  const opts = items.length ? await all<{ order_item_id: string; option_name: string; value_name: string }>(db,
    `SELECT order_item_id, option_name, value_name FROM order_item_options WHERE order_item_id IN (SELECT id FROM order_items WHERE order_id IN (${ph}))`, ...orderIds) : [];
  const allergens = await all<{ order_item_id: string; allergen_id: string }>(db,
    `SELECT DISTINCT oi.id AS order_item_id, pa.allergen_id FROM order_items oi JOIN product_allergens pa ON pa.product_id = oi.product_id
     WHERE oi.order_id IN (${ph}) AND pa.level = 'contains'
     UNION SELECT DISTINCT oio.order_item_id, va.allergen_id FROM order_item_options oio JOIN option_value_allergens va ON va.option_value_id = oio.option_value_id
     WHERE oio.order_item_id IN (SELECT id FROM order_items WHERE order_id IN (${ph})) AND va.level = 'contains'`, ...orderIds, ...orderIds);
  return items.map((i) => ({
    ...i,
    options: opts.filter((o) => o.order_item_id === i.id).map((o) => `${o.option_name} : ${o.value_name}`),
    allergens: allergens.filter((a) => a.order_item_id === i.id).map((a) => a.allergen_id),
  }));
}

const statusBody = z.object({
  status: z.enum(["accepted", "preparing", "ready", "picked_up", "completed", "cancelled", "rejected"]),
  note: z.string().trim().max(300).optional(),
  expectedUpdatedAt: z.number().optional(),
});

/* ------------------------------------------------------------------ Cuisine (/restaurant) */
export const kitchenRoutes = new Hono<AppEnv>()
  .use(requirePermission("kitchen.use", "orders.manage"))
  /** Tableau cuisine. `since` permet de ne recevoir que les changements (mise à jour quasi temps réel). */
  .get("/board", async (c) => {
    const since = Number(c.req.query("since") ?? 0);
    const db = c.env.DB;
    const now = Date.now();
    const active = await all<{ id: string; updatedAt: number }>(db,
      `SELECT ${ORDER_LIST_COLS} FROM orders o LEFT JOIN scheduled_orders s ON s.order_id = o.id
       WHERE ${VISIBLE} AND (o.status IN ('received','payment_confirmed','accepted','preparing','ready','driver_assigned')
         OR (o.updated_at > ? AND o.updated_at > ?))
       ORDER BY COALESCE(s.release_at, o.created_at)`, since, now - 3600e3);
    const items = await itemsFor(db, active.map((o) => o.id));
    const orders = active.map((o: any) => {
      const scheduledPending = o.releaseAt !== null && o.releasedAt === null;
      const column = scheduledPending ? "scheduled"
        : o.status === "received" || o.status === "payment_confirmed" ? "new"
        : o.status === "accepted" ? "accepted" : o.status === "preparing" ? "preparing"
        : o.status === "ready" || o.status === "driver_assigned" ? "ready" : "done";
      return { ...o, column, items: items.filter((i: any) => i.order_id === o.id) };
    });
    return c.json({ serverTime: now, orders });
  })
  .post("/orders/:id/status", async (c) => {
    const user = c.get("user")!;
    const body = statusBody.parse(await c.req.json());
    if ((body.status === "cancelled" || body.status === "rejected") && !can(user, "orders.manage")) throw forbidden("Seul un responsable peut annuler ou refuser.");
    if ((body.status === "cancelled" || body.status === "rejected") && !body.note) throw badRequest("reason_required", "Indiquez le motif.");
    const o = await first<{ fulfillment: string; status: OrderStatus }>(c.env.DB, "SELECT fulfillment, status FROM orders WHERE id = ?", c.req.param("id"));
    if (!o) throw notFound("Commande introuvable.");
    if (body.status === "picked_up" && o.fulfillment === "delivery") throw badRequest("driver_only", "La récupération d'une livraison est confirmée par le livreur.");
    await transitionOrder(c.env, c.req.param("id"), body.status, user.id, body.note);
    if (body.status === "picked_up" && o.fulfillment === "pickup") await completePickup(c.env, c.req.param("id"), user.id);
    if (body.status === "ready" && o.fulfillment === "delivery") await afterReady(c.env, c.req.param("id"), user.id);
    await audit(c.env.DB, { actorId: user.id, action: `order.${body.status}`, entity: "order", entityId: c.req.param("id"), details: { note: body.note }, ip: clientIp(c.req.raw) });
    return c.json({ ok: true });
  })
  .post("/orders/:id/delay", async (c) => {
    const user = c.get("user")!;
    const body = z.object({ minutes: z.number().int().min(5).max(120), note: z.string().trim().max(200).optional() }).parse(await c.req.json());
    const o = await first<{ promised_at: number; customer_email: string; user_id: string | null; number: number; locale: string; customer_name: string }>(c.env.DB,
      "SELECT promised_at, customer_email, user_id, number, locale, customer_name FROM orders WHERE id = ?", c.req.param("id"));
    if (!o) throw notFound();
    const newTime = o.promised_at + body.minutes * 60e3;
    const now = Date.now();
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE orders SET promised_at = ?, updated_at = ? WHERE id = ?").bind(newTime, now, c.req.param("id")),
      c.env.DB.prepare("INSERT INTO order_events (id, order_id, from_status, to_status, actor_user_id, note, internal, created_at) SELECT ?, id, status, status, ?, ?, 0, ? FROM orders WHERE id = ?")
        .bind(newId("oev"), user.id, `Retard de ${body.minutes} min${body.note ? ` : ${body.note}` : ""}`, now, c.req.param("id")),
    ]);
    await enqueueNotification(c.env, { userId: o.user_id, audience: "customer", channel: "email", recipient: o.customer_email, template: "order_delayed",
      payload: { orderId: c.req.param("id"), number: o.number, locale: o.locale, name: o.customer_name, minutes: body.minutes, promisedAt: newTime } });
    return c.json({ ok: true, promisedAt: newTime });
  })
  .post("/orders/:id/note", async (c) => {
    const user = c.get("user")!;
    const body = z.object({ note: z.string().trim().min(1).max(300) }).parse(await c.req.json());
    const res = await run(c.env.DB,
      "INSERT INTO order_events (id, order_id, from_status, to_status, actor_user_id, note, internal, created_at) SELECT ?, id, status, status, ?, ?, 1, ? FROM orders WHERE id = ?",
      newId("oev"), user.id, body.note, Date.now(), c.req.param("id"));
    if (!res.meta.changes) throw notFound();
    await run(c.env.DB, "UPDATE orders SET updated_at = ? WHERE id = ?", Date.now(), c.req.param("id"));
    return c.json({ ok: true });
  })
  /** Produit indisponible : retiré de la vente immédiatement (rupture), jusqu'à réactivation. */
  .post("/products/:id/sold-out", async (c) => {
    const user = c.get("user")!;
    const body = z.object({ soldOut: z.boolean() }).parse(await c.req.json());
    const res = await run(c.env.DB, "UPDATE products SET stock_status = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL", body.soldOut ? "sold_out" : "in_stock", Date.now(), c.req.param("id"));
    if (!res.meta.changes) throw notFound();
    await audit(c.env.DB, { actorId: user.id, action: body.soldOut ? "product.sold_out" : "product.back_in_stock", entity: "product", entityId: c.req.param("id") });
    return c.json({ ok: true });
  })
  .get("/orders/:id", async (c) => {
    const data = await orderWithItems(c.env.DB, c.req.param("id"));
    if (!data) throw notFound();
    const items = await itemsFor(c.env.DB, [c.req.param("id")]);
    return c.json({ ...data, items });
  });

/**
 * Ramassage : « Récupérée » termine la commande. Une commande « payable au ramassage » est alors considérée réglée
 * sur place (paiement enregistré, journalisé).
 */
async function completePickup(env: AppEnv["Bindings"], orderId: string, actorId: string) {
  const o = await first<{ payment_method: string; payment_status: string; total_cents: number }>(env.DB, "SELECT payment_method, payment_status, total_cents FROM orders WHERE id = ?", orderId);
  if (o && o.payment_method === "pay_at_pickup" && o.payment_status !== "paid") {
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO payments (id, order_id, provider, amount_cents, status, created_at, updated_at) VALUES (?, ?, 'cash', ?, 'succeeded', ?, ?)").bind(newId("pay"), orderId, o.total_cents, now, now),
      env.DB.prepare("UPDATE orders SET payment_status = 'paid', updated_at = ? WHERE id = ?").bind(now, orderId),
    ]);
    await audit(env.DB, { actorId, action: "order.paid_at_pickup", entity: "order", entityId: orderId });
  }
  await transitionOrder(env, orderId, "completed", actorId, null);
}

/** Après « Prête » : si un livreur est déjà affecté, la commande passe à « Livreur assigné ». */
async function afterReady(env: AppEnv["Bindings"], orderId: string, actorId: string) {
  await ensureAssignment(env.DB, orderId, actorId);
  const a = await first(env.DB, "SELECT id FROM delivery_assignments WHERE order_id = ? AND driver_user_id IS NOT NULL AND status IN ('assigned','accepted')", orderId);
  if (a) await transitionOrder(env, orderId, "driver_assigned", actorId, null);
}

/** Crée une affectation « ouverte » (visible par les livreurs) si aucune n'existe. */
export async function ensureAssignment(db: D1Database, orderId: string, actorId: string | null) {
  const now = Date.now();
  await run(db,
    `INSERT INTO delivery_assignments (id, order_id, driver_user_id, status, assigned_by, created_at, updated_at)
     SELECT ?, ?, NULL, 'open', ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM delivery_assignments WHERE order_id = ? AND status NOT IN ('cancelled','delivered'))`,
    newId("dla"), orderId, actorId, now, now, orderId);
}

/* ------------------------------------------------------------------ Gestion des commandes (/admin) */
export const adminOrderRoutes = new Hono<AppEnv>()
  .use(requirePermission("orders.read"))
  .get("/", async (c) => {
    const q = z.object({
      status: z.string().optional(), q: z.string().max(80).optional(), from: z.coerce.number().optional(), to: z.coerce.number().optional(),
      timing: z.enum(["asap", "scheduled"]).optional(), limit: z.coerce.number().int().min(1).max(500).default(100), offset: z.coerce.number().int().min(0).default(0),
    }).parse(c.req.query());
    const where: string[] = ["1=1"];
    const params: unknown[] = [];
    if (q.status) { const st = q.status.split(","); where.push(`o.status IN (${st.map(() => "?").join(",")})`); params.push(...st); }
    if (q.timing) { where.push("o.timing = ?"); params.push(q.timing); }
    if (q.from) { where.push("o.created_at >= ?"); params.push(q.from); }
    if (q.to) { where.push("o.created_at < ?"); params.push(q.to); }
    if (q.q) {
      const n = Number(q.q.replace(/\D/g, ""));
      where.push("(o.customer_name LIKE ? OR o.customer_email LIKE ? OR o.customer_phone LIKE ? OR o.number = ?)");
      params.push(`%${q.q}%`, `%${q.q}%`, `%${q.q}%`, Number.isFinite(n) ? n : -1);
    }
    const orders = await all(c.env.DB,
      `SELECT ${ORDER_LIST_COLS} FROM orders o LEFT JOIN scheduled_orders s ON s.order_id = o.id WHERE ${where.join(" AND ")}
       ORDER BY o.created_at DESC LIMIT ? OFFSET ?`, ...params, q.limit, q.offset);
    const total = await first<{ n: number }>(c.env.DB, `SELECT COUNT(*) AS n FROM orders o WHERE ${where.join(" AND ")}`, ...params);
    return c.json({ orders, total: total?.n ?? 0 });
  })
  .get("/scheduled", async (c) => {
    const orders = await all<{ id: string }>(c.env.DB,
      `SELECT ${ORDER_LIST_COLS} FROM orders o JOIN scheduled_orders s ON s.order_id = o.id
       WHERE o.status NOT IN ('cancelled','rejected','completed','delivered') AND ${VISIBLE}
       ORDER BY s.scheduled_for LIMIT 300`);
    const items = await itemsFor(c.env.DB, orders.map((o) => o.id));
    return c.json({ orders: orders.map((o) => ({ ...o, items: items.filter((i: any) => i.order_id === o.id) })) });
  })
  .get("/export.csv", requirePermission("orders.export"), async (c) => {
    const from = Number(c.req.query("from") ?? 0);
    const to = Number(c.req.query("to") ?? Date.now() + 1);
    const rows = await all<Record<string, unknown>>(c.env.DB,
      `SELECT number, datetime(created_at/1000, 'unixepoch') AS created_utc, status, fulfillment, timing, payment_method, payment_status,
              customer_name, customer_email, customer_phone, subtotal_cents, discount_cents, delivery_fee_cents, tps_cents, tvq_cents, tip_cents, total_cents
       FROM orders WHERE created_at >= ? AND created_at < ? ORDER BY created_at`, from, to);
    return csvResponse(rows, "commandes.csv");
  })
  .get("/:id", async (c) => {
    const data = await orderWithItems(c.env.DB, c.req.param("id"));
    if (!data) throw notFound("Commande introuvable.");
    const payments = await all(c.env.DB, "SELECT id, provider, status, amount_cents AS amountCents, fee_cents AS feeCents, receipt_url AS receiptUrl, created_at AS createdAt FROM payments WHERE order_id = ?", c.req.param("id"));
    const refunds = await all(c.env.DB, "SELECT id, amount_cents AS amountCents, reason, status, created_at AS createdAt FROM refunds WHERE order_id = ?", c.req.param("id"));
    const assignment = await first(c.env.DB,
      `SELECT a.id, a.status, a.driver_user_id AS driverId, s.display_name AS driverName FROM delivery_assignments a LEFT JOIN staff s ON s.user_id = a.driver_user_id
       WHERE a.order_id = ? ORDER BY a.created_at DESC LIMIT 1`, c.req.param("id"));
    return c.json({ ...data, payments, refunds, assignment, items: await itemsFor(c.env.DB, [c.req.param("id")]) });
  })
  .post("/:id/status", requirePermission("orders.manage"), async (c) => {
    const user = c.get("user")!;
    const body = statusBody.parse(await c.req.json());
    if ((body.status === "cancelled" || body.status === "rejected") && !body.note) throw badRequest("reason_required", "Indiquez le motif.");
    const o = await first<{ fulfillment: string }>(c.env.DB, "SELECT fulfillment FROM orders WHERE id = ?", c.req.param("id"));
    if (body.status === "picked_up" && o?.fulfillment === "delivery") throw badRequest("driver_only", "La récupération d'une livraison est confirmée par le livreur.");
    await transitionOrder(c.env, c.req.param("id"), body.status, user.id, body.note);
    if (body.status === "picked_up" && o?.fulfillment === "pickup") await completePickup(c.env, c.req.param("id"), user.id);
    if (body.status === "ready" && o?.fulfillment === "delivery") await afterReady(c.env, c.req.param("id"), user.id);
    await audit(c.env.DB, { actorId: user.id, action: `order.${body.status}`, entity: "order", entityId: c.req.param("id"), details: { note: body.note }, ip: clientIp(c.req.raw) });
    return c.json({ ok: true });
  })
  /** Marque payée une commande réglée en espèces / au comptoir. */
  .post("/:id/mark-paid", requirePermission("orders.manage"), async (c) => {
    const user = c.get("user")!;
    const o = await first<{ payment_method: string; total_cents: number; payment_status: string }>(c.env.DB, "SELECT payment_method, total_cents, payment_status FROM orders WHERE id = ?", c.req.param("id"));
    if (!o) throw notFound();
    if (o.payment_method === "card") throw badRequest("card_payment", "Un paiement par carte est confirmé uniquement par Stripe.");
    if (o.payment_status === "paid") return c.json({ ok: true });
    const now = Date.now();
    await c.env.DB.batch([
      c.env.DB.prepare("INSERT INTO payments (id, order_id, provider, amount_cents, status, created_at, updated_at) VALUES (?, ?, 'cash', ?, 'succeeded', ?, ?)").bind(newId("pay"), c.req.param("id"), o.total_cents, now, now),
      c.env.DB.prepare("UPDATE orders SET payment_status = 'paid', updated_at = ? WHERE id = ?").bind(now, c.req.param("id")),
    ]);
    await audit(c.env.DB, { actorId: user.id, action: "order.mark_paid", entity: "order", entityId: c.req.param("id"), ip: clientIp(c.req.raw) });
    return c.json({ ok: true });
  })
  .post("/:id/refund", requirePermission("orders.refund"), async (c) => {
    const user = c.get("user")!;
    const body = z.object({ amountCents: z.number().int().positive(), reason: z.string().trim().min(3).max(300) }).parse(await c.req.json());
    const r = await refundOrder(c.env, c.req.param("id"), body.amountCents, body.reason, user.id);
    await audit(c.env.DB, { actorId: user.id, action: "order.refund", entity: "order", entityId: c.req.param("id"), details: body, ip: clientIp(c.req.raw) });
    return c.json(r);
  });

export function csvResponse(rows: Record<string, unknown>[], filename: string) {
  const headers = rows.length ? Object.keys(rows[0]!) : [];
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? "" : String(v);
    // Protection contre l'injection de formules dans les tableurs.
    const safe = /^[=+\-@]/.test(s) && Number.isNaN(Number(s)) ? `'${s}` : s;
    return /[",\n;]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const body = "﻿" + [headers.join(","), ...rows.map((r) => headers.map((h) => esc(r[h])).join(","))].join("\n");
  return new Response(body, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "no-store" } });
}

/* ------------------------------------------------------------------ Livraisons (responsable) */
export const adminDeliveryRoutes = new Hono<AppEnv>()
  .use(requirePermission("delivery.manage"))
  .get("/", async (c) => {
    const deliveries = await all(c.env.DB,
      `SELECT a.id, a.status, a.driver_user_id AS driverId, st.display_name AS driverName, a.problem_note AS problemNote, a.updated_at AS updatedAt,
              o.id AS orderId, o.number, o.status AS orderStatus, o.promised_at AS promisedAt, o.address_line AS addressLine, o.city, o.customer_name AS customerName
       FROM delivery_assignments a JOIN orders o ON o.id = a.order_id LEFT JOIN staff st ON st.user_id = a.driver_user_id
       WHERE a.status NOT IN ('delivered','cancelled') OR a.updated_at > ? ORDER BY o.promised_at`, Date.now() - 12 * 3600e3);
    const drivers = await all(c.env.DB,
      `SELECT s.user_id AS id, s.display_name AS name, s.gps_consent_at AS gpsConsentAt,
              (SELECT COUNT(*) FROM delivery_assignments a WHERE a.driver_user_id = s.user_id AND a.status IN ('assigned','accepted','picked_up','en_route','arrived')) AS activeCount
       FROM staff s WHERE s.role_id = 'driver' AND s.active = 1 ORDER BY s.display_name`);
    const unassigned = await all(c.env.DB,
      `SELECT o.id, o.number, o.status, o.promised_at AS promisedAt FROM orders o
       WHERE o.fulfillment = 'delivery' AND o.status IN ('accepted','preparing','ready') AND ${VISIBLE}
         AND NOT EXISTS (SELECT 1 FROM delivery_assignments a WHERE a.order_id = o.id AND a.status NOT IN ('cancelled'))`);
    return c.json({ deliveries, drivers, unassigned });
  })
  .post("/assign", async (c) => {
    const user = c.get("user")!;
    const body = z.object({ orderId: z.string(), driverId: z.string().nullable() }).parse(await c.req.json());
    const order = await first<{ fulfillment: string; status: OrderStatus }>(c.env.DB, "SELECT fulfillment, status FROM orders WHERE id = ?", body.orderId);
    if (!order || order.fulfillment !== "delivery") throw notFound("Livraison introuvable.");
    if (body.driverId) {
      const d = await first(c.env.DB, "SELECT user_id FROM staff WHERE user_id = ? AND role_id IN ('driver','delivery_manager') AND active = 1", body.driverId);
      if (!d) throw badRequest("invalid_driver", "Livreur introuvable ou inactif.");
    }
    await ensureAssignment(c.env.DB, body.orderId, user.id);
    const now = Date.now();
    await run(c.env.DB,
      `UPDATE delivery_assignments SET driver_user_id = ?, status = ?, assigned_by = ?, updated_at = ? WHERE order_id = ? AND status IN ('open','assigned','accepted')`,
      body.driverId, body.driverId ? "assigned" : "open", user.id, now, body.orderId);
    await run(c.env.DB, "INSERT INTO order_events (id, order_id, from_status, to_status, actor_user_id, note, internal, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)",
      newId("oev"), body.orderId, order.status, order.status, user.id, body.driverId ? "Livreur assigné" : "Affectation retirée", now);
    if (body.driverId && order.status === "ready") await transitionOrder(c.env, body.orderId, "driver_assigned", user.id, null);
    await audit(c.env.DB, { actorId: user.id, action: "delivery.assign", entity: "order", entityId: body.orderId, details: { driverId: body.driverId } });
    return c.json({ ok: true });
  });

/* ------------------------------------------------------------------ Espace livreur (/livreur) */
const DRIVER_STEPS: Record<string, string[]> = {
  assigned: ["accepted", "problem"], accepted: ["picked_up", "problem"], picked_up: ["en_route", "problem"],
  en_route: ["arrived", "delivered", "problem"], arrived: ["delivered", "problem"], problem: ["accepted", "picked_up", "en_route", "arrived", "delivered"],
};

export const driverRoutes = new Hono<AppEnv>()
  .use(requirePermission("delivery.drive"))
  .get("/deliveries", async (c) => {
    const user = c.get("user")!;
    const rules = await getSetting(c.env.DB, "delivery.rules");
    // Un livreur ne voit que ses livraisons, plus les livraisons ouvertes si l'auto-attribution est permise (sans données client détaillées).
    const mine = await all(c.env.DB,
      `SELECT a.id, a.status, o.id AS orderId, o.number, o.status AS orderStatus, o.promised_at AS promisedAt, o.customer_name AS customerName,
              o.customer_phone AS customerPhone, o.address_line AS addressLine, o.apartment, o.city, o.postal_code AS postalCode,
              o.delivery_instructions AS instructions, o.delivery_lat AS lat, o.delivery_lng AS lng, o.payment_method AS paymentMethod,
              o.payment_status AS paymentStatus, o.total_cents AS totalCents
       FROM delivery_assignments a JOIN orders o ON o.id = a.order_id
       WHERE a.driver_user_id = ? AND (a.status NOT IN ('delivered','cancelled') OR a.updated_at > ?) ORDER BY o.promised_at`, user.id, Date.now() - 12 * 3600e3);
    const open = rules.driversSelfAssign ? await all(c.env.DB,
      `SELECT a.id, o.number, o.promised_at AS promisedAt, o.city, o.postal_code AS postalCode, o.status AS orderStatus
       FROM delivery_assignments a JOIN orders o ON o.id = a.order_id WHERE a.status = 'open' AND a.driver_user_id IS NULL ORDER BY o.promised_at`) : [];
    const me = await first<{ gps_consent_at: number | null }>(c.env.DB, "SELECT gps_consent_at FROM staff WHERE user_id = ?", user.id);
    return c.json({ mine, open, selfAssign: rules.driversSelfAssign, gpsConsent: !!me?.gps_consent_at, mapsConfigured: !!c.env.GOOGLE_MAPS_API_KEY });
  })
  .post("/deliveries/:id/claim", async (c) => {
    const user = c.get("user")!;
    const rules = await getSetting(c.env.DB, "delivery.rules");
    if (!rules.driversSelfAssign) throw forbidden("L'attribution est faite par le responsable des livraisons.");
    const res = await run(c.env.DB, "UPDATE delivery_assignments SET driver_user_id = ?, status = 'accepted', updated_at = ? WHERE id = ? AND status = 'open' AND driver_user_id IS NULL",
      user.id, Date.now(), c.req.param("id"));
    if (!res.meta.changes) throw conflict("already_taken", "Cette livraison vient d'être prise par un autre livreur.");
    const a = await first<{ order_id: string }>(c.env.DB, "SELECT order_id FROM delivery_assignments WHERE id = ?", c.req.param("id"));
    const o = await first<{ status: OrderStatus }>(c.env.DB, "SELECT status FROM orders WHERE id = ?", a!.order_id);
    if (o?.status === "ready") await transitionOrder(c.env, a!.order_id, "driver_assigned", user.id, null);
    return c.json({ ok: true });
  })
  .post("/deliveries/:id/status", async (c) => {
    const user = c.get("user")!;
    const body = z.object({
      status: z.enum(["accepted", "picked_up", "en_route", "arrived", "delivered", "problem"]),
      note: z.string().trim().max(300).optional(), lat: z.number().min(-90).max(90).optional(), lng: z.number().min(-180).max(180).optional(),
    }).parse(await c.req.json());
    const a = await first<{ id: string; status: string; order_id: string }>(c.env.DB,
      "SELECT id, status, order_id FROM delivery_assignments WHERE id = ? AND driver_user_id = ?", c.req.param("id"), user.id);
    if (!a) throw notFound("Livraison introuvable.");
    if (!DRIVER_STEPS[a.status]?.includes(body.status)) throw conflict("invalid_transition", "Étape de livraison invalide.");
    if (body.status === "problem" && !body.note) throw badRequest("note_required", "Décrivez le problème.");
    const order = await first<{ status: OrderStatus }>(c.env.DB, "SELECT status FROM orders WHERE id = ?", a.order_id);
    if (body.status === "picked_up" && !["ready", "driver_assigned"].includes(order!.status)) throw conflict("not_ready", "La commande n'est pas encore prête.");
    const me = await first<{ gps_consent_at: number | null }>(c.env.DB, "SELECT gps_consent_at FROM staff WHERE user_id = ?", user.id);
    const withGps = me?.gps_consent_at && body.lat !== undefined && body.lng !== undefined;
    const now = Date.now();
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE delivery_assignments SET status = ?, problem_note = ?, updated_at = ? WHERE id = ?").bind(body.status, body.status === "problem" ? body.note! : null, now, a.id),
      c.env.DB.prepare("INSERT INTO delivery_events (id, assignment_id, status, lat, lng, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(newId("dev"), a.id, body.status, withGps ? body.lat! : null, withGps ? body.lng! : null, body.note ?? null, now),
    ]);
    if (body.status === "accepted" && order!.status === "ready") await transitionOrder(c.env, a.order_id, "driver_assigned", user.id, null);
    if (body.status === "picked_up") await transitionOrder(c.env, a.order_id, "picked_up", user.id, null);
    if (body.status === "en_route") await transitionOrder(c.env, a.order_id, "en_route", user.id, null);
    if (body.status === "delivered") {
      if (order!.status === "picked_up") await transitionOrder(c.env, a.order_id, "en_route", user.id, null);
      await transitionOrder(c.env, a.order_id, "delivered", user.id, null);
    }
    if (body.status === "problem") {
      await enqueueNotification(c.env, { audience: "staff", channel: "internal", template: "delivery_problem", payload: { orderId: a.order_id, note: body.note } });
    }
    return c.json({ ok: true });
  })
  /** Encaissement à la livraison confirmé par le livreur. */
  .post("/deliveries/:id/cash-collected", async (c) => {
    const user = c.get("user")!;
    const a = await first<{ order_id: string }>(c.env.DB, "SELECT order_id FROM delivery_assignments WHERE id = ? AND driver_user_id = ?", c.req.param("id"), user.id);
    if (!a) throw notFound();
    const o = await first<{ payment_method: string; payment_status: string; total_cents: number }>(c.env.DB, "SELECT payment_method, payment_status, total_cents FROM orders WHERE id = ?", a.order_id);
    if (o!.payment_method !== "cash_on_delivery") throw badRequest("not_cash", "Cette commande n'est pas payable à la livraison.");
    if (o!.payment_status !== "paid") {
      const now = Date.now();
      await c.env.DB.batch([
        c.env.DB.prepare("INSERT INTO payments (id, order_id, provider, amount_cents, status, created_at, updated_at) VALUES (?, ?, 'cash', ?, 'succeeded', ?, ?)").bind(newId("pay"), a.order_id, o!.total_cents, now, now),
        c.env.DB.prepare("UPDATE orders SET payment_status = 'paid', updated_at = ? WHERE id = ?").bind(now, a.order_id),
      ]);
      await audit(c.env.DB, { actorId: user.id, action: "delivery.cash_collected", entity: "order", entityId: a.order_id });
    }
    return c.json({ ok: true });
  })
  /** Consentement explicite au partage de position, révocable à tout moment. */
  .post("/gps-consent", async (c) => {
    const user = c.get("user")!;
    const body = z.object({ consent: z.boolean() }).parse(await c.req.json());
    await run(c.env.DB, "UPDATE staff SET gps_consent_at = ? WHERE user_id = ?", body.consent ? Date.now() : null, user.id);
    await audit(c.env.DB, { actorId: user.id, action: body.consent ? "driver.gps_consent_given" : "driver.gps_consent_withdrawn", entity: "user", entityId: user.id });
    return c.json({ ok: true });
  })
  .post("/location", async (c) => {
    const user = c.get("user")!;
    const body = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).parse(await c.req.json());
    const me = await first<{ gps_consent_at: number | null }>(c.env.DB, "SELECT gps_consent_at FROM staff WHERE user_id = ?", user.id);
    if (!me?.gps_consent_at) throw forbidden("Activez d'abord le partage de position.");
    const active = await all<{ id: string; status: string }>(c.env.DB, "SELECT id, status FROM delivery_assignments WHERE driver_user_id = ? AND status IN ('picked_up','en_route','arrived')", user.id);
    const now = Date.now();
    for (const a of active) {
      await run(c.env.DB, "INSERT INTO delivery_events (id, assignment_id, status, lat, lng, created_at) VALUES (?, ?, ?, ?, ?, ?)", newId("dev"), a.id, a.status, body.lat, body.lng, now);
    }
    return c.json({ ok: true, recorded: active.length });
  });
