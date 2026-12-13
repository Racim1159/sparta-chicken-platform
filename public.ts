import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { requireAuth } from "../auth/middleware";
import { sha256Hex } from "../lib/crypto";
import { all, first, run } from "../lib/db";
import { badRequest, notFound } from "../lib/errors";
import { clientIp, rateLimit } from "../lib/ratelimit";
import { getSetting } from "../lib/settings";
import { addDays, toLocal } from "../lib/time";
import { verifyTurnstile } from "../lib/turnstile";
import * as v from "../lib/validation";
import { hoursConfigured, isOpenAt, weeklyHours } from "../services/hours";
import { buildQuote, orderWithItems, placeOrder } from "../services/orders";
import { availableSlots } from "../services/slots";
import { createPaymentForOrder } from "../services/stripe";

export const lineSchema = z.object({
  productId: v.id,
  quantity: z.number().int().min(1).max(99),
  optionValueIds: z.array(v.id).max(40).default([]),
  instructions: z.string().max(300).optional(),
});

const addressSchema = z.object({
  streetNumber: z.string().trim().min(1).max(12),
  street: z.string().trim().min(2).max(120),
  apartment: z.string().trim().max(20).optional(),
  city: z.string().trim().min(2).max(80),
  postalCode: v.postalCode,
  instructions: z.string().trim().max(300).optional(),
});

const quoteSchema = z.object({
  items: z.array(lineSchema).min(1).max(60),
  fulfillment: z.enum(["delivery", "pickup"]),
  timing: z.enum(["asap", "scheduled"]),
  scheduledDate: v.localDate.optional(),
  scheduledTime: v.localTime.optional(),
  address: addressSchema.optional(),
  couponCode: z.string().trim().max(40).optional(),
  tipCents: z.number().int().min(0).max(100_00).default(0),
  locale: v.locale.default("fr"),
});

const checkoutSchema = quoteSchema.extend({
  customer: z.object({ name: z.string().trim().min(2).max(80), email: v.email, phone: v.phone }),
  paymentMethod: z.enum(["card", "cash_on_delivery", "pay_at_pickup"]),
  notes: z.string().trim().max(500).optional(),
  idempotencyKey: z.string().min(16).max(80),
  turnstileToken: z.string().optional(),
});

const PUBLIC_PRODUCT_COLS = `p.id, p.category_id AS categoryId, p.slug, p.name_fr, p.name_en, p.name_ar, p.description_fr, p.description_en, p.description_ar,
  p.image_key AS imageKey, p.price_cents AS priceCents, p.prep_minutes AS prepMinutes, p.max_quantity AS maxQuantity, p.is_halal AS isHalal,
  p.is_signature AS isSignature, p.is_new AS isNew, p.is_family AS isFamily, p.stock_status AS stockStatus, p.sort_order AS sortOrder,
  n.calories, n.protein_g AS proteinG, n.carbs_g AS carbsG, n.fat_g AS fatG, n.fiber_g AS fiberG, n.sodium_mg AS sodiumMg, n.is_estimate AS nutritionEstimate`;

const SELLABLE = `p.deleted_at IS NULL AND p.available = 1 AND c.active = 1 AND c.deleted_at IS NULL
  AND (p.available_from IS NULL OR p.available_from <= ?) AND (p.available_until IS NULL OR p.available_until > ?)`;

