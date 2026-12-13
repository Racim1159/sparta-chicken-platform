import { all, first } from "../lib/db";
import { badRequest, conflict } from "../lib/errors";
import type { TaxRules } from "../lib/settings";

/** Article tel qu'envoyé par le navigateur : uniquement des identifiants et des quantités, jamais de prix. */
export interface CartLineInput {
  productId: string;
  quantity: number;
  optionValueIds?: string[];
  instructions?: string;
}

export interface Nutrition { calories: number | null; protein_g: number | null; carbs_g: number | null; fat_g: number | null; fiber_g: number | null; sodium_mg: number | null }
export const NUTRIENTS = ["calories", "protein_g", "carbs_g", "fat_g", "fiber_g", "sodium_mg"] as const;

export interface PricedOption { optionValueId: string; optionName: string; valueName: string; priceDeltaCents: number; costDeltaCents: number | null; nutrition: Nutrition | null }
export interface PricedLine {
  productId: string; name: string; categoryId: string; quantity: number; instructions: string | null;
  basePriceCents: number; unitPriceCents: number; unitCostCents: number | null; lineTotalCents: number; taxable: boolean;
  prepMinutes: number; options: PricedOption[];
  unitNutrition: Nutrition; lineNutrition: Nutrition; nutritionComplete: boolean; allergens: { id: string; level: string }[];
}

interface ProductRow {
  id: string; category_id: string; name_fr: string; name_en: string; name_ar: string; price_cents: number; cost_cents: number | null;
  available: number; available_from: number | null; available_until: number | null; prep_minutes: number; max_quantity: number;
  taxable: number; deleted_at: number | null; stock_status: string; cat_active: number; cat_deleted: number | null;
}
interface OptionRow { id: string; product_id: string; name_fr: string; name_en: string; name_ar: string; min_select: number; max_select: number }
interface ValueRow { id: string; option_id: string; name_fr: string; name_en: string; name_ar: string; price_delta_cents: number; cost_delta_cents: number | null; available: number }
interface FactRow extends Nutrition { product_id: string | null; option_value_id: string | null }

const MAX_LINES = 60;

function localized(row: { name_fr: string; name_en: string; name_ar: string }, locale: string) {
  const v = locale === "en" ? row.name_en : locale === "ar" ? row.name_ar : row.name_fr;
  return v || row.name_fr;
}

function inClause(n: number) {
  return Array.from({ length: n }, () => "?").join(",");
}

function sumNutrition(parts: (Nutrition | null)[]): { total: Nutrition; complete: boolean } {
  const total: Nutrition = { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0, fiber_g: 0, sodium_mg: 0 };
  let complete = true;
  for (const p of parts) {
    for (const k of NUTRIENTS) {
      const v = p?.[k];
      if (v === null || v === undefined) {
        // Calories, protéines, glucides, lipides : obligatoires pour un total « complet ». Fibres/sodium : facultatifs.
        if (k === "calories" || k === "protein_g" || k === "carbs_g" || k === "fat_g") complete = false;
        if (p === null) total[k] = total[k] === null ? null : total[k];
        continue;
      }
      total[k] = (total[k] ?? 0) + v;
    }
  }
  return { total, complete };
}

function scale(n: Nutrition, q: number): Nutrition {
  const out = { ...n };
  for (const k of NUTRIENTS) out[k] = n[k] === null ? null : Math.round(n[k]! * q * 10) / 10;
  return out;
}

/**
 * Valide et tarifie un panier à partir de D1.
 * Vérifie : existence, disponibilité (y compris programmée), rupture, quantités maximales,
 * appartenance des options au produit, nombre de choix par groupe (min/max), disponibilité des options.
 */
