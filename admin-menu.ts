import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { requirePermission } from "../auth/middleware";
import { audit } from "../lib/audit";
import { newId } from "../lib/crypto";
import { all, first, run } from "../lib/db";
import { badRequest, conflict, notFound } from "../lib/errors";

const slug = z.string().trim().toLowerCase().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Identifiant d'URL : lettres minuscules, chiffres et tirets.").max(80);
const money = z.number().int().min(0).max(1_000_000);
const i18nNames = { name_fr: z.string().trim().min(1).max(120), name_en: z.string().trim().max(120).default(""), name_ar: z.string().trim().max(120).default("") };
const i18nDesc = { description_fr: z.string().trim().max(1500).default(""), description_en: z.string().trim().max(1500).default(""), description_ar: z.string().trim().max(1500).default("") };
const nutrient = z.number().min(0).max(100000).nullable();
const nutritionSchema = z.object({
  calories: nutrient, protein_g: nutrient, carbs_g: nutrient, fat_g: nutrient, fiber_g: nutrient.optional(), sodium_mg: nutrient.optional(),
  is_estimate: z.boolean().default(true), source: z.string().trim().max(200).optional(), validated: z.boolean().default(false),
});

const categorySchema = z.object({ slug, ...i18nNames, ...i18nDesc, sort_order: z.number().int().default(0), active: z.boolean().default(true) });
const productSchema = z.object({
  category_id: z.string(), slug, ...i18nNames, ...i18nDesc, price_cents: money, cost_cents: money.nullable().default(null),
  available: z.boolean().default(true), available_from: z.number().int().nullable().default(null), available_until: z.number().int().nullable().default(null),
  prep_minutes: z.number().int().min(0).max(240).default(10), max_quantity: z.number().int().min(1).max(500).default(20),
  is_halal: z.boolean().default(true), taxable: z.boolean().default(true), is_signature: z.boolean().default(false), is_new: z.boolean().default(false),
  is_family: z.boolean().default(false), sort_order: z.number().int().default(0),
});
const optionSchema = z.object({
  kind: z.enum(["size", "portion", "bread", "sauce", "spice", "cheese", "topping", "extra", "side", "drink", "other"]), ...i18nNames,
  min_select: z.number().int().min(0).max(20).default(0), max_select: z.number().int().min(1).max(30).default(1), sort_order: z.number().int().default(0),
}).refine((o) => o.max_select >= o.min_select, "Le maximum doit être supérieur ou égal au minimum.");
const valueSchema = z.object({
  ...i18nNames, price_delta_cents: z.number().int().min(-100000).max(100000).default(0), cost_delta_cents: z.number().int().nullable().default(null),
  is_default: z.boolean().default(false), available: z.boolean().default(true), sort_order: z.number().int().default(0),
});
const allergensSchema = z.array(z.object({ id: z.string(), level: z.enum(["contains", "may_contain"]) })).max(20);

const b = (x: boolean | undefined) => (x === undefined ? null : x ? 1 : 0);

async function saveNutrition(db: D1Database, target: { productId?: string; optionValueId?: string }, n: z.infer<typeof nutritionSchema>) {
  const now = Date.now();
  const col = target.productId ? "product_id" : "option_value_id";
  const id = target.productId ?? target.optionValueId!;
  await run(db,
    `INSERT INTO nutrition_facts (id, ${col}, calories, protein_g, carbs_g, fat_g, fiber_g, sodium_mg, is_estimate, source, validated_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(${col}) DO UPDATE SET calories = excluded.calories, protein_g = excluded.protein_g, carbs_g = excluded.carbs_g, fat_g = excluded.fat_g,
       fiber_g = excluded.fiber_g, sodium_mg = excluded.sodium_mg, is_estimate = excluded.is_estimate, source = excluded.source,
       validated_at = excluded.validated_at, updated_at = excluded.updated_at`,
    newId("nut"), id, n.calories, n.protein_g, n.carbs_g, n.fat_g, n.fiber_g ?? null, n.sodium_mg ?? null, n.is_estimate ? 1 : 0, n.source ?? null, n.validated ? now : null, now);
}