export const publicRoutes = new Hono<AppEnv>()
  /** Informations publiques du restaurant : identité, adresse, horaires, livraison, paiements, état d'ouverture. */
  .get("/store", async (c) => {
    const db = c.env.DB;
    const [identity, address, delivery, ordering, payments, reservations, branding, loyalty, assistant] = await Promise.all([
      getSetting(db, "store.identity"), getSetting(db, "store.address"), getSetting(db, "delivery.rules"), getSetting(db, "ordering.rules"),
      getSetting(db, "payments.methods"), getSetting(db, "reservations.rules"), getSetting(db, "branding"), getSetting(db, "loyalty.rules"),
      getSetting(db, "assistant.settings"),
    ]);
    const now = Date.now();
    const configured = await hoursConfigured(db);
    return c.json({
      identity, address: { line: address.line, city: address.city, province: address.province, postalCode: address.postalCode, lat: address.lat, lng: address.lng },
      hours: await weeklyHours(db),
      exceptions: await all(db, "SELECT local_date AS date, service, closed, opens, closes, reason FROM schedule_exceptions WHERE local_date >= ? ORDER BY local_date LIMIT 20", toLocal(now).date),
      open: configured ? { restaurant: await isOpenAt(db, "restaurant", now), pickup: await isOpenAt(db, "pickup", now), delivery: await isOpenAt(db, "delivery", now) } : null,
      hoursConfigured: configured,
      delivery: { enabled: delivery.enabled, radiusKm: delivery.radiusM / 1000, feeCents: delivery.feeCents, minOrderCents: delivery.minOrderCents, freeOverCents: delivery.freeOverCents, addressCheckAvailable: !!c.env.GOOGLE_MAPS_API_KEY && address.lat !== null },
      ordering: { asapEnabled: ordering.asapEnabled, scheduledEnabled: ordering.scheduledEnabled, maxDaysAhead: ordering.maxDaysAhead },
      payments: {
        card: payments.card && !!c.env.STRIPE_SECRET_KEY && !!c.env.STRIPE_PUBLISHABLE_KEY,
        cashOnDelivery: payments.cashOnDelivery, payAtPickup: payments.payAtPickup, stripePublishableKey: c.env.STRIPE_PUBLISHABLE_KEY || null,
      },
      reservations: { enabled: reservations.enabled, maxPartyOnline: reservations.maxPartyOnline, maxDaysAhead: reservations.maxDaysAhead },
      branding, loyaltyEnabled: loyalty.enabled, assistantEnabled: assistant.enabled,
      turnstileSiteKey: c.env.TURNSTILE_SECRET_KEY ? c.env.TURNSTILE_SITE_KEY || null : null,
      timezone: "America/Montreal",
    });
  })

  /** Menu complet depuis D1 : catégories, produits vendables, nutrition, allergènes, groupes d'options. */
  .get("/menu", async (c) => {
    const db = c.env.DB;
    const now = Date.now();
    const categories = await all(db,
      `SELECT id, slug, name_fr, name_en, name_ar, description_fr, description_en, description_ar, image_key AS imageKey, sort_order AS sortOrder
       FROM categories WHERE active = 1 AND deleted_at IS NULL ORDER BY sort_order, name_fr`);
    const products = await all<{ id: string }>(db,
      `SELECT ${PUBLIC_PRODUCT_COLS} FROM products p JOIN categories c ON c.id = p.category_id LEFT JOIN nutrition_facts n ON n.product_id = p.id
       WHERE ${SELLABLE} ORDER BY p.sort_order, p.name_fr`, now, now);
    const allergens = await all(db, "SELECT pa.product_id AS productId, pa.allergen_id AS id, pa.level FROM product_allergens pa");
    const optionCounts = await all<{ product_id: string; n: number }>(db, "SELECT product_id, COUNT(*) AS n FROM product_options WHERE deleted_at IS NULL GROUP BY product_id");
    const sales = await all<{ product_id: string; qty: number }>(db,
      `SELECT oi.product_id, SUM(oi.quantity) AS qty FROM order_items oi JOIN orders o ON o.id = oi.order_id
       WHERE o.status NOT IN ('cancelled','rejected') AND o.created_at > ? GROUP BY oi.product_id ORDER BY qty DESC LIMIT 8`, now - 30 * 86400e3);
    return c.json({
      categories,
      products: products.map((p) => ({
        ...p,
        allergens: allergens.filter((a: any) => a.productId === p.id).map((a: any) => ({ id: a.id, level: a.level })),
        hasOptions: (optionCounts.find((o) => o.product_id === p.id)?.n ?? 0) > 0,
      })),
      // Meilleures ventes calculées sur les 30 derniers jours de commandes réelles (vide tant qu'il n'y a pas de ventes).
      bestSellerIds: sales.map((s) => s.product_id),
      allergenList: await all(db, "SELECT id, name_fr, name_en, name_ar FROM allergens ORDER BY name_fr"),
    });
  })

  .get("/products/:slug", async (c) => {
    const db = c.env.DB;
    const now = Date.now();
    const p = await first<{ id: string }>(db,
      `SELECT ${PUBLIC_PRODUCT_COLS} FROM products p JOIN categories c ON c.id = p.category_id LEFT JOIN nutrition_facts n ON n.product_id = p.id
       WHERE (p.slug = ? OR p.id = ?) AND ${SELLABLE}`, c.req.param("slug"), c.req.param("slug"), now, now);
    if (!p) throw notFound("Produit introuvable ou indisponible.");
    const options = await all<{ id: string }>(db,
      `SELECT id, kind, name_fr, name_en, name_ar, min_select AS minSelect, max_select AS maxSelect FROM product_options
       WHERE product_id = ? AND deleted_at IS NULL ORDER BY sort_order`, p.id);
    const values = options.length ? await all<{ optionId: string; id: string }>(db,
      `SELECT v.id, v.option_id AS optionId, v.name_fr, v.name_en, v.name_ar, v.price_delta_cents AS priceDeltaCents, v.is_default AS isDefault,
              n.calories, n.protein_g AS proteinG, n.carbs_g AS carbsG, n.fat_g AS fatG, n.fiber_g AS fiberG, n.sodium_mg AS sodiumMg
       FROM product_option_values v LEFT JOIN nutrition_facts n ON n.option_value_id = v.id
       WHERE v.deleted_at IS NULL AND v.available = 1 AND v.option_id IN (${options.map(() => "?").join(",")}) ORDER BY v.sort_order`,
      ...options.map((o) => o.id)) : [];
    const valueAllergens = values.length ? await all<{ optionValueId: string }>(db,
      `SELECT option_value_id AS optionValueId, allergen_id AS id, level FROM option_value_allergens WHERE option_value_id IN (${values.map(() => "?").join(",")})`,
      ...values.map((v) => v.id)) : [];
    const allergens = await all(db, "SELECT allergen_id AS id, level FROM product_allergens WHERE product_id = ?", p.id);
    return c.json({
      product: { ...p, allergens },
      options: options.map((o) => ({
        ...o,
        values: values.filter((v) => v.optionId === o.id).map((v) => ({ ...v, allergens: valueAllergens.filter((a) => a.optionValueId === v.id) })),
      })),
    });
  })

  .get("/slots", async (c) => {
    const q = z.object({ fulfillment: z.enum(["delivery", "pickup"]), date: v.localDate.optional() }).parse(c.req.query());
    const rules = await getSetting(c.env.DB, "ordering.rules");
    const today = toLocal(Date.now()).date;
    if (q.date) {
      const slots = await availableSlots(c.env.DB, q.fulfillment, q.date);
      return c.json({ date: q.date, slots: slots.map((s) => ({ time: s.time, remaining: s.remaining })) });
    }
    // Sans date : jours ayant au moins un créneau disponible.
    const days = [];
    for (let i = 0; i <= rules.maxDaysAhead; i++) {
      const date = addDays(today, i);
      const slots = await availableSlots(c.env.DB, q.fulfillment, date);
      days.push({ date, available: slots.length });
    }
    return c.json({ days });
  })

  .post("/quote", async (c) => {
    await rateLimit(c.env.DB, `quote:${clientIp(c.req.raw)}`, 120, 60);
    const body = quoteSchema.parse(await c.req.json());
    const user = c.get("user");
    const q = await buildQuote(c.env, { ...body, userId: user?.id ?? null, email: user?.email ?? null });
    return c.json({
      lines: q.lines, totals: q.totals, coupon: q.coupon,
      delivery: q.delivery ? { feeCents: q.delivery.feeCents, formatted: q.delivery.formatted, etaMinutes: q.delivery.travelMinutes } : null,
      promisedAt: q.promisedAt, slot: q.slot,
    });
  })

  .post("/orders", async (c) => {
    const ip = clientIp(c.req.raw);
    await rateLimit(c.env.DB, `checkout:${ip}`, 20, 600);
    const body = checkoutSchema.parse(await c.req.json());
    const user = c.get("user");
    if (!user) await verifyTurnstile(c.env, body.turnstileToken, ip);
    const placed = await placeOrder(c.env, { ...body, customer: { ...body.customer, phone: v.toE164(body.customer.phone) } }, user?.id ?? null);
    let payment: { clientSecret: string } | null = null;
    if (placed.paymentMethod === "card" && ["received"].includes(placed.status)) {
      payment = await createPaymentForOrder(c.env, placed.id);
    }
    return c.json({ order: { id: placed.id, number: placed.number, status: placed.status, totalCents: placed.totalCents }, trackingToken: placed.trackingToken, payment, duplicate: placed.existing }, placed.existing ? 200 : 201);
  })

  /** Suivi par lien sécurisé (invités) : le jeton n'est stocké qu'en empreinte. */
  .get("/track/:token", async (c) => {
    await rateLimit(c.env.DB, `track:${clientIp(c.req.raw)}`, 240, 60);
    const hash = await sha256Hex(c.req.param("token"));
    const row = await first<{ id: string }>(c.env.DB, "SELECT id FROM orders WHERE tracking_token_hash = ?", hash);
    if (!row) throw notFound("Commande introuvable. Vérifiez votre lien de suivi.");
    return c.json(await trackingView(c.env.DB, row.id));
  })

  .get("/content/:slug", async (c) => {
    const page = await first(c.env.DB, "SELECT slug, title_fr, title_en, title_ar, body_fr, body_en, body_ar, updated_at AS updatedAt FROM content_pages WHERE slug = ? AND published = 1", c.req.param("slug"));
    if (!page) throw notFound("Page non publiée.");
    return c.json({ page });
  })

  .post("/contact", async (c) => {
    const ip = clientIp(c.req.raw);
    await rateLimit(c.env.DB, `contact:${ip}`, 5, 3600);
    const body = z.object({ name: v.name, email: v.email, phone: z.string().max(30).optional(), subject: z.string().trim().min(2).max(120), message: z.string().trim().min(10).max(3000), turnstileToken: z.string().optional() }).parse(await c.req.json());
    await verifyTurnstile(c.env, body.turnstileToken, ip);
    await run(c.env.DB, "INSERT INTO contact_messages (id, name, email, phone, subject, message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      crypto.randomUUID(), body.name, body.email, body.phone ?? null, body.subject, body.message, Date.now());
    return c.json({ ok: true }, 201);
  });

/** Vue de suivi sans données internes (pas de distance exacte, pas de notes internes). */
export async function trackingView(db: D1Database, orderId: string) {
  const data = await orderWithItems(db, orderId);
  if (!data) throw notFound();
  const o = data.order as any;
  const assignment = await first<{ id: string; status: string; driver_user_id: string | null; display_name: string | null; gps_consent_at: number | null }>(db,
    `SELECT a.id, a.status, a.driver_user_id, s.display_name, s.gps_consent_at FROM delivery_assignments a LEFT JOIN staff s ON s.user_id = a.driver_user_id
     WHERE a.order_id = ? AND a.status != 'cancelled' ORDER BY a.created_at DESC LIMIT 1`, orderId);
  let driverLocation = null;
  if (assignment?.gps_consent_at && ["picked_up", "en_route", "arrived"].includes(assignment.status)) {
    // Position réelle uniquement : partagée avec consentement et datant de moins de 3 minutes.
    driverLocation = await first(db,
      "SELECT lat, lng, created_at AS at FROM delivery_events WHERE assignment_id = ? AND lat IS NOT NULL AND created_at > ? ORDER BY created_at DESC LIMIT 1",
      assignment.id, Date.now() - 3 * 60e3);
  }
  return {
    order: {
      id: o.id, number: o.number, status: o.status, fulfillment: o.fulfillment, timing: o.timing, paymentMethod: o.payment_method, paymentStatus: o.payment_status,
      promisedAt: o.promised_at, createdAt: o.created_at, updatedAt: o.updated_at,
      subtotalCents: o.subtotal_cents, discountCents: o.discount_cents, deliveryFeeCents: o.delivery_fee_cents, tpsCents: o.tps_cents, tvqCents: o.tvq_cents,
      tipCents: o.tip_cents, totalCents: o.total_cents, totalCalories: o.total_calories, nutritionIncomplete: !!o.nutrition_incomplete,
      addressLine: o.address_line, city: o.city, cancelReason: o.cancel_reason ?? o.reject_reason ?? null,
    },
    items: data.items.map((i: any) => ({ name: i.name, quantity: i.quantity, lineTotalCents: i.line_total_cents, calories: i.calories, options: i.options.map((x: any) => x.value_name), instructions: i.instructions })),
    events: data.events.filter((e: any) => !e.internal).map((e: any) => ({ status: e.to_status, at: e.created_at, note: e.to_status === "cancelled" || e.to_status === "rejected" ? e.note : null })),
    driver: assignment && assignment.driver_user_id ? { name: assignment.display_name, status: assignment.status } : null,
    driverLocation,
  };
}

/** Panier sauvegardé (clients connectés), favoris et historique. */
export const meRoutes = new Hono<AppEnv>()
  .use(requireAuth)
  .get("/cart", async (c) => {
    const row = await first<{ items: string; coupon_code: string | null }>(c.env.DB, "SELECT items, coupon_code FROM carts WHERE user_id = ?", c.get("user")!.id);
    return c.json({ items: row ? JSON.parse(row.items) : [], couponCode: row?.coupon_code ?? null });
  })
  .put("/cart", async (c) => {
    const body = z.object({ items: z.array(lineSchema).max(60), couponCode: z.string().max(40).nullable().optional() }).parse(await c.req.json());
    const now = Date.now();
    await run(c.env.DB,
      `INSERT INTO carts (id, user_id, items, coupon_code, updated_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET items = excluded.items, coupon_code = excluded.coupon_code, updated_at = excluded.updated_at, expires_at = excluded.expires_at`,
      crypto.randomUUID(), c.get("user")!.id, JSON.stringify(body.items), body.couponCode ?? null, now, now + 30 * 86400e3);
    return c.json({ ok: true });
  })
  .get("/favorites", async (c) => {
    const rows = await all(c.env.DB, "SELECT product_id AS productId FROM favorites WHERE user_id = ? ORDER BY created_at DESC", c.get("user")!.id);
    return c.json({ favorites: rows.map((r: any) => r.productId) });
  })
  .put("/favorites/:productId", async (c) => {
    const p = await first(c.env.DB, "SELECT id FROM products WHERE id = ? AND deleted_at IS NULL", c.req.param("productId"));
    if (!p) throw notFound("Produit introuvable.");
    await run(c.env.DB, "INSERT OR IGNORE INTO favorites (user_id, product_id, created_at) VALUES (?, ?, ?)", c.get("user")!.id, c.req.param("productId"), Date.now());
    return c.json({ ok: true });
  })
  .delete("/favorites/:productId", async (c) => {
    await run(c.env.DB, "DELETE FROM favorites WHERE user_id = ? AND product_id = ?", c.get("user")!.id, c.req.param("productId"));
    return c.json({ ok: true });
  })
  .get("/orders", async (c) => {
    const orders = await all(c.env.DB,
      `SELECT id, number, status, fulfillment, timing, total_cents AS totalCents, promised_at AS promisedAt, created_at AS createdAt, payment_status AS paymentStatus,
              (SELECT COUNT(*) FROM reviews r WHERE r.order_id = orders.id) AS reviewed
       FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 100`, c.get("user")!.id);
    return c.json({ orders });
  })
  .get("/orders/:id", async (c) => {
    const row = await first<{ id: string }>(c.env.DB, "SELECT id FROM orders WHERE id = ? AND user_id = ?", c.req.param("id"), c.get("user")!.id);
    if (!row) throw notFound("Commande introuvable.");
    return c.json(await trackingView(c.env.DB, row.id));
  })
  /** Recommander : renvoie les lignes d'une ancienne commande encore disponibles, à remettre dans le panier. */
  .get("/orders/:id/reorder", async (c) => {
    const row = await first<{ id: string }>(c.env.DB, "SELECT id FROM orders WHERE id = ? AND user_id = ?", c.req.param("id"), c.get("user")!.id);
    if (!row) throw notFound("Commande introuvable.");
    const items = await all<{ id: string; product_id: string; quantity: number; instructions: string | null }>(c.env.DB,
      "SELECT id, product_id, quantity, instructions FROM order_items WHERE order_id = ?", row.id);
    const opts = await all<{ order_item_id: string; option_value_id: string }>(c.env.DB,
      `SELECT order_item_id, option_value_id FROM order_item_options WHERE order_item_id IN (SELECT id FROM order_items WHERE order_id = ?)`, row.id);
    return c.json({
      items: items.map((i) => ({ productId: i.product_id, quantity: i.quantity, instructions: i.instructions ?? undefined, optionValueIds: opts.filter((o) => o.order_item_id === i.id).map((o) => o.option_value_id) })),
    });
  });

export { badRequest };