export async function priceLines(db: D1Database, lines: CartLineInput[], locale = "fr", at = Date.now()): Promise<PricedLine[]> {
  if (!lines.length) throw badRequest("empty_cart", "Le panier est vide.");
  if (lines.length > MAX_LINES) throw badRequest("cart_too_large", "Le panier contient trop d'articles.");
  const productIds = [...new Set(lines.map((l) => l.productId))];
  const products = await all<ProductRow>(db,
    `SELECT p.*, c.active AS cat_active, c.deleted_at AS cat_deleted FROM products p JOIN categories c ON c.id = p.category_id
     WHERE p.id IN (${inClause(productIds.length)})`, ...productIds);
  const options = await all<OptionRow>(db,
    `SELECT * FROM product_options WHERE deleted_at IS NULL AND product_id IN (${inClause(productIds.length)})`, ...productIds);
  const optionIds = options.map((o) => o.id);
  const values = optionIds.length
    ? await all<ValueRow>(db, `SELECT * FROM product_option_values WHERE deleted_at IS NULL AND option_id IN (${inClause(optionIds.length)})`, ...optionIds)
    : [];
  const valueIds = values.map((v) => v.id);
  const facts = await all<FactRow>(db,
    `SELECT * FROM nutrition_facts WHERE product_id IN (${inClause(productIds.length)})` +
      (valueIds.length ? ` OR option_value_id IN (${inClause(valueIds.length)})` : ""), ...productIds, ...valueIds);
  const allergenRows = await all<{ product_id: string | null; option_value_id: string | null; allergen_id: string; level: string }>(db,
    `SELECT product_id, NULL AS option_value_id, allergen_id, level FROM product_allergens WHERE product_id IN (${inClause(productIds.length)})` +
      (valueIds.length ? ` UNION ALL SELECT NULL, option_value_id, allergen_id, level FROM option_value_allergens WHERE option_value_id IN (${inClause(valueIds.length)})` : ""),
    ...productIds, ...valueIds);

  const totalQtyByProduct = new Map<string, number>();
  return lines.map((line) => {
    const p = products.find((x) => x.id === line.productId);
    if (!p || p.deleted_at || p.cat_deleted) throw badRequest("product_not_found", "Un produit du panier n'existe plus.", { productId: line.productId });
    const name = localized(p, locale);
    const sellable = p.available === 1 && p.cat_active === 1 && p.stock_status === "in_stock"
      && (p.available_from === null || p.available_from <= at) && (p.available_until === null || p.available_until > at);
    if (!sellable) throw conflict("product_unavailable", `« ${name} » n'est pas disponible pour le moment.`, { productId: p.id });
    if (!Number.isInteger(line.quantity) || line.quantity < 1) throw badRequest("invalid_quantity", "Quantité invalide.");
    const totalQty = (totalQtyByProduct.get(p.id) ?? 0) + line.quantity;
    totalQtyByProduct.set(p.id, totalQty);
    if (totalQty > p.max_quantity) throw badRequest("quantity_limit", `Quantité maximale pour « ${name} » : ${p.max_quantity}.`, { productId: p.id });

    const chosen = [...new Set(line.optionValueIds ?? [])];
    const productOptions = options.filter((o) => o.product_id === p.id);
    const pricedOptions: PricedOption[] = [];
    for (const vid of chosen) {
      const v = values.find((x) => x.id === vid);
      const o = v && productOptions.find((x) => x.id === v.option_id);
      if (!v || !o) throw badRequest("invalid_option", `Option invalide pour « ${name} ».`, { optionValueId: vid });
      if (!v.available) throw conflict("option_unavailable", `L'option « ${localized(v, locale)} » n'est pas disponible.`);
      const f = facts.find((x) => x.option_value_id === v.id) ?? null;
      pricedOptions.push({
        optionValueId: v.id, optionName: localized(o, locale), valueName: localized(v, locale),
        priceDeltaCents: v.price_delta_cents, costDeltaCents: v.cost_delta_cents, nutrition: f,
      });
    }
    for (const o of productOptions) {
      const count = chosen.filter((vid) => values.find((v) => v.id === vid)?.option_id === o.id).length;
      if (count < o.min_select) throw badRequest("option_required", `Choisissez « ${localized(o, locale)} » pour « ${name} ».`, { optionId: o.id });
      if (count > o.max_select) throw badRequest("option_too_many", `Trop de choix pour « ${localized(o, locale)} » (maximum ${o.max_select}).`, { optionId: o.id });
    }

    const unitPrice = p.price_cents + pricedOptions.reduce((s, o) => s + o.priceDeltaCents, 0);
    if (unitPrice < 0) throw badRequest("invalid_price", "Prix invalide.");
    const unitCost = p.cost_cents === null ? null : p.cost_cents + pricedOptions.reduce((s, o) => s + (o.costDeltaCents ?? 0), 0);
    const baseFacts = facts.find((x) => x.product_id === p.id) ?? null;
    const { total: unitNutrition, complete } = sumNutrition([baseFacts, ...pricedOptions.map((o) => o.nutrition)]);
    const allergens = new Map<string, string>();
    for (const a of allergenRows.filter((r) => r.product_id === p.id || chosen.includes(r.option_value_id ?? ""))) {
      if (allergens.get(a.allergen_id) !== "contains") allergens.set(a.allergen_id, a.level);
    }
    return {
      productId: p.id, name, categoryId: p.category_id, quantity: line.quantity,
      instructions: line.instructions?.trim().slice(0, 300) || null,
      basePriceCents: p.price_cents, unitPriceCents: unitPrice, unitCostCents: unitCost, lineTotalCents: unitPrice * line.quantity,
      taxable: p.taxable === 1, prepMinutes: p.prep_minutes, options: pricedOptions,
      unitNutrition, lineNutrition: scale(unitNutrition, line.quantity), nutritionComplete: complete && !!baseFacts,
      allergens: [...allergens].map(([id, level]) => ({ id, level })),
    };
  });
}

