import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { all, first, run } from "../lib/db";
import { conflict } from "../lib/errors";
import { clientIp, rateLimit } from "../lib/ratelimit";
import { getSetting } from "../lib/settings";
import { sha256Hex } from "../lib/crypto";
import { isOpenAt, weeklyHours } from "../services/hours";
import { enqueueNotification } from "../services/notifications";

const DAYS = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
const STATUS_FR: Record<string, string> = { received: "reçue", payment_confirmed: "paiement confirmé", accepted: "acceptée", preparing: "en préparation", ready: "prête", driver_assigned: "livreur assigné", picked_up: "récupérée", en_route: "en route", delivered: "livrée", completed: "terminée", cancelled: "annulée", rejected: "refusée" };
const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const $ = (c: number) => `${(c / 100).toFixed(2).replace(".", ",")} $`;

/**
 * Assistant client fondé uniquement sur les données réelles (D1). Il ne génère aucune information :
 * s'il ne trouve pas la réponse, il le dit et propose de transmettre la question à un employé.
 */
export async function answer(db: D1Database, question: string, ctx: { userId: string | null }): Promise<{ answer: string; handoff: boolean }> {
  const q = norm(question);
  const has = (...w: string[]) => w.some((x) => q.includes(x));

  if (has("horaire", "ouvert", "ferme", "heure d'ouverture", "hours", "open")) {
    const hours = (await weeklyHours(db)).filter((h) => h.service === "restaurant");
    if (!hours.length) return { answer: "Les horaires n'ont pas encore été publiés par le restaurant.", handoff: true };
    const open = await isOpenAt(db, "restaurant", Date.now());
    const lines = DAYS.map((d, i) => { const hs = hours.filter((h) => h.weekday === i); return `${d} : ${hs.length ? hs.map((h) => `${h.opens}–${h.closes}`).join(", ") : "fermé"}`; });
    return { answer: `${open ? "Nous sommes ouverts en ce moment." : "Nous sommes fermés en ce moment."}\n${lines.join("\n")}`, handoff: false };
  }
  if (has("livr", "frais", "zone", "deliver")) {
    const r = await getSetting(db, "delivery.rules");
    if (!r.enabled) return { answer: "La livraison est momentanément indisponible ; le ramassage reste possible.", handoff: false };
    return { answer: `Nous livrons dans un rayon d'environ ${r.radiusM / 1000} km autour du 405 rue Sherbrooke Est. Frais de livraison : ${$(r.feeCents)}${r.freeOverCents ? ` (offerts dès ${$(r.freeOverCents)})` : ""}. Votre adresse est vérifiée au moment de la commande. Vous pouvez aussi programmer une livraison à l'heure de votre choix.`, handoff: false };
  }
  if (has("reserv", "table")) {
    const r = await getSetting(db, "reservations.rules");
    return { answer: r.enabled ? `Vous pouvez réserver une table en ligne (page Réservation) jusqu'à ${r.maxDaysAhead} jours à l'avance, pour ${r.maxPartyOnline} personnes au maximum. Au-delà, utilisez la demande d'événement.` : "Les réservations en ligne sont fermées pour le moment.", handoff: !r.enabled };
  }
  if (has("halal")) return { answer: "Notre poulet est halal. Chaque produit indique s'il est halal sur sa fiche ; la page « Halal » détaille nos fournisseurs et certifications lorsqu'elle est publiée.", handoff: false };
  if (has("promo", "coupon", "rabais", "offre")) {
    const now = Date.now();
    const promos = await all<{ code: string; description: string | null }>(db, "SELECT code, description FROM coupons WHERE active = 1 AND user_id IS NULL AND (starts_at IS NULL OR starts_at <= ?) AND (ends_at IS NULL OR ends_at > ?) LIMIT 5", now, now);
    return { answer: promos.length ? `Promotions en cours :\n${promos.map((p) => `• ${p.code}${p.description ? ` — ${p.description}` : ""}`).join("\n")}` : "Aucune promotion publique en ce moment.", handoff: false };
  }
  if (has("commande", "order", "suivi", "statut") && /\d{3,6}/.test(q)) {
    const n = Number(q.match(/\d{3,6}/)![0]);
    if (!ctx.userId) return { answer: "Pour votre sécurité, connectez-vous ou utilisez le lien de suivi reçu par courriel pour voir l'état de votre commande.", handoff: false };
    const o = await first<{ status: string; promised_at: number }>(db, "SELECT status, promised_at FROM orders WHERE number = ? AND user_id = ?", n, ctx.userId);
    return o ? { answer: `Commande n° ${n} : ${STATUS_FR[o.status] ?? o.status}.`, handoff: false } : { answer: "Je ne trouve pas cette commande dans votre compte.", handoff: true };
  }
  // Recherche produit : prix, calories, allergènes.
  const products = await all<{ id: string; name_fr: string; name_en: string; price_cents: number; calories: number | null; protein_g: number | null; is_estimate: number | null }>(db,
    `SELECT p.id, p.name_fr, p.name_en, p.price_cents, n.calories, n.protein_g, n.is_estimate FROM products p LEFT JOIN nutrition_facts n ON n.product_id = p.id
     WHERE p.deleted_at IS NULL AND p.available = 1`);
  const words = q.split(/[^a-z0-9]+/).filter((w) => w.length > 3);
  const match = products.map((p) => ({ p, score: words.filter((w) => norm(`${p.name_fr} ${p.name_en}`).includes(w)).length })).filter((x) => x.score > 0).sort((a, b) => b.score - a.score)[0]?.p;
  if (match) {
    const allergens = await all<{ name_fr: string; level: string }>(db, "SELECT a.name_fr, pa.level FROM product_allergens pa JOIN allergens a ON a.id = pa.allergen_id WHERE pa.product_id = ?", match.id);
    const parts = [`${match.name_fr} : ${$(match.price_cents)}.`];
    if (has("calor", "kcal", "nutri", "proteine")) parts.push(match.calories !== null ? `${Math.round(match.calories)} kcal${match.protein_g !== null ? `, ${match.protein_g} g de protéines` : ""} (portion de base${match.is_estimate ? ", valeur estimative" : ""}). Les options choisies modifient le total, recalculé à l'écran.` : "Les valeurs nutritionnelles de ce produit n'ont pas encore été renseignées.");
    if (has("allerg", "gluten", "arachide", "lait", "noix")) parts.push(allergens.length ? `Allergènes : ${allergens.map((a) => `${a.name_fr}${a.level === "may_contain" ? " (traces possibles)" : ""}`).join(", ")}.` : "Aucun allergène n'est déclaré pour ce produit ; en cas d'allergie sévère, parlez-en à notre équipe.");
    return { answer: parts.join(" "), handoff: false };
  }
  if (has("allerg")) return { answer: "Chaque fiche produit liste ses allergènes, et les options sont prises en compte. Dites-moi le nom du plat et je vous indique ses allergènes. En cas d'allergie sévère, contactez notre équipe avant de commander.", handoff: false };
  return { answer: "Je n'ai pas trouvé de réponse fiable à cette question dans nos informations. Voulez-vous que je la transmette à un membre de l'équipe ?", handoff: true };
}

