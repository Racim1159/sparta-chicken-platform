import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { requirePermission } from "../auth/middleware";
import { audit } from "../lib/audit";
import { newId } from "../lib/crypto";
import { all, first, run } from "../lib/db";
import { badRequest, conflict, notFound } from "../lib/errors";
import { getSetting, setSetting, type SettingKey } from "../lib/settings";
import { addDays, localToUtc, toLocal } from "../lib/time";
import * as v from "../lib/validation";
import { geocode } from "../services/delivery";
import { grantPoints } from "../services/loyalty";
import { enqueueNotification } from "../services/notifications";
import { csvResponse } from "./ops";

/* ================================================================== Paramètres */
const settingSchemas: Partial<Record<SettingKey, z.ZodTypeAny>> = {
  "store.identity": z.object({ name: z.string().trim().min(1).max(80), phone: z.string().max(30), email: z.string().max(120), social: z.record(z.string().url().or(z.literal(""))) }),
  "store.address": z.object({ line: z.string().trim().min(3).max(120), city: z.string().trim().min(2).max(80), province: z.string().length(2), postalCode: z.string().max(7), country: z.literal("CA"), lat: z.number().nullable(), lng: z.number().nullable() }),
  "delivery.rules": z.object({ enabled: z.boolean(), radiusM: z.number().int().min(500).max(100000), feeCents: z.number().int().min(0).max(10000), minOrderCents: z.number().int().min(0), freeOverCents: z.number().int().min(0).nullable(), avgSpeedKmh: z.number().min(5).max(90), handoffMinutes: z.number().int().min(0).max(30), driversSelfAssign: z.boolean(), maxDeliveryMinutes: z.number().int().min(10).max(180) }),
  "tax.quebec": z.object({ tpsRateMilliPct: z.number().int().min(0).max(30000), tvqRateMilliPct: z.number().int().min(0).max(30000), tpsNumber: z.string().max(30), tvqNumber: z.string().max(30), taxDeliveryFee: z.boolean(), taxTips: z.boolean() }),
  "ordering.rules": z.object({ asapEnabled: z.boolean(), scheduledEnabled: z.boolean(), maxDaysAhead: z.number().int().min(0).max(60), slotIntervalMin: z.number().int().refine((n) => [10, 15, 20, 30, 60].includes(n)), slotCapacityDelivery: z.number().int().min(0).max(200), slotCapacityPickup: z.number().int().min(0).max(200), minLeadMinutes: z.number().int().min(10).max(1440), sameDayCutoff: v.localTime.nullable(), kitchenCapacityPer15Min: z.number().int().min(1).max(200), releaseBufferMin: z.number().int().min(0).max(120), reminderMinutesBefore: z.number().int().min(0).max(1440) }),
  "payments.methods": z.object({ card: z.boolean(), cashOnDelivery: z.boolean(), payAtPickup: z.boolean() }),
  "reservations.rules": z.object({ enabled: z.boolean(), slotIntervalMin: z.number().int().min(15).max(120), durationMin: z.number().int().min(30).max(300), maxPartyAuto: z.number().int().min(1).max(50), maxPartyOnline: z.number().int().min(1).max(200), autoConfirm: z.boolean(), maxDaysAhead: z.number().int().min(1).max(180), minLeadMinutes: z.number().int().min(0).max(2880), lateGraceMin: z.number().int().min(5).max(120), reminderHoursBefore: z.number().int().min(0).max(72) }),
  "group.rules": z.object({ maxItemsDirect: z.number().int().min(1), maxTotalCentsDirect: z.number().int().min(0), minLeadHours: z.number().int().min(0).max(720) }),
  "loyalty.rules": z.object({ enabled: z.boolean(), pointsPerDollar: z.number().int().min(0).max(100), welcomePoints: z.number().int().min(0), birthdayPoints: z.number().int().min(0), milestoneEvery: z.number().int().min(0), milestonePoints: z.number().int().min(0) }),
  "assistant.settings": z.object({ enabled: z.boolean(), model: z.string().max(80), handoffEmail: z.string().max(120) }),
  branding: z.object({ logoKey: z.string().nullable(), logoDarkKey: z.string().nullable(), heroVideoKey: z.string().nullable(), heroPosterKey: z.string().nullable() }),
};