/** Arrondi bancaire non : arrondi au cent le plus proche, demi vers le haut (pratique usuelle au Québec). */
export function roundHalfUp(n: number): number {
  return Math.floor(n + 0.5);
}

export interface CouponRow {
  id: string; code: string; kind: "percent" | "fixed" | "free_delivery"; value: number; starts_at: number | null; ends_at: number | null;
  max_redemptions: number | null; per_customer_limit: number | null; min_subtotal_cents: number; user_id: string | null; active: number;
}

export async function loadCoupon(db: D1Database, code: string, ctx: { userId: string | null; email: string | null; subtotalCents: number; at: number }) {
  const c = await first<CouponRow>(db, "SELECT * FROM coupons WHERE code = ?", code.trim());
  const invalid = (msg: string) => badRequest("invalid_coupon", msg);
  if (!c || !c.active) throw invalid("Ce code promo n'est pas valide.");
  if (c.starts_at && c.starts_at > ctx.at) throw invalid("Ce code promo n'est pas encore actif.");
  if (c.ends_at && c.ends_at <= ctx.at) throw invalid("Ce code promo a expiré.");
  if (c.user_id && c.user_id !== ctx.userId) throw invalid("Ce code promo est personnel. Connectez-vous au compte concerné.");
  if (ctx.subtotalCents < c.min_subtotal_cents) throw invalid(`Montant minimum pour ce code : ${(c.min_subtotal_cents / 100).toFixed(2)} $.`);
  if (c.max_redemptions !== null) {
    const used = await first<{ n: number }>(db, "SELECT COUNT(*) AS n FROM coupon_redemptions WHERE coupon_id = ? AND voided_at IS NULL", c.id);
    if ((used?.n ?? 0) >= c.max_redemptions) throw invalid("Ce code promo a atteint sa limite d'utilisation.");
  }
  if (c.per_customer_limit !== null && (ctx.email || ctx.userId)) {
    const used = await first<{ n: number }>(db,
      "SELECT COUNT(*) AS n FROM coupon_redemptions WHERE coupon_id = ? AND voided_at IS NULL AND (customer_email = ? OR user_id = ?)",
      c.id, ctx.email ?? "", ctx.userId ?? "");
    if ((used?.n ?? 0) >= c.per_customer_limit) throw invalid("Vous avez déjà utilisé ce code promo.");
  }
  const eligible = await all<{ product_id: string }>(db, "SELECT product_id FROM coupon_products WHERE coupon_id = ?", c.id);
  return { coupon: c, eligibleProductIds: eligible.length ? new Set(eligible.map((e) => e.product_id)) : null };
}

export interface Totals {
  subtotalCents: number; discountCents: number; deliveryFeeCents: number; tipCents: number;
  tpsCents: number; tvqCents: number; totalCents: number; taxableBaseCents: number;
  nutrition: Nutrition; nutritionComplete: boolean;
}

/**
 * Totaux d'une commande. La réduction est répartie au prorata sur les lignes admissibles pour déterminer
 * la base taxable. TPS et TVQ sont calculées séparément sur la même base (règle en vigueur au Québec depuis 2013).
 */
