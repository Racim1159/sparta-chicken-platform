import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { requireAuth, requirePermission } from "../auth/middleware";
import { audit } from "../lib/audit";
import { newId, randomToken, sha256Hex } from "../lib/crypto";
import { all, first, run } from "../lib/db";
import { badRequest, conflict, forbidden, notFound } from "../lib/errors";
import { clientIp, rateLimit } from "../lib/ratelimit";
import { getSetting } from "../lib/settings";
import { addDays, localToUtc, toLocal } from "../lib/time";
import { verifyTurnstile } from "../lib/turnstile";
import * as v from "../lib/validation";
import { serviceWindows } from "../services/hours";
import { redeemReward } from "../services/loyalty";
import { enqueueNotification } from "../services/notifications";
import { nextDate } from "../services/recurring";

/* ================================================================== Réservations */
const ACTIVE_RES = "('pending','confirmed','seated','late')";

async function freeTable(db: D1Database, startsAt: number, durationMin: number, party: number, excludeId = ""): Promise<string | null> {
  const end = startsAt + durationMin * 60e3;
  const t = await first<{ id: string }>(db,
    `SELECT t.id FROM tables t WHERE t.active = 1 AND t.seats >= ?
       AND NOT EXISTS (SELECT 1 FROM reservations r WHERE r.table_id = t.id AND r.id != ? AND r.status IN ${ACTIVE_RES}
                       AND r.starts_at < ? AND r.starts_at + r.duration_min * 60000 > ?)
     ORDER BY t.seats ASC LIMIT 1`, party, excludeId, end, startsAt);
  return t?.id ?? null;
}

export async function reservationTimes(db: D1Database, date: string, party: number, now = Date.now()) {
  const rules = await getSetting(db, "reservations.rules");
  if (!rules.enabled) return [];
  const today = toLocal(now).date;
  if (date < today || date > addDays(today, rules.maxDaysAhead)) return [];
  const windows = await serviceWindows(db, "restaurant", date);
  const out: { time: string; available: boolean }[] = [];
  for (const w of windows) {
    for (let t = w.start; t + rules.durationMin * 60e3 <= w.end + 30 * 60e3 && t < w.end - 30 * 60e3; t += rules.slotIntervalMin * 60e3) {
      if (t < now + rules.minLeadMinutes * 60e3) continue;
      const local = toLocal(t);
      if (local.date !== date) continue;
      out.push({ time: local.time, available: !!(await freeTable(db, t, rules.durationMin, party)) });
    }
  }
  return out;
}

const reservationSchema = z.object({
  date: v.localDate, time: v.localTime, partySize: z.number().int().min(1).max(200),
  name: v.name, phone: v.phone, email: v.email, specialRequest: z.string().trim().max(500).optional(),
  kind: z.enum(["standard", "special"]).default("standard"), locale: v.locale.default("fr"),
  idempotencyKey: z.string().min(16).max(80), turnstileToken: z.string().optional(),
});