export const adminSettingsRoutes = new Hono<AppEnv>()
  .use(requirePermission("settings.manage"))
  .get("/", async (c) => {
    const rows = await all<{ key: string; value: string; updated_at: number }>(c.env.DB, "SELECT key, value, updated_at FROM store_settings");
    return c.json({ settings: Object.fromEntries(rows.map((r) => [r.key, JSON.parse(r.value)])) });
  })
  .put("/:key", async (c) => {
    const key = c.req.param("key") as SettingKey;
    const schema = settingSchemas[key];
    if (!schema) throw notFound("Paramètre inconnu.");
    if (key === "tax.quebec" && !c.get("user")!.permissions.has("finance.manage")) throw badRequest("forbidden", "Les paramètres fiscaux exigent la permission finances.");
    const value = schema.parse(await c.req.json());
    await setSetting(c.env.DB, key, value, c.get("user")!.id);
    await audit(c.env.DB, { actorId: c.get("user")!.id, action: "settings.update", entity: "setting", entityId: key, details: value });
    return c.json({ ok: true });
  })
  /** Positionne le restaurant sur la carte à partir de son adresse (nécessaire au calcul des zones). */
  .post("/geocode-store", async (c) => {
    const addr = await getSetting(c.env.DB, "store.address");
    const pt = await geocode(c.env, `${addr.line}, ${addr.city}, ${addr.province} ${addr.postalCode}, Canada`);
    if (!pt) throw badRequest("address_not_found", "Adresse du restaurant introuvable. Vérifiez-la.");
    await setSetting(c.env.DB, "store.address", { ...addr, lat: pt.lat, lng: pt.lng, postalCode: addr.postalCode || pt.postalCode || "" }, c.get("user")!.id);
    return c.json({ lat: pt.lat, lng: pt.lng, formatted: pt.formatted });
  })
  .get("/hours", async (c) => {
    const hours = await all(c.env.DB, "SELECT id, service, weekday, opens, closes FROM opening_hours ORDER BY service, weekday, opens");
    const exceptions = await all(c.env.DB, "SELECT id, local_date AS date, service, closed, opens, closes, reason FROM schedule_exceptions WHERE local_date >= ? ORDER BY local_date", addDays(toLocal(Date.now()).date, -30));
    return c.json({ hours, exceptions });
  })
  /** Remplace les horaires d'un service (liste complète de plages). */
  .put("/hours/:service", async (c) => {
    const service = z.enum(["restaurant", "pickup", "delivery"]).parse(c.req.param("service"));
    const body = z.array(z.object({ weekday: z.number().int().min(0).max(6), opens: v.localTime, closes: v.localTime })).max(50).parse(await c.req.json());
    for (const h of body) if (h.opens === h.closes) throw badRequest("invalid_hours", "L'heure d'ouverture et de fermeture ne peuvent pas être identiques.");
    await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM opening_hours WHERE service = ?").bind(service),
      ...body.map((h) => c.env.DB.prepare("INSERT INTO opening_hours (id, service, weekday, opens, closes) VALUES (?, ?, ?, ?, ?)").bind(newId("hrs"), service, h.weekday, h.opens, h.closes)),
    ]);
    await audit(c.env.DB, { actorId: c.get("user")!.id, action: "hours.update", entity: "opening_hours", entityId: service, details: body });
    return c.json({ ok: true });
  })
  .post("/exceptions", async (c) => {
    const body = z.object({ date: v.localDate, service: z.enum(["all", "restaurant", "pickup", "delivery"]), closed: z.boolean(), opens: v.localTime.optional(), closes: v.localTime.optional(), reason: z.string().trim().max(120).optional() })
      .refine((e) => e.closed || (e.opens && e.closes), "Indiquez les heures d'ouverture exceptionnelles.").parse(await c.req.json());
    await run(c.env.DB, "INSERT INTO schedule_exceptions (id, local_date, service, closed, opens, closes, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      newId("exc"), body.date, body.service, body.closed ? 1 : 0, body.opens ?? null, body.closes ?? null, body.reason ?? null, Date.now());
    return c.json({ ok: true }, 201);
  })
  .delete("/exceptions/:id", async (c) => {
    await run(c.env.DB, "DELETE FROM schedule_exceptions WHERE id = ?", c.req.param("id"));
    return c.json({ ok: true });
  })
  .get("/zones", async (c) => c.json({ zones: await all(c.env.DB, "SELECT * FROM delivery_zones ORDER BY radius_m") }))
  .post("/zones", async (c) => {
    const body = z.object({ name: z.string().trim().min(1).max(60), centerLat: z.number(), centerLng: z.number(), radiusM: z.number().int().min(200).max(100000), feeCents: z.number().int().min(0), minOrderCents: z.number().int().min(0).default(0), freeOverCents: z.number().int().nullable().default(null) }).parse(await c.req.json());
    const now = Date.now();
    await run(c.env.DB, "INSERT INTO delivery_zones (id, name, center_lat, center_lng, radius_m, fee_cents, min_order_cents, free_over_cents, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      newId("zon"), body.name, body.centerLat, body.centerLng, body.radiusM, body.feeCents, body.minOrderCents, body.freeOverCents, now, now);
    return c.json({ ok: true }, 201);
  })
  .patch("/zones/:id", async (c) => {
    const body = z.object({ active: z.boolean().optional(), feeCents: z.number().int().min(0).optional(), radiusM: z.number().int().min(200).optional(), minOrderCents: z.number().int().min(0).optional() }).parse(await c.req.json());
    await run(c.env.DB, "UPDATE delivery_zones SET active = COALESCE(?, active), fee_cents = COALESCE(?, fee_cents), radius_m = COALESCE(?, radius_m), min_order_cents = COALESCE(?, min_order_cents), updated_at = ? WHERE id = ?",
      body.active === undefined ? null : body.active ? 1 : 0, body.feeCents ?? null, body.radiusM ?? null, body.minOrderCents ?? null, Date.now(), c.req.param("id"));
    return c.json({ ok: true });
  })
  .get("/capacity", async (c) => {
    const date = v.localDate.parse(c.req.query("date") ?? toLocal(Date.now()).date);
    return c.json({ slots: await all(c.env.DB, "SELECT id, local_time AS time, fulfillment, capacity, reserved FROM delivery_slots WHERE local_date = ? ORDER BY local_time", date) });
  })
  /** Ajuste la capacité d'un créneau précis (jamais en dessous de ce qui est déjà réservé). */
  .put("/capacity", async (c) => {
    const body = z.object({ date: v.localDate, time: v.localTime, fulfillment: z.enum(["delivery", "pickup"]), capacity: z.number().int().min(0).max(200) }).parse(await c.req.json());
    const startsAt = localToUtc(body.date, body.time);
    if (startsAt === null) throw badRequest("invalid_time", "Heure inexistante (changement d'heure).");
    try {
      await run(c.env.DB, `INSERT INTO delivery_slots (id, local_date, local_time, fulfillment, starts_at, capacity, reserved) VALUES (?, ?, ?, ?, ?, ?, 0)
        ON CONFLICT(local_date, local_time, fulfillment) DO UPDATE SET capacity = excluded.capacity`,
        `${body.date}_${body.time}_${body.fulfillment}`, body.date, body.time, body.fulfillment, startsAt, body.capacity);
    } catch { throw conflict("below_reserved", "La capacité ne peut pas être inférieure au nombre de commandes déjà réservées."); }
    return c.json({ ok: true });
  })
  .get("/content", async (c) => c.json({ pages: await all(c.env.DB, "SELECT * FROM content_pages ORDER BY slug") }))
  .put("/content/:slug", requirePermission("content.manage"), async (c) => {
    const slug = z.enum(["about", "faq", "privacy", "terms", "refunds", "delivery-info", "allergens", "halal"]).parse(c.req.param("slug"));
    const body = z.object({ title_fr: z.string().min(1).max(120), title_en: z.string().max(120).default(""), title_ar: z.string().max(120).default(""), body_fr: z.string().max(50000), body_en: z.string().max(50000).default(""), body_ar: z.string().max(50000).default(""), published: z.boolean() }).parse(await c.req.json());
    await run(c.env.DB, `INSERT INTO content_pages (slug, title_fr, title_en, title_ar, body_fr, body_en, body_ar, published, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(slug) DO UPDATE SET title_fr = excluded.title_fr, title_en = excluded.title_en, title_ar = excluded.title_ar, body_fr = excluded.body_fr, body_en = excluded.body_en,
      body_ar = excluded.body_ar, published = excluded.published, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      slug, body.title_fr, body.title_en, body.title_ar, body.body_fr, body.body_en, body.body_ar, body.published ? 1 : 0, Date.now(), c.get("user")!.id);
    return c.json({ ok: true });
  })
  /** Logo, vidéo d'accueil, image de remplacement : stockés dans R2. */
  .put("/branding/:slot", requirePermission("media.manage"), async (c) => {
    const slot = z.enum(["logoKey", "logoDarkKey", "heroVideoKey", "heroPosterKey"]).parse(c.req.param("slot"));
    const type = c.req.header("Content-Type") ?? "";
    const allowed = slot === "heroVideoKey" ? ["video/mp4", "video/webm"] : ["image/png", "image/svg+xml", "image/webp", "image/jpeg", "image/avif"];
    if (!allowed.includes(type)) throw badRequest("invalid_type", `Formats acceptés : ${allowed.join(", ")}.`);
    const buf = await c.req.arrayBuffer();
    const max = slot === "heroVideoKey" ? 60 * 1024 * 1024 : 5 * 1024 * 1024;
    if (buf.byteLength > max) throw badRequest("too_large", `Fichier trop lourd (${max / 1024 / 1024} Mo maximum).`);
    if (type === "image/svg+xml" && /<script|on\w+=|javascript:/i.test(new TextDecoder().decode(buf))) throw badRequest("unsafe_svg", "Ce SVG contient du code actif et a été refusé.");
    const ext = type === "image/svg+xml" ? "svg" : type.split("/")[1];
    const key = `branding/${slot}-${Date.now()}.${ext}`;
    await c.env.MEDIA.put(key, buf, { httpMetadata: { contentType: type, cacheControl: "public, max-age=31536000, immutable" } });
    const branding = await getSetting(c.env.DB, "branding");
    await setSetting(c.env.DB, "branding", { ...branding, [slot]: key }, c.get("user")!.id);
    await run(c.env.DB, "INSERT INTO media (key, kind, content_type, size_bytes, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?, ?)", key, slot.startsWith("logo") ? "logo" : "hero", type, buf.byteLength, c.get("user")!.id, Date.now());
    return c.json({ key });
  });

/* ================================================================== Stocks */
export const adminInventoryRoutes = new Hono<AppEnv>()
  .use(requirePermission("inventory.manage"))
  .get("/", async (c) => {
    const ingredients = await all(c.env.DB,
      `SELECT i.*, COALESCE(inv.quantity, 0) AS quantity, inv.last_received_at AS lastReceivedAt, s.name AS supplierName,
              CASE WHEN i.track_stock = 1 AND COALESCE(inv.quantity, 0) <= i.min_threshold THEN 1 ELSE 0 END AS lowStock
       FROM ingredients i LEFT JOIN inventory inv ON inv.ingredient_id = i.id LEFT JOIN suppliers s ON s.id = i.supplier_id ORDER BY lowStock DESC, i.name`);
    const suppliers = await all(c.env.DB, "SELECT * FROM suppliers ORDER BY name");
    return c.json({ ingredients, suppliers });
  })
  .post("/ingredients", async (c) => {
    const body = z.object({ name: z.string().trim().min(1).max(80), unit: z.enum(["g", "kg", "ml", "l", "unit"]), unitCostMicros: z.number().int().min(0), supplierId: z.string().nullable().default(null), minThreshold: z.number().min(0).default(0), trackStock: z.boolean().default(true) }).parse(await c.req.json());
    const id = newId("ing");
    const now = Date.now();
    await c.env.DB.batch([
      c.env.DB.prepare("INSERT INTO ingredients (id, name, unit, unit_cost_micros, supplier_id, min_threshold, track_stock, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(id, body.name, body.unit, body.unitCostMicros, body.supplierId, body.minThreshold, body.trackStock ? 1 : 0, now, now),
      c.env.DB.prepare("INSERT INTO inventory (ingredient_id, quantity, updated_at) VALUES (?, 0, ?)").bind(id, now),
    ]);
    return c.json({ id }, 201);
  })
  .patch("/ingredients/:id", async (c) => {
    const body = z.object({ name: z.string().trim().min(1).max(80).optional(), unitCostMicros: z.number().int().min(0).optional(), supplierId: z.string().nullable().optional(), minThreshold: z.number().min(0).optional(), trackStock: z.boolean().optional(), active: z.boolean().optional() }).parse(await c.req.json());
    await run(c.env.DB, `UPDATE ingredients SET name = COALESCE(?, name), unit_cost_micros = COALESCE(?, unit_cost_micros), supplier_id = CASE WHEN ? THEN ? ELSE supplier_id END,
      min_threshold = COALESCE(?, min_threshold), track_stock = COALESCE(?, track_stock), active = COALESCE(?, active), updated_at = ? WHERE id = ?`,
      body.name ?? null, body.unitCostMicros ?? null, body.supplierId !== undefined ? 1 : 0, body.supplierId ?? null, body.minThreshold ?? null,
      body.trackStock === undefined ? null : body.trackStock ? 1 : 0, body.active === undefined ? null : body.active ? 1 : 0, Date.now(), c.req.param("id"));
    return c.json({ ok: true });
  })
  /** Mouvement manuel : entrée, sortie, perte, inventaire (comptage) ou correction — toujours journalisé. */
  .post("/movements", async (c) => {
    const user = c.get("user")!;
    const body = z.object({ ingredientId: z.string(), kind: z.enum(["in", "out", "loss", "count", "adjustment"]), quantity: z.number().min(-1e9).max(1e9), unitCostMicros: z.number().int().min(0).optional(), reason: z.string().trim().max(200).optional() }).parse(await c.req.json());
    if (["out", "loss", "adjustment"].includes(body.kind) && !body.reason) throw badRequest("reason_required", "Indiquez un motif.");
    const inv = await first<{ quantity: number }>(c.env.DB, "SELECT quantity FROM inventory WHERE ingredient_id = ?", body.ingredientId);
    if (!inv) throw notFound("Ingrédient introuvable.");
    const delta = body.kind === "count" ? body.quantity - inv.quantity : body.kind === "in" ? Math.abs(body.quantity) : body.kind === "adjustment" ? body.quantity : -Math.abs(body.quantity);
    const now = Date.now();
    try {
      await c.env.DB.batch([
        c.env.DB.prepare("UPDATE inventory SET quantity = quantity + ?, last_received_at = CASE WHEN ? THEN ? ELSE last_received_at END, updated_at = ? WHERE ingredient_id = ?")
          .bind(delta, body.kind === "in" ? 1 : 0, now, now, body.ingredientId),
        c.env.DB.prepare("INSERT INTO inventory_movements (id, ingredient_id, kind, quantity_delta, unit_cost_micros, reason, actor_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(newId("imv"), body.ingredientId, body.kind, delta, body.unitCostMicros ?? null, body.reason ?? null, user.id, now),
        ...(body.kind === "in" && body.unitCostMicros !== undefined ? [c.env.DB.prepare("UPDATE ingredients SET unit_cost_micros = ?, updated_at = ? WHERE id = ?").bind(body.unitCostMicros, now, body.ingredientId)] : []),
      ]);
    } catch (e) {
      if (String((e as Error).message).includes("quantity >= 0")) throw conflict("negative_stock", "Le stock ne peut pas devenir négatif.");
      throw e;
    }
    await audit(c.env.DB, { actorId: user.id, action: `inventory.${body.kind}`, entity: "ingredient", entityId: body.ingredientId, details: { delta, reason: body.reason } });
    return c.json({ ok: true, delta });
  })
  .get("/movements", async (c) => {
    const ingredientId = c.req.query("ingredientId");
    const rows = await all(c.env.DB,
      `SELECT m.*, i.name AS ingredientName, i.unit FROM inventory_movements m JOIN ingredients i ON i.id = m.ingredient_id
       ${ingredientId ? "WHERE m.ingredient_id = ?" : ""} ORDER BY m.created_at DESC LIMIT 300`, ...(ingredientId ? [ingredientId] : []));
    return c.json({ movements: rows });
  })
  .get("/recipes/:productId", async (c) => {
    const rows = await all(c.env.DB,
      `SELECT r.id, r.product_id AS productId, r.option_value_id AS optionValueId, r.ingredient_id AS ingredientId, r.quantity, i.name, i.unit, i.unit_cost_micros AS unitCostMicros
       FROM recipes r JOIN ingredients i ON i.id = r.ingredient_id
       WHERE r.product_id = ? OR r.option_value_id IN (SELECT v.id FROM product_option_values v JOIN product_options o ON o.id = v.option_id WHERE o.product_id = ?)`,
      c.req.param("productId"), c.req.param("productId"));
    const costMicros = rows.filter((r: any) => r.productId).reduce((s: number, r: any) => s + r.quantity * r.unitCostMicros, 0);
    return c.json({ lines: rows, baseCostCents: Math.round(costMicros / 10000) });
  })
  /** Remplace la recette d'un produit ou d'une option. Le coût de revient du produit est recalculé. */
  .put("/recipes", async (c) => {
    const body = z.object({ productId: z.string().optional(), optionValueId: z.string().optional(), lines: z.array(z.object({ ingredientId: z.string(), quantity: z.number().positive() })).max(50), updateCost: z.boolean().default(true) })
      .refine((x) => !!x.productId !== !!x.optionValueId, "Indiquez un produit ou une option.").parse(await c.req.json());
    const col = body.productId ? "product_id" : "option_value_id";
    const target = body.productId ?? body.optionValueId!;
    try {
      await c.env.DB.batch([
        c.env.DB.prepare(`DELETE FROM recipes WHERE ${col} = ?`).bind(target),
        ...body.lines.map((l) => c.env.DB.prepare(`INSERT INTO recipes (id, ${col}, ingredient_id, quantity) VALUES (?, ?, ?, ?)`).bind(newId("rcp"), target, l.ingredientId, l.quantity)),
      ]);
    } catch { throw badRequest("invalid_ingredient", "Ingrédient inconnu."); }
    if (body.updateCost) {
      const cost = await first<{ m: number | null }>(c.env.DB, `SELECT SUM(r.quantity * i.unit_cost_micros) AS m FROM recipes r JOIN ingredients i ON i.id = r.ingredient_id WHERE r.${col} = ?`, target);
      const cents = Math.round((cost?.m ?? 0) / 10000);
      if (body.productId) await run(c.env.DB, "UPDATE products SET cost_cents = ?, updated_at = ? WHERE id = ?", cents, Date.now(), target);
      else await run(c.env.DB, "UPDATE product_option_values SET cost_delta_cents = ? WHERE id = ?", cents, target);
    }
    await audit(c.env.DB, { actorId: c.get("user")!.id, action: "recipe.update", entity: col, entityId: target, details: body.lines });
    return c.json({ ok: true });
  })
  .post("/suppliers", async (c) => {
    const body = z.object({ name: z.string().trim().min(1).max(80), contact: z.string().max(80).optional(), phone: z.string().max(30).optional(), email: z.string().max(120).optional(), notes: z.string().max(500).optional() }).parse(await c.req.json());
    await run(c.env.DB, "INSERT INTO suppliers (id, name, contact, phone, email, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", newId("sup"), body.name, body.contact ?? null, body.phone ?? null, body.email ?? null, body.notes ?? null, Date.now());
    return c.json({ ok: true }, 201);
  });

/* ================================================================== Finances et rapports */
interface PeriodQuery { from: number; to: number }
function period(c: { req: { query: (k: string) => string | undefined } }): PeriodQuery {
  const today = toLocal(Date.now()).date;
  const fromDate = v.localDate.parse(c.req.query("from") ?? `${today.slice(0, 7)}-01`);
  const toDate = v.localDate.parse(c.req.query("to") ?? today);
  return { from: localToUtc(fromDate, "00:00")!, to: localToUtc(addDays(toDate, 1), "00:00")! };
}

/** Commandes comptabilisées : payées, ou réglées sur place et terminées. Les annulées sont exclues. */
const COUNTED = "o.status NOT IN ('cancelled','rejected') AND (o.payment_status IN ('paid','partially_refunded','refunded') OR o.status = 'completed')";

export async function financeSummary(db: D1Database, p: PeriodQuery) {
  const sales = await first<{ orders: number; subtotal: number; discounts: number; deliveryFees: number; tps: number; tvq: number; tips: number; gross: number }>(db,
    `SELECT COUNT(*) AS orders, COALESCE(SUM(o.subtotal_cents),0) AS subtotal, COALESCE(SUM(o.discount_cents),0) AS discounts, COALESCE(SUM(o.delivery_fee_cents),0) AS deliveryFees,
            COALESCE(SUM(o.tps_cents),0) AS tps, COALESCE(SUM(o.tvq_cents),0) AS tvq, COALESCE(SUM(o.tip_cents),0) AS tips, COALESCE(SUM(o.total_cents),0) AS gross
     FROM orders o WHERE ${COUNTED} AND o.created_at >= ? AND o.created_at < ?`, p.from, p.to);
  const refunds = await first<{ s: number }>(db, "SELECT COALESCE(SUM(amount_cents),0) AS s FROM refunds WHERE status = 'succeeded' AND created_at >= ? AND created_at < ?", p.from, p.to);
  const fees = await first<{ s: number; unknown: number }>(db,
    "SELECT COALESCE(SUM(fee_cents),0) AS s, SUM(CASE WHEN fee_cents IS NULL AND provider = 'stripe' THEN 1 ELSE 0 END) AS unknown FROM payments WHERE status IN ('succeeded','refunded','partially_refunded') AND created_at >= ? AND created_at < ?", p.from, p.to);
  const cogs = await first<{ s: number; missing: number }>(db,
    `SELECT COALESCE(SUM(oi.unit_cost_cents * oi.quantity),0) AS s, SUM(CASE WHEN oi.unit_cost_cents IS NULL THEN 1 ELSE 0 END) AS missing
     FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE ${COUNTED} AND o.created_at >= ? AND o.created_at < ?`, p.from, p.to);
  const fromDate = toLocal(p.from).date, toDate = toLocal(p.to - 1).date;
  const expenses = await all<{ category: string; s: number }>(db,
    "SELECT category, SUM(amount_cents) AS s FROM expenses WHERE deleted_at IS NULL AND incurred_on >= ? AND incurred_on <= ? GROUP BY category", fromDate, toDate);
  const expenseTotal = expenses.reduce((s, e) => s + e.s, 0);
  const s = sales!;
  // Ventes nettes = produits − réductions + frais de livraison − remboursements (hors taxes et pourboires, qui ne sont pas un revenu du restaurant).
  const netSales = s.subtotal - s.discounts + s.deliveryFees - (refunds?.s ?? 0);
  const ingredientsExpense = expenses.filter((e) => e.category === "ingredients").reduce((a, e) => a + e.s, 0);
  return {
    period: { from: fromDate, to: toDate },
    orders: s.orders, grossCollected: s.gross, subtotal: s.subtotal, discounts: s.discounts, deliveryFees: s.deliveryFees,
    tps: s.tps, tvq: s.tvq, tips: s.tips, refunds: refunds?.s ?? 0, netSales,
    stripeFees: fees?.s ?? 0, stripeFeesUnknown: fees?.unknown ?? 0,
    recipeCost: cogs?.s ?? 0, itemsWithoutCost: cogs?.missing ?? 0,
    expenses, expenseTotal,
    grossMargin: netSales - (cogs?.s ?? 0),
    // Bénéfice estimé : ventes nettes − frais Stripe − dépenses. Le coût des recettes n'est pas soustrait une seconde fois
    // si les achats d'ingrédients sont saisis comme dépenses (sinon double comptage).
    estimatedProfit: netSales - (fees?.s ?? 0) - expenseTotal - (ingredientsExpense > 0 ? 0 : cogs?.s ?? 0),
    notes: [
      "Le chiffre d'affaires n'est pas le bénéfice.",
      "TPS et TVQ perçues sont dues aux gouvernements et ne font pas partie des ventes nettes.",
      ingredientsExpense > 0 ? "Les achats d'ingrédients saisis en dépenses remplacent le coût théorique des recettes dans le bénéfice estimé." : "Aucun achat d'ingrédients saisi : le coût théorique des recettes est utilisé.",
    ],
  };
}

export const adminFinanceRoutes = new Hono<AppEnv>()
  .get("/dashboard", requirePermission("dashboard.read"), async (c) => {
    const db = c.env.DB;
    const now = Date.now();
    const today = toLocal(now).date;
    const dayStart = localToUtc(today, "00:00")!;
    const weekday = new Date(`${today}T12:00:00Z`).getUTCDay();
    const weekStart = localToUtc(addDays(today, -((weekday + 6) % 7)), "00:00")!;
    const monthStart = localToUtc(`${today.slice(0, 7)}-01`, "00:00")!;
    const sum = async (from: number) => first<{ total: number; n: number }>(db, `SELECT COALESCE(SUM(o.total_cents - o.tps_cents - o.tvq_cents - o.tip_cents),0) AS total, COUNT(*) AS n FROM orders o WHERE ${COUNTED} AND o.created_at >= ?`, from);
    const [d, w, m] = await Promise.all([sum(dayStart), sum(weekStart), sum(monthStart)]);
    const counts = await first<Record<string, number>>(db,
      `SELECT SUM(CASE WHEN status IN ('received','payment_confirmed','accepted','preparing','ready','driver_assigned','picked_up','en_route') THEN 1 ELSE 0 END) AS inProgress,
              SUM(CASE WHEN status IN ('completed','delivered') AND created_at >= ? THEN 1 ELSE 0 END) AS completedToday,
              SUM(CASE WHEN status IN ('cancelled','rejected') AND created_at >= ? THEN 1 ELSE 0 END) AS cancelledToday
       FROM orders o WHERE ${"(o.payment_method != 'card' OR o.payment_status = 'paid' OR o.status IN ('cancelled','rejected'))"}`, dayStart, dayStart);
    const scheduled = await first<{ n: number }>(db, "SELECT COUNT(*) AS n FROM scheduled_orders s JOIN orders o ON o.id = s.order_id WHERE s.released_at IS NULL AND o.status NOT IN ('cancelled','rejected')");
    const reservations = await first<{ n: number }>(db, "SELECT COUNT(*) AS n FROM reservations WHERE local_date = ? AND status IN ('pending','confirmed','seated','late','waitlist')", today);
    const deliveries = await first<{ n: number }>(db, "SELECT COUNT(*) AS n FROM delivery_assignments WHERE status NOT IN ('delivered','cancelled')");
    const customers = await first<{ n: number }>(db, "SELECT COUNT(*) AS n FROM users WHERE kind = 'customer' AND status = 'active'");
    const top = await all(db,
      `SELECT oi.product_id AS productId, oi.name, SUM(oi.quantity) AS qty, SUM(oi.line_total_cents) AS revenue FROM order_items oi JOIN orders o ON o.id = oi.order_id
       WHERE ${COUNTED} AND o.created_at >= ? GROUP BY oi.product_id ORDER BY qty DESC LIMIT 10`, monthStart);
    const lowStock = await all(db, `SELECT i.id, i.name, i.unit, inv.quantity, i.min_threshold AS minThreshold FROM ingredients i JOIN inventory inv ON inv.ingredient_id = i.id
       WHERE i.track_stock = 1 AND i.active = 1 AND inv.quantity <= i.min_threshold ORDER BY inv.quantity LIMIT 20`);
    const paymentAlerts = await all(db, "SELECT o.id, o.number, o.payment_status AS paymentStatus, o.created_at AS createdAt FROM orders o WHERE o.payment_status = 'failed' AND o.created_at > ? ORDER BY o.created_at DESC LIMIT 20", now - 86400e3);
    const daily = await all(db,
      `SELECT date(o.created_at/1000 - 5*3600, 'unixepoch') AS day, COUNT(*) AS orders, SUM(o.total_cents - o.tps_cents - o.tvq_cents - o.tip_cents) AS sales
       FROM orders o WHERE ${COUNTED} AND o.created_at >= ? GROUP BY day ORDER BY day`, now - 30 * 86400e3);
    const finance = c.get("user")!.permissions.has("finance.read") ? await financeSummary(db, { from: monthStart, to: now + 1 }) : null;
    return c.json({
      sales: { today: d!.total, week: w!.total, month: m!.total, ordersToday: d!.n, ordersMonth: m!.n, averageBasketMonth: m!.n ? Math.round(m!.total / m!.n) : 0 },
      counts: { ...counts, scheduled: scheduled?.n ?? 0, reservationsToday: reservations?.n ?? 0, activeDeliveries: deliveries?.n ?? 0, customers: customers?.n ?? 0 },
      topProducts: top, lowStock, paymentAlerts, daily,
      finance: finance ? { expenseTotal: finance.expenseTotal, estimatedProfit: finance.estimatedProfit, netSales: finance.netSales } : null,
      dailyNote: "Jours calculés en heure normale de l'Est (UTC−5) ; les totaux de période utilisent l'heure exacte de Montréal.",
    });
  })
  .get("/summary", requirePermission("finance.read"), async (c) => c.json(await financeSummary(c.env.DB, period(c))))
  .get("/products", requirePermission("finance.read", "reports.read"), async (c) => {
    const p = period(c);
    const rows = await all(c.env.DB,
      `SELECT oi.product_id AS productId, oi.name, SUM(oi.quantity) AS qty, SUM(oi.line_total_cents) AS revenue,
              SUM(oi.unit_cost_cents * oi.quantity) AS cost, SUM(CASE WHEN oi.unit_cost_cents IS NULL THEN 1 ELSE 0 END) AS missingCost
       FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE ${COUNTED} AND o.created_at >= ? AND o.created_at < ? GROUP BY oi.product_id ORDER BY revenue DESC`, p.from, p.to);
    return c.json({ products: rows.map((r: any) => ({ ...r, margin: r.missingCost ? null : r.revenue - r.cost, marginPct: r.missingCost || !r.revenue ? null : Math.round(((r.revenue - r.cost) / r.revenue) * 1000) / 10 })) });
  })
  .get("/report.csv", requirePermission("finance.read"), async (c) => {
    const s = await financeSummary(c.env.DB, period(c));
    const rows: Record<string, unknown>[] = [
      ["Période", `${s.period.from} au ${s.period.to}`], ["Commandes", s.orders], ["Sous-total produits", s.subtotal / 100], ["Réductions", -s.discounts / 100],
      ["Frais de livraison", s.deliveryFees / 100], ["Remboursements", -s.refunds / 100], ["Ventes nettes", s.netSales / 100], ["TPS perçue", s.tps / 100], ["TVQ perçue", s.tvq / 100],
      ["Pourboires", s.tips / 100], ["Total encaissé", s.grossCollected / 100], ["Frais Stripe", -s.stripeFees / 100], ["Coût théorique des recettes", -s.recipeCost / 100],
      ...s.expenses.map((e) => [`Dépenses : ${e.category}`, -e.s / 100]), ["Bénéfice estimé", s.estimatedProfit / 100],
    ].map(([k, val]) => ({ poste: k, montant_cad: val }));
    return csvResponse(rows, `rapport-${s.period.from}-${s.period.to}.csv`);
  })
  .get("/expenses", requirePermission("finance.read"), async (c) => {
    const p = period(c);
    return c.json({ expenses: await all(c.env.DB, "SELECT e.*, s.name AS supplierName FROM expenses e LEFT JOIN suppliers s ON s.id = e.supplier_id WHERE e.deleted_at IS NULL AND e.incurred_on >= ? AND e.incurred_on <= ? ORDER BY e.incurred_on DESC", toLocal(p.from).date, toLocal(p.to - 1).date) });
  })
  .post("/expenses", requirePermission("finance.manage"), async (c) => {
    const body = z.object({ category: z.enum(["rent", "salaries", "electricity", "supplies", "ingredients", "packaging", "delivery", "advertising", "maintenance", "other"]), amountCents: z.number().int().min(0), tpsCents: z.number().int().min(0).default(0), tvqCents: z.number().int().min(0).default(0), supplierId: z.string().nullable().default(null), description: z.string().trim().max(300).optional(), incurredOn: v.localDate }).parse(await c.req.json());
    const id = newId("exp");
    await run(c.env.DB, "INSERT INTO expenses (id, category, amount_cents, tps_cents, tvq_cents, supplier_id, description, incurred_on, actor_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      id, body.category, body.amountCents, body.tpsCents, body.tvqCents, body.supplierId, body.description ?? null, body.incurredOn, c.get("user")!.id, Date.now());
    await audit(c.env.DB, { actorId: c.get("user")!.id, action: "expense.create", entity: "expense", entityId: id, details: body });
    return c.json({ id }, 201);
  })
  .delete("/expenses/:id", requirePermission("finance.manage"), async (c) => {
    await run(c.env.DB, "UPDATE expenses SET deleted_at = ? WHERE id = ?", Date.now(), c.req.param("id"));
    await audit(c.env.DB, { actorId: c.get("user")!.id, action: "expense.delete", entity: "expense", entityId: c.req.param("id") });
    return c.json({ ok: true });
  });

/* ================================================================== Marketing, coupons, fidélité */
const couponSchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{3,30}$/, "Code : 3 à 30 caractères (lettres, chiffres, tirets)."), description: z.string().trim().max(200).optional(),
  kind: z.enum(["percent", "fixed", "free_delivery"]), value: z.number().int().min(0), startsAt: z.number().int().nullable().default(null), endsAt: z.number().int().nullable().default(null),
  maxRedemptions: z.number().int().positive().nullable().default(null), perCustomerLimit: z.number().int().positive().nullable().default(null), minSubtotalCents: z.number().int().min(0).default(0),
  productIds: z.array(z.string()).max(200).default([]), active: z.boolean().default(true),
}).refine((x) => x.kind !== "percent" || (x.value > 0 && x.value <= 10000), "Pourcentage entre 0,01 % et 100 % (en points de base).")
  .refine((x) => !x.startsAt || !x.endsAt || x.endsAt > x.startsAt, "La date de fin doit suivre la date de début.");

export const adminMarketingRoutes = new Hono<AppEnv>()
  .get("/coupons", requirePermission("coupons.manage"), async (c) => {
    const coupons = await all(c.env.DB,
      `SELECT c.*, (SELECT COUNT(*) FROM coupon_redemptions r WHERE r.coupon_id = c.id AND r.voided_at IS NULL) AS redemptions,
              (SELECT COALESCE(SUM(r.amount_cents),0) FROM coupon_redemptions r WHERE r.coupon_id = c.id AND r.voided_at IS NULL) AS discountGiven,
              (SELECT COALESCE(SUM(o.total_cents),0) FROM coupon_redemptions r JOIN orders o ON o.id = r.order_id WHERE r.coupon_id = c.id AND r.voided_at IS NULL) AS revenue
       FROM coupons c WHERE c.user_id IS NULL ORDER BY c.created_at DESC`);
    return c.json({ coupons });
  })
  .post("/coupons", requirePermission("coupons.manage"), async (c) => {
    const body = couponSchema.parse(await c.req.json());
    const id = newId("cpn");
    const now = Date.now();
    try {
      await c.env.DB.batch([
        c.env.DB.prepare(`INSERT INTO coupons (id, code, description, kind, value, starts_at, ends_at, max_redemptions, per_customer_limit, min_subtotal_cents, active, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, body.code, body.description ?? null, body.kind, body.value, body.startsAt, body.endsAt, body.maxRedemptions, body.perCustomerLimit, body.minSubtotalCents, body.active ? 1 : 0, now, now),
        ...body.productIds.map((p) => c.env.DB.prepare("INSERT INTO coupon_products (coupon_id, product_id) VALUES (?, ?)").bind(id, p)),
      ]);
    } catch (e) {
      if (String((e as Error).message).includes("UNIQUE")) throw conflict("code_taken", "Ce code existe déjà.");
      throw badRequest("invalid_product", "Produit admissible inconnu.");
    }
    await audit(c.env.DB, { actorId: c.get("user")!.id, action: "coupon.create", entity: "coupon", entityId: id, details: body });
    return c.json({ id }, 201);
  })
  .patch("/coupons/:id", requirePermission("coupons.manage"), async (c) => {
    const body = z.object({ active: z.boolean().optional(), endsAt: z.number().int().nullable().optional(), maxRedemptions: z.number().int().positive().nullable().optional() }).parse(await c.req.json());
    await run(c.env.DB, "UPDATE coupons SET active = COALESCE(?, active), ends_at = CASE WHEN ? THEN ? ELSE ends_at END, max_redemptions = CASE WHEN ? THEN ? ELSE max_redemptions END, updated_at = ? WHERE id = ?",
      body.active === undefined ? null : body.active ? 1 : 0, body.endsAt !== undefined ? 1 : 0, body.endsAt ?? null, body.maxRedemptions !== undefined ? 1 : 0, body.maxRedemptions ?? null, Date.now(), c.req.param("id"));
    return c.json({ ok: true });
  })
  .get("/rewards", requirePermission("loyalty.manage"), async (c) => c.json({ rewards: await all(c.env.DB, "SELECT * FROM loyalty_rewards ORDER BY points_cost") }))
  .post("/rewards", requirePermission("loyalty.manage"), async (c) => {
    const body = z.object({ name_fr: z.string().min(1).max(80), name_en: z.string().max(80).default(""), name_ar: z.string().max(80).default(""), pointsCost: z.number().int().positive(), kind: z.enum(["fixed", "percent", "free_delivery"]), value: z.number().int().min(0), validDays: z.number().int().min(1).max(365).default(30) }).parse(await c.req.json());
    await run(c.env.DB, "INSERT INTO loyalty_rewards (id, name_fr, name_en, name_ar, points_cost, reward_kind, value, valid_days, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      newId("rwd"), body.name_fr, body.name_en, body.name_ar, body.pointsCost, body.kind, body.value, body.validDays, Date.now());
    return c.json({ ok: true }, 201);
  })
  .patch("/rewards/:id", requirePermission("loyalty.manage"), async (c) => {
    const body = z.object({ active: z.boolean() }).parse(await c.req.json());
    await run(c.env.DB, "UPDATE loyalty_rewards SET active = ? WHERE id = ?", body.active ? 1 : 0, c.req.param("id"));
    return c.json({ ok: true });
  })
  .post("/loyalty/adjust", requirePermission("loyalty.manage"), async (c) => {
    const body = z.object({ userId: z.string(), points: z.number().int().min(-100000).max(100000).refine((n) => n !== 0), note: z.string().trim().min(3).max(200) }).parse(await c.req.json());
    await grantPoints(c.env, body.userId, "adjust", body.points, null, body.note, c.get("user")!.id);
    await audit(c.env.DB, { actorId: c.get("user")!.id, action: "loyalty.adjust", entity: "user", entityId: body.userId, details: body });
    return c.json({ ok: true });
  })
  .get("/campaigns", requirePermission("marketing.manage"), async (c) => c.json({ campaigns: await all(c.env.DB, "SELECT * FROM campaigns ORDER BY created_at DESC") }))
  .post("/campaigns", requirePermission("marketing.manage"), async (c) => {
    const body = z.object({ name: z.string().trim().min(1).max(80), channel: z.enum(["email", "sms"]), subject: z.string().trim().max(120).optional(), body: z.string().trim().min(10).max(5000), couponId: z.string().nullable().default(null) }).parse(await c.req.json());
    const id = newId("cmp");
    const now = Date.now();
    await run(c.env.DB, "INSERT INTO campaigns (id, name, channel, subject, body, coupon_id, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      id, body.name, body.channel, body.subject ?? body.name, body.body, body.couponId, c.get("user")!.id, now, now);
    return c.json({ id }, 201);
  })
  /** Envoi uniquement aux clients ayant donné leur consentement (LCAP), avec lien de désabonnement. */
  .post("/campaigns/:id/send", requirePermission("marketing.manage"), async (c) => {
    const camp = await first<{ id: string; channel: "email" | "sms"; subject: string; body: string; status: string }>(c.env.DB, "SELECT * FROM campaigns WHERE id = ?", c.req.param("id"));
    if (!camp) throw notFound();
    const claimed = await run(c.env.DB, "UPDATE campaigns SET status = 'sending', updated_at = ? WHERE id = ? AND status = 'draft'", Date.now(), camp.id);
    if (!claimed.meta.changes) throw conflict("already_sent", "Cette campagne a déjà été envoyée.");
    const col = camp.channel === "email" ? "marketing_email_consent" : "marketing_sms_consent";
    const recipients = await all<{ id: string; email: string; phone: string | null; locale: string }>(c.env.DB,
      `SELECT u.id, u.email, u.phone, u.locale FROM users u JOIN customers cu ON cu.user_id = u.id WHERE u.status = 'active' AND cu.${col} = 1`);
    let sent = 0;
    for (const r of recipients) {
      const to = camp.channel === "email" ? r.email : r.phone;
      if (!to) continue;
      const id = await enqueueNotification(c.env, { userId: r.id, audience: "customer", channel: camp.channel, recipient: to, template: "campaign", marketing: true,
        payload: { subject: camp.subject, body: camp.body, locale: r.locale }, dedupeKey: `campaign:${camp.id}:${r.id}` });
      if (id) sent++;
    }
    await run(c.env.DB, "UPDATE campaigns SET status = 'sent', sent_count = ?, updated_at = ? WHERE id = ?", sent, Date.now(), camp.id);
    await audit(c.env.DB, { actorId: c.get("user")!.id, action: "campaign.send", entity: "campaign", entityId: camp.id, details: { recipients: sent } });
    return c.json({ queued: sent });
  });

/* ================================================================== Clients, journaux, messages */
export const adminCustomerRoutes = new Hono<AppEnv>()
  .use(requirePermission("customers.read"))
  .get("/", async (c) => {
    const q = c.req.query("q") ?? "";
    const customers = await all(c.env.DB,
      `SELECT u.id, u.email, u.first_name AS firstName, u.last_name AS lastName, u.phone, u.created_at AS createdAt, u.deletion_requested_at AS deletionRequestedAt,
              cu.marketing_email_consent AS emailConsent, cu.marketing_sms_consent AS smsConsent, la.points_balance AS points,
              (SELECT COUNT(*) FROM orders o WHERE o.user_id = u.id AND o.status NOT IN ('cancelled','rejected')) AS orders,
              (SELECT COALESCE(SUM(o.total_cents),0) FROM orders o WHERE o.user_id = u.id AND o.status NOT IN ('cancelled','rejected')) AS spent
       FROM users u JOIN customers cu ON cu.user_id = u.id LEFT JOIN loyalty_accounts la ON la.user_id = u.id
       WHERE u.status != 'deleted' AND (? = '' OR u.email LIKE ? OR u.first_name LIKE ? OR u.last_name LIKE ? OR u.phone LIKE ?)
       ORDER BY u.created_at DESC LIMIT 200`, q, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
    return c.json({ customers });
  })
  .get("/:id", async (c) => {
    const customer = await first(c.env.DB, "SELECT u.id, u.email, u.first_name AS firstName, u.last_name AS lastName, u.phone, u.locale, u.created_at AS createdAt, cu.* FROM users u JOIN customers cu ON cu.user_id = u.id WHERE u.id = ?", c.req.param("id"));
    if (!customer) throw notFound();
    const orders = await all(c.env.DB, "SELECT id, number, status, total_cents AS totalCents, created_at AS createdAt FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 50", c.req.param("id"));
    return c.json({ customer, orders });
  })
  /** Traitement d'une demande de suppression : anonymisation (les commandes restent pour la comptabilité). */
  .post("/:id/anonymize", requirePermission("customers.manage"), async (c) => {
    const id = c.req.param("id");
    const anon = `supprime-${id}@anonyme.invalid`;
    const now = Date.now();
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE users SET email = ?, password_hash = NULL, first_name = 'Client', last_name = 'supprimé', phone = NULL, status = 'deleted', updated_at = ? WHERE id = ? AND kind = 'customer'").bind(anon, now, id),
      c.env.DB.prepare("UPDATE customers SET birthday = NULL, marketing_email_consent = 0, marketing_sms_consent = 0, notes = NULL, preferences = '{}' WHERE user_id = ?").bind(id),
      c.env.DB.prepare("UPDATE customer_addresses SET street_number = '', street = '', apartment = NULL, instructions = NULL, lat = NULL, lng = NULL, deleted_at = ? WHERE user_id = ?").bind(now, id),
      c.env.DB.prepare("UPDATE orders SET customer_name = 'Client supprimé', customer_email = ?, customer_phone = '', address_line = NULL, apartment = NULL, delivery_instructions = NULL, delivery_lat = NULL, delivery_lng = NULL WHERE user_id = ?").bind(anon, id),
      c.env.DB.prepare("UPDATE sessions SET revoked_at = ? WHERE user_id = ?").bind(now, id),
    ]);
    await audit(c.env.DB, { actorId: c.get("user")!.id, action: "customer.anonymize", entity: "user", entityId: id });
    return c.json({ ok: true });
  });

export const adminLogRoutes = new Hono<AppEnv>()
  .get("/audit", requirePermission("audit.read"), async (c) => {
    const rows = await all(c.env.DB,
      `SELECT a.*, u.email AS actorEmail FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id ORDER BY a.created_at DESC LIMIT ? OFFSET ?`,
      Math.min(Number(c.req.query("limit") ?? 200), 500), Number(c.req.query("offset") ?? 0));
    return c.json({ logs: rows });
  })
  .get("/notifications", requirePermission("notifications.manage"), async (c) => {
    const rows = await all(c.env.DB, "SELECT id, audience, channel, recipient, template, status, attempts, last_error AS lastError, created_at AS createdAt, sent_at AS sentAt FROM notifications ORDER BY created_at DESC LIMIT 300");
    return c.json({ notifications: rows });
  })
  .post("/notifications/:id/retry", requirePermission("notifications.manage"), async (c) => {
    const res = await run(c.env.DB, "UPDATE notifications SET status = 'queued', next_attempt_at = ? WHERE id = ? AND status IN ('failed','skipped')", Date.now(), c.req.param("id"));
    if (!res.meta.changes) throw conflict("not_retryable", "Cette notification ne peut pas être relancée.");
    await c.env.JOBS.send({ type: "notification.send", notificationId: c.req.param("id") });
    return c.json({ ok: true });
  })
  /** Notifications internes pour l'équipe (nouvelle commande, réservation, problème de livraison…). */
  .get("/inbox", async (c) => {
    if (c.get("user")?.kind !== "staff") throw notFound();
    const since = Number(c.req.query("since") ?? 0);
    const rows = await all(c.env.DB, "SELECT id, template, payload, created_at AS createdAt, read_at AS readAt FROM notifications WHERE audience = 'staff' AND channel = 'internal' AND created_at > ? ORDER BY created_at DESC LIMIT 50", since);
    return c.json({ items: rows.map((r: any) => ({ ...r, payload: JSON.parse(r.payload) })), serverTime: Date.now() });
  })
  .get("/messages", requirePermission("customers.read"), async (c) => c.json({ messages: await all(c.env.DB, "SELECT * FROM contact_messages ORDER BY created_at DESC LIMIT 200") }))
  .patch("/messages/:id", requirePermission("customers.read"), async (c) => {
    const body = z.object({ status: z.enum(["new", "answered", "archived"]) }).parse(await c.req.json());
    await run(c.env.DB, "UPDATE contact_messages SET status = ? WHERE id = ?", body.status, c.req.param("id"));
    return c.json({ ok: true });
  });