export const assistantRoutes = new Hono<AppEnv>()
  .post("/ask", async (c) => {
    const settings = await getSetting(c.env.DB, "assistant.settings");
    if (!settings.enabled) throw conflict("assistant_disabled", "L'assistant est désactivé.");
    await rateLimit(c.env.DB, `assistant:${clientIp(c.req.raw)}`, 30, 600);
    const body = z.object({ question: z.string().trim().min(2).max(500) }).parse(await c.req.json());
    return c.json(await answer(c.env.DB, body.question, { userId: c.get("user")?.id ?? null }));
  })
  /** Transfert à un employé : la question est enregistrée comme message de contact et signalée à l'équipe. */
  .post("/handoff", async (c) => {
    await rateLimit(c.env.DB, `handoff:${clientIp(c.req.raw)}`, 5, 3600);
    const body = z.object({ question: z.string().trim().min(2).max(1000), name: z.string().trim().min(1).max(80), email: z.string().email(), phone: z.string().max(30).optional() }).parse(await c.req.json());
    const id = `msg_${(await sha256Hex(`${body.email}${Date.now()}`)).slice(0, 24)}`;
    await run(c.env.DB, "INSERT INTO contact_messages (id, name, email, phone, subject, message, created_at) VALUES (?, ?, ?, ?, 'Question transmise par l''assistant', ?, ?)",
      id, body.name, body.email, body.phone ?? null, body.question, Date.now());
    await enqueueNotification(c.env, { audience: "staff", channel: "internal", template: "staff_assistant_handoff", payload: { messageId: id } });
    return c.json({ ok: true, message: "Votre question a été transmise à notre équipe, qui vous répondra par courriel." });
  });