export function computeTotals(input: {
  lines: PricedLine[]; tax: TaxRules; deliveryFeeCents: number; tipCents: number;
  coupon?: { coupon: CouponRow; eligibleProductIds: Set<string> | null } | null;
}): Totals {
  const { lines, tax } = input;
  const subtotal = lines.reduce((s, l) => s + l.lineTotalCents, 0);
  let discount = 0;
  let deliveryFee = input.deliveryFeeCents;
  const eligibleLines = input.coupon ? lines.filter((l) => !input.coupon!.eligibleProductIds || input.coupon!.eligibleProductIds.has(l.productId)) : [];
  const eligibleSubtotal = eligibleLines.reduce((s, l) => s + l.lineTotalCents, 0);
  if (input.coupon) {
    const c = input.coupon.coupon;
    if (c.kind === "percent") discount = roundHalfUp((eligibleSubtotal * Math.min(c.value, 10000)) / 10000);
    else if (c.kind === "fixed") discount = Math.min(c.value, eligibleSubtotal);
    else if (c.kind === "free_delivery") deliveryFee = 0;
    if (c.kind !== "free_delivery" && eligibleSubtotal === 0) throw badRequest("invalid_coupon", "Aucun article du panier n'est admissible à ce code promo.");
  }
  // Base taxable : lignes taxables moins leur part de réduction.
  const taxableLines = lines.filter((l) => l.taxable).reduce((s, l) => s + l.lineTotalCents, 0);
  const taxableEligible = eligibleLines.filter((l) => l.taxable).reduce((s, l) => s + l.lineTotalCents, 0);
  const taxableDiscount = eligibleSubtotal > 0 ? roundHalfUp((discount * taxableEligible) / eligibleSubtotal) : 0;
  let taxable = taxableLines - taxableDiscount;
  if (tax.taxDeliveryFee) taxable += deliveryFee;
  const tip = Math.max(0, Math.floor(input.tipCents));
  if (tax.taxTips) taxable += tip;
  // Taux exprimés en millièmes de pour cent : 5 % = 5000, 9,975 % = 9975.
  const tps = roundHalfUp((taxable * tax.tpsRateMilliPct) / 100000);
  const tvq = roundHalfUp((taxable * tax.tvqRateMilliPct) / 100000);
  const { total: nutrition, complete } = sumNutrition(lines.map((l) => l.lineNutrition));
  return {
    subtotalCents: subtotal, discountCents: discount, deliveryFeeCents: deliveryFee, tipCents: tip,
    tpsCents: tps, tvqCents: tvq, totalCents: subtotal - discount + deliveryFee + tip + tps + tvq, taxableBaseCents: taxable,
    nutrition, nutritionComplete: complete && lines.every((l) => l.nutritionComplete),
  };
}

/** Besoins en ingrédients suivis (recettes du produit + recettes des options), multipliés par la quantité. */
export async function ingredientNeeds(db: D1Database, lines: PricedLine[]): Promise<Map<string, number>> {
  const needs = new Map<string, number>();
  const productIds = [...new Set(lines.map((l) => l.productId))];
  const valueIds = [...new Set(lines.flatMap((l) => l.options.map((o) => o.optionValueId)))];
  const rows = await all<{ product_id: string | null; option_value_id: string | null; ingredient_id: string; quantity: number }>(db,
    `SELECT r.product_id, r.option_value_id, r.ingredient_id, r.quantity FROM recipes r JOIN ingredients i ON i.id = r.ingredient_id
     WHERE i.track_stock = 1 AND i.active = 1 AND (r.product_id IN (${inClause(productIds.length)})` +
      (valueIds.length ? ` OR r.option_value_id IN (${inClause(valueIds.length)}))` : ")"),
    ...productIds, ...valueIds);
  for (const l of lines) {
    const chosen = new Set(l.options.map((o) => o.optionValueId));
    for (const r of rows) {
      if (r.product_id === l.productId || (r.option_value_id && chosen.has(r.option_value_id))) {
        needs.set(r.ingredient_id, (needs.get(r.ingredient_id) ?? 0) + r.quantity * l.quantity);
      }
    }
  }
  return needs;
}