async function setAllergens(db: D1Database, table: "product_allergens" | "option_value_allergens", col: "product_id" | "option_value_id", id: string, list: z.infer<typeof allergensSchema>) {
  const stmts = [db.prepare(`DELETE FROM ${table} WHERE ${col} = ?`).bind(id)];
  for (const a of list) stmts.push(db.prepare(`INSERT INTO ${table} (${col}, allergen_id, level) VALUES (?, ?, ?)`).bind(id, a.id, a.level));
  await db.batch(stmts);
}

function uniqueError(e: unknown, what: string): never {
  if (String((e as Error).message).includes("UNIQUE")) throw conflict("duplicate", `${what} existe déjà (identifiant d'URL déjà utilisé).`);
  if (String((e as Error).message).includes("FOREIGN KEY")) throw badRequest("invalid_reference", "Référence invalide (catégorie ou allergène inconnu).");
  throw e;
}

export const adminMenuRoutes = new Hono<AppEnv>()
  .use(requirePermission("menu.manage", "nutrition.manage"))
  /** Tout le catalogue, y compris les éléments masqués (vue administration). */
  .get("/", async (c) => {
    const db = c.env.DB;
    const [categories, products, options, values, facts, productAllergens, valueAllergens, allergens] = await Promise.all([
      all(db, "SELECT * FROM categories WHERE deleted_at IS NULL ORDER BY sort_order, name_fr"),
      all(db, "SELECT * FROM products WHERE deleted_at IS NULL ORDER BY category_id, sort_order, name_fr"),
      all(db, "SELECT * FROM product_options WHERE deleted_at IS NULL ORDER BY product_id, sort_order"),
      all(db, "SELECT * FROM product_option_values WHERE deleted_at IS NULL ORDER BY option_id, sort_order"),
      all(db, "SELECT * FROM nutrition_facts"),
      all(db, "SELECT * FROM product_allergens"),
      all(db, "SELECT * FROM option_value_allergens"),
      all(db, "SELECT * FROM allergens ORDER BY name_fr"),
    ]);
    return c.json({ categories, products, options, values, nutrition: facts, productAllergens, valueAllergens, allergens });
  })

  // ---------------- Catégories
  .post("/categories", requirePermission("menu.manage"), async (c) => {
    const body = categorySchema.parse(await c.req.json());
    const id = newId("cat");
    const now = Date.now();
    try {
      await run(c.env.DB, `INSERT INTO categories (id, slug, name_fr, name_en, name_ar, description_fr, description_en, description_ar, sort_order, active, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, body.slug, body.name_fr, body.name_en, body.name_ar, body.description_fr, body.description_en, body.description_ar, body.sort_order, body.active ? 1 : 0, now, now);
    } catch (e) { uniqueError(e, "Cette catégorie"); }
    await audit(c.env.DB, { actorId: c.get("user")!.id, action: "category.create", entity: "category", entityId: id });
    return c.json({ id }, 201);
  })
  .patch("/categories/:id", requirePermission("menu.manage"), async (c) => {
    const body = categorySchema.partial().parse(await c.req.json());
    try {
      const res = await run(c.env.DB, `UPDATE categories SET slug = COALESCE(?, slug), name_fr = COALESCE(?, name_fr), name_en = COALESCE(?, name_en), name_ar = COALESCE(?, name_ar),
        description_fr = COALESCE(?, description_fr), description_en = COALESCE(?, description_en), description_ar = COALESCE(?, description_ar),
        sort_order = COALESCE(?, sort_order), active = COALESCE(?, active), updated_at = ? WHERE id = ? AND deleted_at IS NULL`,
        body.slug ?? null, body.name_fr ?? null, body.name_en ?? null, body.name_ar ?? null, body.description_fr ?? null, body.description_en ?? null, body.description_ar ?? null,
        body.sort_order ?? null, b(body.active), Date.now(), c.req.param("id"));
      if (!res.meta.changes) throw notFound();
    } catch (e) { uniqueError(e, "Cette catégorie"); }
    return c.json({ ok: true });
  })
  .delete("/categories/:id", requirePermission("menu.manage"), async (c) => {
    const used = await first<{ n: number }>(c.env.DB, "SELECT COUNT(*) AS n FROM products WHERE category_id = ? AND deleted_at IS NULL", c.req.param("id"));
    if ((used?.n ?? 0) > 0) throw conflict("category_not_empty", "Déplacez ou supprimez d'abord les produits de cette catégorie.");
    await run(c.env.DB, "UPDATE categories SET deleted_at = ?, active = 0 WHERE id = ?", Date.now(), c.req.param("id"));
    await audit(c.env.DB, { actorId: c.get("user")!.id, action: "category.delete", entity: "category", entityId: c.req.param("id") });
    return c.json({ ok: true });
  })
  /** Réorganisation : liste ordonnée d'identifiants. */
  .post("/reorder", requirePermission("menu.manage"), async (c) => {
    const body = z.object({ type: z.enum(["categories", "products", "product_options", "product_option_values"]), ids: z.array(z.string()).min(1).max(500) }).parse(await c.req.json());
    await c.env.DB.batch(body.ids.map((id, i) => c.env.DB.prepare(`UPDATE ${body.type} SET sort_order = ? WHERE id = ?`).bind((i + 1) * 10, id)));
    return c.json({ ok: true });
  })

  // ---------------- Produits
  .post("/products", requirePermission("menu.manage"), async (c) => {
    const body = productSchema.extend({ nutrition: nutritionSchema.optional(), allergens: allergensSchema.optional() }).parse(await c.req.json());
    const id = newId("prd");
    const now = Date.now();
    try {
      await run(c.env.DB, `INSERT INTO products (id, category_id, slug, name_fr, name_en, name_ar, description_fr, description_en, description_ar, price_cents, cost_cents,
          available, available_from, available_until, prep_minutes, max_quantity, is_halal, taxable, is_signature, is_new, is_family, sort_order, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, body.category_id, body.slug, body.name_fr, body.name_en, body.name_ar, body.description_fr, body.description_en, body.description_ar, body.price_cents, body.cost_cents,
        body.available ? 1 : 0, body.available_from, body.available_until, body.prep_minutes, body.max_quantity, body.is_halal ? 1 : 0, body.taxable ? 1 : 0,
        body.is_signature ? 1 : 0, body.is_new ? 1 : 0, body.is_family ? 1 : 0, body.sort_order, now, now);
    } catch (e) { uniqueError(e, "Ce produit"); }
    if (body.nutrition) await saveNutrition(c.env.DB, { productId: id }, body.nutrition);
    if (body.allergens) await setAllergens(c.env.DB, "product_allergens", "product_id", id, body.allergens);
    await audit(c.env.DB, { actorId: c.get("user")!.id, action: "product.create", entity: "product", entityId: id, details: { price: body.price_cents } });
    return c.json({ id }, 201);
  })
  .patch("/products/:id", requirePermission("menu.manage"), async (c) => {
    const body = productSchema.partial().parse(await c.req.json());
    const before = await first<{ price_cents: number }>(c.env.DB, "SELECT price_cents FROM products WHERE id = ? AND deleted_at IS NULL", c.req.param("id"));
    if (!before) throw notFound("Produit introuvable.");
    const sets: string[] = [];
    const params: unknown[] = [];
    for (const [k, val] of Object.entries(body)) {
      sets.push(`${k} = ?`);
      params.push(typeof val === "boolean" ? (val ? 1 : 0) : val);
    }
    if (!sets.length) return c.json({ ok: true });
    try {
      await run(c.env.DB, `UPDATE products SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`, ...params, Date.now(), c.req.param("id"));
    } catch (e) { uniqueError(e, "Ce produit"); }
    await audit(c.env.DB, { actorId: c.get("user")!.id, action: "product.update", entity: "product", entityId: c.req.param("id"),
      details: body.price_cents !== undefined && body.price_cents !== before.price_cents ? { priceFrom: before.price_cents, priceTo: body.price_cents } : { fields: Object.keys(body) } });
    return c.json({ ok: true });
  })
  .delete("/products/:id", requirePermission("menu.manage"), async (c) => {
    // Suppression logique : l'historique des commandes conserve ses références.
    const res = await run(c.env.DB, "UPDATE products SET deleted_at = ?, available = 0, slug = slug || '-supprime-' || ? WHERE id = ? AND deleted_at IS NULL", Date.now(), Date.now(), c.req.param("id"));
    if (!res.meta.changes) throw notFound();
    await audit(c.env.DB, { actorId: c.get("user")!.id, action: "product.delete", entity: "product", entityId: c.req.param("id") });
    return c.json({ ok: true });
  })
  /** Duplique un produit avec ses options, valeurs, nutrition, allergènes et recettes (masqué par défaut). */
  .post("/products/:id/duplicate", requirePermission("menu.manage"), async (c) => {
    const db = c.env.DB;
    const p = await first<Record<string, any>>(db, "SELECT * FROM products WHERE id = ? AND deleted_at IS NULL", c.req.param("id"));
    if (!p) throw notFound();
    const id = newId("prd");
    const now = Date.now();
    const newSlug = `${p.slug}-copie-${now.toString(36)}`;
    const stmts: D1PreparedStatement[] = [
      db.prepare(`INSERT INTO products (id, category_id, slug, name_fr, name_en, name_ar, description_fr, description_en, description_ar, image_key, price_cents, cost_cents,
          available, prep_minutes, max_quantity, is_halal, taxable, is_signature, is_new, is_family, sort_order, created_at, updated_at)
        SELECT ?, category_id, ?, name_fr || ' (copie)', name_en, name_ar, description_fr, description_en, description_ar, image_key, price_cents, cost_cents,
          0, prep_minutes, max_quantity, is_halal, taxable, 0, is_new, is_family, sort_order + 1, ?, ? FROM products WHERE id = ?`).bind(id, newSlug, now, now, p.id),
      db.prepare(`INSERT INTO nutrition_facts (id, product_id, calories, protein_g, carbs_g, fat_g, fiber_g, sodium_mg, is_estimate, source, validated_at, updated_at)
        SELECT ?, ?, calories, protein_g, carbs_g, fat_g, fiber_g, sodium_mg, is_estimate, source, validated_at, ? FROM nutrition_facts WHERE product_id = ?`).bind(newId("nut"), id, now, p.id),
      db.prepare("INSERT INTO product_allergens (product_id, allergen_id, level) SELECT ?, allergen_id, level FROM product_allergens WHERE product_id = ?").bind(id, p.id),
      db.prepare("INSERT INTO recipes (id, product_id, ingredient_id, quantity) SELECT 'rcp_' || lower(hex(randomblob(16))), ?, ingredient_id, quantity FROM recipes WHERE product_id = ?").bind(id, p.id),
    ];
    const options = await all<{ id: string }>(db, "SELECT id FROM product_options WHERE product_id = ? AND deleted_at IS NULL", p.id);
    for (const o of options) {
      const oid = newId("opt");
      stmts.push(db.prepare(`INSERT INTO product_options (id, product_id, kind, name_fr, name_en, name_ar, min_select, max_select, sort_order)
        SELECT ?, ?, kind, name_fr, name_en, name_ar, min_select, max_select, sort_order FROM product_options WHERE id = ?`).bind(oid, id, o.id));
      const values = await all<{ id: string }>(db, "SELECT id FROM product_option_values WHERE option_id = ? AND deleted_at IS NULL", o.id);
      for (const v of values) {
        const vid = newId("val");
        stmts.push(
          db.prepare(`INSERT INTO product_option_values (id, option_id, name_fr, name_en, name_ar, price_delta_cents, cost_delta_cents, is_default, available, sort_order)
            SELECT ?, ?, name_fr, name_en, name_ar, price_delta_cents, cost_delta_cents, is_default, available, sort_order FROM product_option_values WHERE id = ?`).bind(vid, oid, v.id),
          db.prepare(`INSERT INTO nutrition_facts (id, option_value_id, calories, protein_g, carbs_g, fat_g, fiber_g, sodium_mg, is_estimate, source, validated_at, updated_at)
            SELECT ?, ?, calories, protein_g, carbs_g, fat_g, fiber_g, sodium_mg, is_estimate, source, validated_at, ? FROM nutrition_facts WHERE option_value_id = ?`).bind(newId("nut"), vid, now, v.id),
          db.prepare("INSERT INTO option_value_allergens (option_value_id, allergen_id, level) SELECT ?, allergen_id, level FROM option_value_allergens WHERE option_value_id = ?").bind(vid, v.id),
          db.prepare("INSERT INTO recipes (id, option_value_id, ingredient_id, quantity) SELECT 'rcp_' || lower(hex(randomblob(16))), ?, ingredient_id, quantity FROM recipes WHERE option_value_id = ?").bind(vid, v.id),
        );
      }
    }
    await db.batch(stmts);
    await audit(db, { actorId: c.get("user")!.id, action: "product.duplicate", entity: "product", entityId: id, details: { from: p.id } });
    return c.json({ id }, 201);
  })
  .put("/products/:id/nutrition", requirePermission("nutrition.manage"), async (c) => {
    const body = nutritionSchema.parse(await c.req.json());
    if (!(await first(c.env.DB, "SELECT id FROM products WHERE id = ?", c.req.param("id")))) throw notFound();
    await saveNutrition(c.env.DB, { productId: c.req.param("id") }, body);
    await audit(c.env.DB, { actorId: c.get("user")!.id, action: "nutrition.update", entity: "product", entityId: c.req.param("id"), details: body });
    return c.json({ ok: true });
  })
  .put("/products/:id/allergens", requirePermission("nutrition.manage"), async (c) => {
    const body = allergensSchema.parse(await c.req.json());
    try { await setAllergens(c.env.DB, "product_allergens", "product_id", c.req.param("id"), body); } catch (e) { uniqueError(e, "Allergène"); }
    await audit(c.env.DB, { actorId: c.get("user")!.id, action: "allergens.update", entity: "product", entityId: c.req.param("id"), details: body });
    return c.json({ ok: true });
  })
  /** Photo produit : envoi brut (image/jpeg, png, webp, avif), stockée dans R2. */
  .put("/products/:id/image", requirePermission("menu.manage"), async (c) => {
    const type = c.req.header("Content-Type") ?? "";
    if (!["image/jpeg", "image/png", "image/webp", "image/avif"].includes(type)) throw badRequest("invalid_type", "Formats acceptés : JPEG, PNG, WebP, AVIF.");
    const buf = await c.req.arrayBuffer();
    if (buf.byteLength > 8 * 1024 * 1024) throw badRequest("too_large", "Image trop lourde (8 Mo maximum).");
    const key = `products/${c.req.param("id")}/${newId()}.${type.split("/")[1]}`;
    if (!(await first(c.env.DB, "SELECT id FROM products WHERE id = ?", c.req.param("id")))) throw notFound();
    await c.env.MEDIA.put(key, buf, { httpMetadata: { contentType: type, cacheControl: "public, max-age=31536000, immutable" } });
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE products SET image_key = ?, updated_at = ? WHERE id = ?").bind(key, Date.now(), c.req.param("id")),
      c.env.DB.prepare("INSERT INTO media (key, kind, content_type, size_bytes, uploaded_by, created_at) VALUES (?, 'product', ?, ?, ?, ?)").bind(key, type, buf.byteLength, c.get("user")!.id, Date.now()),
    ]);
    return c.json({ key });
  })

  // ---------------- Options et valeurs
  .post("/products/:id/options", requirePermission("menu.manage"), async (c) => {
    const body = optionSchema.parse(await c.req.json());
    if (!(await first(c.env.DB, "SELECT id FROM products WHERE id = ? AND deleted_at IS NULL", c.req.param("id")))) throw notFound();
    const id = newId("opt");
    await run(c.env.DB, "INSERT INTO product_options (id, product_id, kind, name_fr, name_en, name_ar, min_select, max_select, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      id, c.req.param("id"), body.kind, body.name_fr, body.name_en, body.name_ar, body.min_select, body.max_select, body.sort_order);
    return c.json({ id }, 201);
  })
  .patch("/options/:id", requirePermission("menu.manage"), async (c) => {
    const body = z.object({ ...i18nNames, kind: optionSchema.innerType().shape.kind, min_select: z.number().int().min(0), max_select: z.number().int().min(1), sort_order: z.number().int() }).partial().parse(await c.req.json());
    const cur = await first<{ min_select: number; max_select: number }>(c.env.DB, "SELECT min_select, max_select FROM product_options WHERE id = ? AND deleted_at IS NULL", c.req.param("id"));
    if (!cur) throw notFound();
    if ((body.max_select ?? cur.max_select) < (body.min_select ?? cur.min_select)) throw badRequest("invalid_range", "Le maximum doit être supérieur ou égal au minimum.");
    await run(c.env.DB, `UPDATE product_options SET kind = COALESCE(?, kind), name_fr = COALESCE(?, name_fr), name_en = COALESCE(?, name_en), name_ar = COALESCE(?, name_ar),
      min_select = COALESCE(?, min_select), max_select = COALESCE(?, max_select), sort_order = COALESCE(?, sort_order) WHERE id = ?`,
      body.kind ?? null, body.name_fr ?? null, body.name_en ?? null, body.name_ar ?? null, body.min_select ?? null, body.max_select ?? null, body.sort_order ?? null, c.req.param("id"));
    return c.json({ ok: true });
  })
  .delete("/options/:id", requirePermission("menu.manage"), async (c) => {
    await run(c.env.DB, "UPDATE product_options SET deleted_at = ? WHERE id = ?", Date.now(), c.req.param("id"));
    return c.json({ ok: true });
  })
  .post("/options/:id/values", requirePermission("menu.manage"), async (c) => {
    const body = valueSchema.extend({ nutrition: nutritionSchema.optional(), allergens: allergensSchema.optional() }).parse(await c.req.json());
    if (!(await first(c.env.DB, "SELECT id FROM product_options WHERE id = ? AND deleted_at IS NULL", c.req.param("id")))) throw notFound();
    const id = newId("val");
    await run(c.env.DB, `INSERT INTO product_option_values (id, option_id, name_fr, name_en, name_ar, price_delta_cents, cost_delta_cents, is_default, available, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, c.req.param("id"), body.name_fr, body.name_en, body.name_ar, body.price_delta_cents, body.cost_delta_cents,
      body.is_default ? 1 : 0, body.available ? 1 : 0, body.sort_order);
    if (body.nutrition) await saveNutrition(c.env.DB, { optionValueId: id }, body.nutrition);
    if (body.allergens) await setAllergens(c.env.DB, "option_value_allergens", "option_value_id", id, body.allergens);
    return c.json({ id }, 201);
  })
  .patch("/values/:id", requirePermission("menu.manage"), async (c) => {
    const body = valueSchema.partial().parse(await c.req.json());
    const sets: string[] = [];
    const params: unknown[] = [];
    for (const [k, val] of Object.entries(body)) { sets.push(`${k} = ?`); params.push(typeof val === "boolean" ? (val ? 1 : 0) : val); }
    if (sets.length) await run(c.env.DB, `UPDATE product_option_values SET ${sets.join(", ")} WHERE id = ? AND deleted_at IS NULL`, ...params, c.req.param("id"));
    return c.json({ ok: true });
  })
  .delete("/values/:id", requirePermission("menu.manage"), async (c) => {
    await run(c.env.DB, "UPDATE product_option_values SET deleted_at = ?, available = 0 WHERE id = ?", Date.now(), c.req.param("id"));
    return c.json({ ok: true });
  })
  .put("/values/:id/nutrition", requirePermission("nutrition.manage"), async (c) => {
    const body = nutritionSchema.parse(await c.req.json());
    if (!(await first(c.env.DB, "SELECT id FROM product_option_values WHERE id = ?", c.req.param("id")))) throw notFound();
    await saveNutrition(c.env.DB, { optionValueId: c.req.param("id") }, body);
    return c.json({ ok: true });
  })
  .put("/values/:id/allergens", requirePermission("nutrition.manage"), async (c) => {
    const body = allergensSchema.parse(await c.req.json());
    try { await setAllergens(c.env.DB, "option_value_allergens", "option_value_id", c.req.param("id"), body); } catch (e) { uniqueError(e, "Allergène"); }
    return c.json({ ok: true });
  });