export const reservationRoutes = new Hono<AppEnv>()
  .get("/availability", async (c) => {
    const q = z.object({ date: v.localDate, partySize: z.coerce.number().int().min(1).max(200) }).parse(c.req.query());
    return c.json({ times: await reservationTimes(c.env.DB, q.date, q.partySize) });
  })
  .post("/", async (c) => {
    const ip = clientIp(c.req.raw);
    await rateLimit(c.env.DB, `reserve:${ip}`, 10, 3600);
    const body = reservationSchema.parse(await c.req.json());
    if (!c.get("user")) await verifyTurnstile(c.env, body.turnstileToken, ip);
    const existing = await first<{ id: string; status: string }>(c.env.DB, "SELECT id, status FROM reservations WHERE idempotency_key = ?", body.idempotencyKey);
    if (existing) return c.json({ reservation: existing, duplicate: true });
    const rules = await getSetting(c.env.DB, "reservations.rules");
    if (!rules.enabled) throw conflict("reservations_disabled", "Les réservations en ligne sont fermées pour le moment.");
    if (body.partySize > rules.maxPartyOnline) throw badRequest("party_too_large", `Pour plus de ${rules.maxPartyOnline} personnes, utilisez la demande d'événement.`);
    const times = await reservationTimes(c.env.DB, body.date, body.partySize);
    const slot = times.find((t) => t.time === body.time);
    if (!slot) throw conflict("time_unavailable", "Cet horaire n'est pas proposé. Choisissez un autre horaire.");
    const startsAt = localToUtc(body.date, body.time)!;
    const tableId = await freeTable(c.env.DB, startsAt, rules.durationMin, body.partySize);
    const autoOk = rules.autoConfirm && body.kind === "standard" && body.partySize <= rules.maxPartyAuto && !!tableId;
    const status = !tableId ? "waitlist" : autoOk ? "confirmed" : "pending";
    const id = newId("rsv");
    const token = randomToken(24);
    const now = Date.now();
    await run(c.env.DB,
      `INSERT INTO reservations (id, user_id, kind, name, phone, email, party_size, local_date, local_time, starts_at, duration_min, table_id, status, special_request, locale, token_hash, idempotency_key, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, c.get("user")?.id ?? null, body.kind, body.name, v.toE164(body.phone), body.email, body.partySize, body.date, body.time, startsAt,
      rules.durationMin, autoOk ? tableId : null, status, body.specialRequest ?? null, body.locale, await sha256Hex(token), body.idempotencyKey, now, now);
    const payload = { name: body.name, partySize: body.partySize, date: body.date, time: body.time, locale: body.locale, token, waitlist: status === "waitlist" };
    await enqueueNotification(c.env, { userId: c.get("user")?.id ?? null, audience: "customer", channel: "email", recipient: body.email,
      template: status === "confirmed" ? "reservation_confirmed" : "reservation_pending", payload, dedupeKey: `res_created:${id}` });
    await enqueueNotification(c.env, { audience: "staff", channel: "internal", template: "staff_new_reservation", payload: { reservationId: id, ...payload, token: undefined } });
    return c.json({ reservation: { id, status }, token }, 201);
  })
  .get("/manage/:token", async (c) => {
    const r = await first(c.env.DB,
      "SELECT id, name, party_size AS partySize, local_date AS date, local_time AS time, status, special_request AS specialRequest, kind FROM reservations WHERE token_hash = ?",
      await sha256Hex(c.req.param("token")));
    if (!r) throw notFound("Réservation introuvable.");
    return c.json({ reservation: r });
  })
  .post("/manage/:token/cancel", async (c) => {
    const hash = await sha256Hex(c.req.param("token"));
    const r = await first<{ id: string; email: string; name: string; local_date: string; local_time: string; locale: string; status: string }>(c.env.DB, "SELECT * FROM reservations WHERE token_hash = ?", hash);
    if (!r) throw notFound("Réservation introuvable.");
    if (!["pending", "confirmed", "waitlist", "late"].includes(r.status)) throw conflict("not_cancellable", "Cette réservation ne peut plus être annulée.");
    await run(c.env.DB, "UPDATE reservations SET status = 'cancelled', updated_at = ? WHERE id = ?", Date.now(), r.id);
    await enqueueNotification(c.env, { audience: "customer", channel: "email", recipient: r.email, template: "reservation_cancelled", payload: { name: r.name, date: r.local_date, time: r.local_time, locale: r.locale }, dedupeKey: `res_cancel:${r.id}` });
    return c.json({ ok: true });
  })
  .post("/manage/:token/modify", async (c) => {
    const hash = await sha256Hex(c.req.param("token"));
    const body = z.object({ date: v.localDate, time: v.localTime, partySize: z.number().int().min(1).max(200) }).parse(await c.req.json());
    const r = await first<{ id: string; status: string; kind: string; email: string; name: string; locale: string }>(c.env.DB, "SELECT * FROM reservations WHERE token_hash = ?", hash);
    if (!r) throw notFound("Réservation introuvable.");
    if (!["pending", "confirmed", "waitlist"].includes(r.status)) throw conflict("not_modifiable", "Cette réservation ne peut plus être modifiée.");
    const rules = await getSetting(c.env.DB, "reservations.rules");
    if (body.partySize > rules.maxPartyOnline) throw badRequest("party_too_large", "Groupe trop nombreux pour une réservation en ligne.");
    const times = await reservationTimes(c.env.DB, body.date, body.partySize);
    if (!times.some((t) => t.time === body.time)) throw conflict("time_unavailable", "Cet horaire n'est pas proposé.");
    const startsAt = localToUtc(body.date, body.time)!;
    const tableId = await freeTable(c.env.DB, startsAt, rules.durationMin, body.partySize, r.id);
    const autoOk = rules.autoConfirm && r.kind === "standard" && body.partySize <= rules.maxPartyAuto && !!tableId;
    const status = !tableId ? "waitlist" : autoOk ? "confirmed" : "pending";
    await run(c.env.DB, "UPDATE reservations SET local_date = ?, local_time = ?, starts_at = ?, party_size = ?, table_id = ?, status = ?, reminder_sent_at = NULL, updated_at = ? WHERE id = ?",
      body.date, body.time, startsAt, body.partySize, autoOk ? tableId : null, status, Date.now(), r.id);
    if (status === "confirmed") await enqueueNotification(c.env, { audience: "customer", channel: "email", recipient: r.email, template: "reservation_confirmed",
      payload: { name: r.name, partySize: body.partySize, date: body.date, time: body.time, locale: r.locale, token: c.req.param("token") } });
    return c.json({ ok: true, status });
  });

export const adminReservationRoutes = new Hono<AppEnv>()
  .use(requirePermission("reservations.manage"))
  .get("/", async (c) => {
    const date = v.localDate.parse(c.req.query("date") ?? toLocal(Date.now()).date);
    const reservations = await all(c.env.DB,
      `SELECT r.id, r.name, r.phone, r.email, r.party_size AS partySize, r.local_date AS date, r.local_time AS time, r.status, r.kind, r.special_request AS specialRequest,
              r.table_id AS tableId, t.label AS tableLabel, r.updated_at AS updatedAt
       FROM reservations r LEFT JOIN tables t ON t.id = r.table_id WHERE r.local_date = ? ORDER BY r.local_time`, date);
    const tables = await all(c.env.DB, "SELECT id, label, seats, zone, active FROM tables ORDER BY label");
    return c.json({ date, reservations, tables });
  })
  .patch("/:id", async (c) => {
    const user = c.get("user")!;
    const body = z.object({ status: z.enum(["pending", "confirmed", "waitlist", "seated", "completed", "cancelled", "no_show", "late"]).optional(), tableId: z.string().nullable().optional() }).parse(await c.req.json());
    const r = await first<{ id: string; starts_at: number; duration_min: number; party_size: number; email: string; name: string; local_date: string; local_time: string; locale: string; status: string }>(
      c.env.DB, "SELECT * FROM reservations WHERE id = ?", c.req.param("id"));
    if (!r) throw notFound();
    if (body.tableId) {
      const t = await first<{ seats: number }>(c.env.DB, "SELECT seats FROM tables WHERE id = ? AND active = 1", body.tableId);
      if (!t) throw badRequest("invalid_table", "Table introuvable.");
      const clash = await first(c.env.DB,
        `SELECT id FROM reservations WHERE table_id = ? AND id != ? AND status IN ${ACTIVE_RES} AND starts_at < ? AND starts_at + duration_min * 60000 > ?`,
        body.tableId, r.id, r.starts_at + r.duration_min * 60e3, r.starts_at);
      if (clash) throw conflict("table_taken", "Cette table est déjà réservée sur ce créneau.");
    }
    await run(c.env.DB, "UPDATE reservations SET status = COALESCE(?, status), table_id = CASE WHEN ? THEN ? ELSE table_id END, updated_at = ? WHERE id = ?",
      body.status ?? null, body.tableId !== undefined ? 1 : 0, body.tableId ?? null, Date.now(), r.id);
    if (body.status && body.status !== r.status && (body.status === "confirmed" || body.status === "cancelled")) {
      await enqueueNotification(c.env, { audience: "customer", channel: "email", recipient: r.email,
        template: body.status === "confirmed" ? "reservation_confirmed" : "reservation_cancelled",
        payload: { name: r.name, partySize: r.party_size, date: r.local_date, time: r.local_time, locale: r.locale, token: "" } });
    }
    await audit(c.env.DB, { actorId: user.id, action: "reservation.update", entity: "reservation", entityId: r.id, details: body });
    return c.json({ ok: true });
  })
  .post("/tables", async (c) => {
    const body = z.object({ label: z.string().trim().min(1).max(20), seats: z.number().int().min(1).max(40), zone: z.string().trim().max(40).optional() }).parse(await c.req.json());
    try {
      await run(c.env.DB, "INSERT INTO tables (id, label, seats, zone, created_at) VALUES (?, ?, ?, ?, ?)", newId("tbl"), body.label, body.seats, body.zone ?? null, Date.now());
    } catch { throw conflict("label_taken", "Une table porte déjà ce nom."); }
    return c.json({ ok: true }, 201);
  })
  .patch("/tables/:id", async (c) => {
    const body = z.object({ label: z.string().trim().min(1).max(20).optional(), seats: z.number().int().min(1).max(40).optional(), active: z.boolean().optional() }).parse(await c.req.json());
    await run(c.env.DB, "UPDATE tables SET label = COALESCE(?, label), seats = COALESCE(?, seats), active = COALESCE(?, active) WHERE id = ?",
      body.label ?? null, body.seats ?? null, body.active === undefined ? null : body.active ? 1 : 0, c.req.param("id"));
    return c.json({ ok: true });
  });

/* ================================================================== Avis vérifiés */
const reviewSchema = z.object({
  orderId: z.string().optional(), trackingToken: z.string().optional(),
  rating: z.number().int().min(1).max(5), foodRating: z.number().int().min(1).max(5).optional(), deliveryRating: z.number().int().min(1).max(5).optional(),
  comment: z.string().trim().max(1500).optional(), items: z.array(z.object({ productId: z.string(), rating: z.number().int().min(1).max(5) })).max(30).default([]),
  displayName: z.string().trim().min(1).max(40).optional(),
});

export const reviewRoutes = new Hono<AppEnv>()
  .get("/", async (c) => {
    const reviews = await all(c.env.DB,
      `SELECT id, author_name AS authorName, rating, food_rating AS foodRating, delivery_rating AS deliveryRating, comment, verified, reply, replied_at AS repliedAt, created_at AS createdAt
       FROM reviews WHERE status = 'published' ORDER BY created_at DESC LIMIT 50`);
    const stats = await first<{ n: number; avg: number | null }>(c.env.DB, "SELECT COUNT(*) AS n, AVG(rating) AS avg FROM reviews WHERE status = 'published'");
    return c.json({ reviews, count: stats?.n ?? 0, average: stats?.avg ? Math.round(stats.avg * 10) / 10 : null });
  })
  .post("/", async (c) => {
    await rateLimit(c.env.DB, `review:${clientIp(c.req.raw)}`, 10, 3600);
    const body = reviewSchema.parse(await c.req.json());
    const user = c.get("user");
    let order: { id: string; user_id: string | null; status: string; customer_name: string } | null = null;
    if (body.trackingToken) order = await first(c.env.DB, "SELECT id, user_id, status, customer_name FROM orders WHERE tracking_token_hash = ?", await sha256Hex(body.trackingToken));
    else if (body.orderId && user) order = await first(c.env.DB, "SELECT id, user_id, status, customer_name FROM orders WHERE id = ? AND user_id = ?", body.orderId, user.id);
    if (!order) throw notFound("Commande introuvable.");
    if (!["completed", "delivered", "picked_up"].includes(order.status)) throw conflict("not_eligible", "Vous pourrez laisser un avis une fois la commande reçue.");
    const id = newId("rev");
    const now = Date.now();
    const author = body.displayName ?? order.customer_name.split(" ")[0] ?? "Client";
    const stmts = [c.env.DB.prepare(
      `INSERT INTO reviews (id, order_id, user_id, author_name, rating, food_rating, delivery_rating, comment, status, verified, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 1, ?, ?)`,
    ).bind(id, order.id, order.user_id, author, body.rating, body.foodRating ?? null, body.deliveryRating ?? null, body.comment ?? null, now, now)];
    const valid = await all<{ product_id: string }>(c.env.DB, "SELECT DISTINCT product_id FROM order_items WHERE order_id = ?", order.id);
    for (const it of body.items.filter((i) => valid.some((x) => x.product_id === i.productId))) {
      stmts.push(c.env.DB.prepare("INSERT INTO review_items (review_id, product_id, rating) VALUES (?, ?, ?)").bind(id, it.productId, it.rating));
    }
    try { await c.env.DB.batch(stmts); } catch { throw conflict("already_reviewed", "Vous avez déjà laissé un avis pour cette commande."); }
    return c.json({ id, status: "pending", message: "Merci ! Votre avis sera publié après vérification." }, 201);
  })
  .post("/:id/photos", requireAuth, async (c) => {
    const user = c.get("user")!;
    const r = await first<{ id: string }>(c.env.DB, "SELECT id FROM reviews WHERE id = ? AND user_id = ?", c.req.param("id"), user.id);
    if (!r) throw notFound();
    const count = await first<{ n: number }>(c.env.DB, "SELECT COUNT(*) AS n FROM review_photos WHERE review_id = ?", r.id);
    if ((count?.n ?? 0) >= 3) throw badRequest("too_many_photos", "3 photos maximum.");
    const type = c.req.header("Content-Type") ?? "";
    if (!["image/jpeg", "image/png", "image/webp"].includes(type)) throw badRequest("invalid_type", "Formats acceptés : JPEG, PNG, WebP.");
    const buf = await c.req.arrayBuffer();
    if (buf.byteLength > 5 * 1024 * 1024) throw badRequest("too_large", "Image trop lourde (5 Mo maximum).");
    const key = `reviews/${r.id}/${newId()}.${type.split("/")[1]}`;
    await c.env.MEDIA.put(key, buf, { httpMetadata: { contentType: type } });
    await run(c.env.DB, "INSERT INTO review_photos (id, review_id, r2_key, created_at) VALUES (?, ?, ?, ?)", newId("rph"), r.id, key, Date.now());
    return c.json({ key }, 201);
  })
  .post("/:id/flag", async (c) => {
    await rateLimit(c.env.DB, `flag:${clientIp(c.req.raw)}`, 20, 3600);
    const body = z.object({ reason: z.string().trim().max(300).optional() }).parse(await c.req.json());
    const reporter = c.get("user")?.id ?? `ip:${await sha256Hex(clientIp(c.req.raw))}`;
    const res = await c.env.DB.prepare("INSERT INTO review_flags (review_id, reporter, reason, created_at) SELECT id, ?, ?, ? FROM reviews WHERE id = ? ON CONFLICT DO NOTHING")
      .bind(reporter, body.reason ?? null, Date.now(), c.req.param("id")).run();
    if (res.meta.changes) await run(c.env.DB, "UPDATE reviews SET flagged_count = flagged_count + 1 WHERE id = ?", c.req.param("id"));
    return c.json({ ok: true });
  });

export const adminReviewRoutes = new Hono<AppEnv>()
  .use(requirePermission("reviews.moderate"))
  .get("/", async (c) => {
    const status = c.req.query("status") ?? "pending";
    const reviews = await all(c.env.DB,
      `SELECT r.id, r.order_id AS orderId, o.number, r.author_name AS authorName, r.rating, r.food_rating AS foodRating, r.delivery_rating AS deliveryRating,
              r.comment, r.status, r.verified, r.reply, r.flagged_count AS flaggedCount, r.created_at AS createdAt,
              (SELECT json_group_array(r2_key) FROM review_photos p WHERE p.review_id = r.id) AS photos
       FROM reviews r JOIN orders o ON o.id = r.order_id WHERE r.status = ? OR (? = 'flagged' AND r.flagged_count > 0) ORDER BY r.created_at DESC LIMIT 200`, status, status);
    return c.json({ reviews });
  })
  .patch("/:id", async (c) => {
    const user = c.get("user")!;
    const body = z.object({ status: z.enum(["pending", "published", "hidden"]).optional(), reply: z.string().trim().max(1500).nullable().optional() }).parse(await c.req.json());
    const res = await run(c.env.DB,
      "UPDATE reviews SET status = COALESCE(?, status), reply = CASE WHEN ? THEN ? ELSE reply END, replied_at = CASE WHEN ? THEN ? ELSE replied_at END, updated_at = ? WHERE id = ?",
      body.status ?? null, body.reply !== undefined ? 1 : 0, body.reply ?? null, body.reply !== undefined ? 1 : 0, Date.now(), Date.now(), c.req.param("id"));
    if (!res.meta.changes) throw notFound();
    await audit(c.env.DB, { actorId: user.id, action: "review.moderate", entity: "review", entityId: c.req.param("id"), details: body });
    return c.json({ ok: true });
  });

/* ================================================================== Événements et commandes de groupe */
export const groupRoutes = new Hono<AppEnv>()
  .post("/", async (c) => {
    const ip = clientIp(c.req.raw);
    await rateLimit(c.env.DB, `group:${ip}`, 5, 3600);
    const body = z.object({
      eventType: z.enum(["birthday", "corporate", "meeting", "family", "event", "bulk"]), name: v.name, email: v.email, phone: v.phone,
      company: z.string().trim().max(80).optional(), eventDate: v.localDate, eventTime: v.localTime.optional(), guests: z.number().int().min(1).max(2000),
      fulfillment: z.enum(["delivery", "pickup", "on_site"]), details: z.string().trim().min(10).max(3000), turnstileToken: z.string().optional(),
    }).parse(await c.req.json());
    await verifyTurnstile(c.env, body.turnstileToken, ip);
    const rules = await getSetting(c.env.DB, "group.rules");
    const earliest = toLocal(Date.now() + rules.minLeadHours * 3600e3).date;
    if (body.eventDate < earliest) throw badRequest("too_soon", `Les demandes d'événement doivent être faites au moins ${rules.minLeadHours} h à l'avance.`);
    const id = newId("grp");
    const token = randomToken(24);
    const now = Date.now();
    await run(c.env.DB,
      `INSERT INTO group_requests (id, user_id, event_type, name, email, phone, company, event_date, event_time, guests, fulfillment, details, token_hash, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, c.get("user")?.id ?? null, body.eventType, body.name, body.email, v.toE164(body.phone), body.company ?? null, body.eventDate, body.eventTime ?? null,
      body.guests, body.fulfillment, body.details, await sha256Hex(token), now, now);
    await enqueueNotification(c.env, { audience: "staff", channel: "internal", template: "staff_group_request", payload: { requestId: id, name: body.name, guests: body.guests, date: body.eventDate } });
    return c.json({ id, token }, 201);
  })
  .get("/:token", async (c) => {
    const g = await first(c.env.DB,
      "SELECT id, event_type AS eventType, event_date AS eventDate, guests, status, quote_cents AS quoteCents, quote_message AS quoteMessage FROM group_requests WHERE token_hash = ?",
      await sha256Hex(c.req.param("token")));
    if (!g) throw notFound("Demande introuvable.");
    return c.json({ request: g });
  })
  .post("/:token/respond", async (c) => {
    const body = z.object({ accept: z.boolean() }).parse(await c.req.json());
    const res = await run(c.env.DB, "UPDATE group_requests SET status = ?, updated_at = ? WHERE token_hash = ? AND status = 'quoted'",
      body.accept ? "accepted" : "declined", Date.now(), await sha256Hex(c.req.param("token")));
    if (!res.meta.changes) throw conflict("not_quoted", "Aucune proposition en attente de réponse.");
    await enqueueNotification(c.env, { audience: "staff", channel: "internal", template: "staff_group_response", payload: { accepted: body.accept } });
    return c.json({ ok: true });
  });

export const adminGroupRoutes = new Hono<AppEnv>()
  .use(requirePermission("reservations.manage"))
  .get("/", async (c) => {
    const requests = await all(c.env.DB,
      `SELECT id, event_type AS eventType, name, email, phone, company, event_date AS eventDate, event_time AS eventTime, guests, fulfillment, details, status,
              quote_cents AS quoteCents, quote_message AS quoteMessage, order_id AS orderId, created_at AS createdAt FROM group_requests ORDER BY created_at DESC LIMIT 200`);
    return c.json({ requests });
  })
  /** Envoi d'une proposition chiffrée. Un nouveau lien est généré et envoyé au client. */
  .post("/:id/quote", async (c) => {
    const user = c.get("user")!;
    const body = z.object({ quoteCents: z.number().int().positive(), message: z.string().trim().max(2000).optional() }).parse(await c.req.json());
    const g = await first<{ id: string; name: string; email: string; event_date: string; status: string }>(c.env.DB, "SELECT * FROM group_requests WHERE id = ?", c.req.param("id"));
    if (!g) throw notFound();
    if (!["new", "quoted"].includes(g.status)) throw conflict("closed", "Cette demande est déjà traitée.");
    const token = randomToken(24);
    await run(c.env.DB, "UPDATE group_requests SET status = 'quoted', quote_cents = ?, quote_message = ?, token_hash = ?, updated_at = ? WHERE id = ?",
      body.quoteCents, body.message ?? null, await sha256Hex(token), Date.now(), g.id);
    await enqueueNotification(c.env, { audience: "customer", channel: "email", recipient: g.email, template: "group_quote",
      payload: { name: g.name, date: g.event_date, quoteCents: body.quoteCents, message: body.message, token, locale: "fr" } });
    await audit(c.env.DB, { actorId: user.id, action: "group.quote", entity: "group_request", entityId: g.id, details: body });
    return c.json({ ok: true });
  })
  .patch("/:id", async (c) => {
    const body = z.object({ status: z.enum(["new", "quoted", "accepted", "declined", "converted", "cancelled"]), orderId: z.string().optional() }).parse(await c.req.json());
    await run(c.env.DB, "UPDATE group_requests SET status = ?, order_id = COALESCE(?, order_id), updated_at = ? WHERE id = ?", body.status, body.orderId ?? null, Date.now(), c.req.param("id"));
    return c.json({ ok: true });
  });

/* ================================================================== Fidélité et récurrences (client) */
export const loyaltyRoutes = new Hono<AppEnv>()
  .get("/rewards", async (c) => {
    const rewards = await all(c.env.DB, "SELECT id, name_fr, name_en, name_ar, points_cost AS pointsCost, reward_kind AS kind, value, valid_days AS validDays FROM loyalty_rewards WHERE active = 1 ORDER BY points_cost");
    const rules = await getSetting(c.env.DB, "loyalty.rules");
    return c.json({ enabled: rules.enabled, pointsPerDollar: rules.pointsPerDollar, rewards });
  })
  .get("/me", requireAuth, async (c) => {
    const user = c.get("user")!;
    const account = await first(c.env.DB, "SELECT points_balance AS balance, lifetime_points AS lifetime, orders_count AS ordersCount FROM loyalty_accounts WHERE user_id = ?", user.id);
    const history = await all(c.env.DB, "SELECT kind, points, note, created_at AS createdAt FROM loyalty_transactions WHERE user_id = ? ORDER BY created_at DESC LIMIT 100", user.id);
    const coupons = await all(c.env.DB,
      `SELECT code, description, kind, value, ends_at AS endsAt, (SELECT COUNT(*) FROM coupon_redemptions r WHERE r.coupon_id = coupons.id AND r.voided_at IS NULL) AS used
       FROM coupons WHERE user_id = ? AND active = 1 ORDER BY created_at DESC`, user.id);
    return c.json({ account: account ?? { balance: 0, lifetime: 0, ordersCount: 0 }, history, coupons });
  })
  .post("/redeem/:rewardId", requireAuth, async (c) => {
    if (c.get("user")!.kind !== "customer") throw forbidden();
    return c.json(await redeemReward(c.env, c.get("user")!.id, c.req.param("rewardId")), 201);
  })
  .get("/recurring", requireAuth, async (c) => {
    const rows = await all(c.env.DB, "SELECT id, source_order_id AS sourceOrderId, frequency, local_time AS time, next_run_date AS nextRunDate, active, last_error AS lastError FROM recurring_orders WHERE user_id = ?", c.get("user")!.id);
    return c.json({ recurring: rows });
  })
  .post("/recurring", requireAuth, async (c) => {
    const user = c.get("user")!;
    const body = z.object({ sourceOrderId: z.string(), frequency: z.enum(["weekly", "monthly"]), startDate: v.localDate, time: v.localTime }).parse(await c.req.json());
    const o = await first(c.env.DB, "SELECT id FROM orders WHERE id = ? AND user_id = ? AND status IN ('completed','delivered','picked_up')", body.sourceOrderId, user.id);
    if (!o) throw notFound("Commande introuvable ou non terminée.");
    if (body.startDate <= toLocal(Date.now()).date) throw badRequest("invalid_date", "Choisissez une date future.");
    const [, , d] = body.startDate.split("-").map(Number);
    const id = newId("rec");
    const now = Date.now();
    await run(c.env.DB,
      "INSERT INTO recurring_orders (id, user_id, source_order_id, frequency, weekday, day_of_month, local_time, next_run_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      id, user.id, body.sourceOrderId, body.frequency, new Date(`${body.startDate}T12:00:00Z`).getUTCDay(), d, body.time, body.startDate, now, now);
    return c.json({ id, following: nextDate(body.startDate, body.frequency, null, d ?? null) }, 201);
  })
  .delete("/recurring/:id", requireAuth, async (c) => {
    const res = await run(c.env.DB, "UPDATE recurring_orders SET active = 0, updated_at = ? WHERE id = ? AND user_id = ?", Date.now(), c.req.param("id"), c.get("user")!.id);
    if (!res.meta.changes) throw notFound();
    return c.json({ ok: true });
  });
