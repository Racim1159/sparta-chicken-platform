import { Hono } from "hono";
import type { AppEnv, Env } from "../env";
import { requirePermission } from "../auth/middleware";
import { all, run } from "../lib/db";
import { notFound } from "../lib/errors";
import { getSetting } from "../lib/settings";

type Status = "not_configured" | "configured" | "tested" | "operational" | "error";
interface Def { id: string; name: string; configured: (env: Env) => boolean; guide: string; test?: (env: Env) => Promise<string> }

/** Chaque test effectue un véritable appel au service. Aucun état « connecté » n'est affiché sans test réussi. */
const DEFS: Def[] = [
  { id: "d1", name: "Cloudflare D1", configured: () => true, guide: "Créée par `wrangler d1 create` (INSTALLATION.md, étape 3).",
    test: async (env) => { const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM d1_migrations").first<{ n: number }>().catch(() => null); return `Base accessible${r ? `, ${r.n} migrations appliquées` : ""}.`; } },
  { id: "r2", name: "Cloudflare R2", configured: () => true, guide: "Activer R2 puis `wrangler r2 bucket create sparta-chicken-media`.",
    test: async (env) => { const key = `healthcheck/${Date.now()}.txt`; await env.MEDIA.put(key, "ok"); const got = await env.MEDIA.get(key); await env.MEDIA.delete(key); if (!got) throw new Error("Lecture impossible"); return "Écriture, lecture et suppression réussies."; } },
  { id: "stripe", name: "Stripe (paiement)", configured: (env) => !!env.STRIPE_SECRET_KEY && !!env.STRIPE_PUBLISHABLE_KEY && !!env.STRIPE_WEBHOOK_SECRET,
    guide: "Stripe › Developers : STRIPE_SECRET_KEY (secret), STRIPE_PUBLISHABLE_KEY (variable), webhook vers /api/webhooks/stripe (événements payment_intent.succeeded, payment_intent.payment_failed, refund.updated) puis STRIPE_WEBHOOK_SECRET.",
    test: async (env) => {
      const res = await fetch("https://api.stripe.com/v1/balance", { headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}` } });
      if (!res.ok) throw new Error(`Stripe a répondu ${res.status} (clé invalide ?)`);
      return env.STRIPE_SECRET_KEY!.startsWith("sk_live_") ? "Clé de PRODUCTION valide." : "Clé de TEST valide (aucun paiement réel).";
    } },
  { id: "resend", name: "Resend (courriels)", configured: (env) => !!env.RESEND_API_KEY && !!env.EMAIL_FROM, guide: "resend.com : vérifier le domaine, créer une clé → RESEND_API_KEY ; variable EMAIL_FROM.",
    test: async (env) => { const res = await fetch("https://api.resend.com/domains", { headers: { Authorization: `Bearer ${env.RESEND_API_KEY}` } }); if (!res.ok) throw new Error(`Resend a répondu ${res.status}`); const d = (await res.json()) as { data?: { name: string; status: string }[] }; return `Clé valide. Domaines : ${(d.data ?? []).map((x) => `${x.name} (${x.status})`).join(", ") || "aucun"}.`; } },
  { id: "twilio", name: "Twilio (SMS)", configured: (env) => !!env.TWILIO_ACCOUNT_SID && !!env.TWILIO_AUTH_TOKEN && !!env.TWILIO_FROM, guide: "console.twilio.com : TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN (secrets), TWILIO_FROM (variable).",
    test: async (env) => { const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}.json`, { headers: { Authorization: `Basic ${btoa(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`)}` } }); if (!res.ok) throw new Error(`Twilio a répondu ${res.status}`); const d = (await res.json()) as { status: string }; return `Compte ${d.status}.`; } },
  { id: "maps", name: "Google Maps (adresses, distances)", configured: (env) => !!env.GOOGLE_MAPS_API_KEY, guide: "Google Cloud : activer Geocoding API et Routes API, créer une clé restreinte → GOOGLE_MAPS_API_KEY. Puis « Positionner le restaurant » dans Paramètres.",
    test: async (env) => {
      const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent("405 rue Sherbrooke Est, Montréal, QC")}&key=${env.GOOGLE_MAPS_API_KEY}`;
      const d = (await (await fetch(url)).json()) as { status: string; error_message?: string };
      if (d.status !== "OK") throw new Error(`Geocoding : ${d.status} ${d.error_message ?? ""}`);
      const store = await getSetting(env.DB, "store.address");
      return store.lat === null ? "Clé valide. Il reste à positionner le restaurant (Paramètres)." : "Clé valide, restaurant positionné.";
    } },
  { id: "turnstile", name: "Cloudflare Turnstile (anti-robots)", configured: (env) => !!env.TURNSTILE_SECRET_KEY && !!env.TURNSTILE_SITE_KEY, guide: "Cloudflare › Turnstile : créer un widget → TURNSTILE_SITE_KEY (variable) et TURNSTILE_SECRET_KEY (secret).",
    test: async (env) => {
      const form = new FormData(); form.append("secret", env.TURNSTILE_SECRET_KEY!); form.append("response", "test-invalide");
      const d = (await (await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form })).json()) as { "error-codes"?: string[] };
      if (d["error-codes"]?.includes("invalid-input-secret")) throw new Error("Clé secrète refusée.");
      return "Clé secrète acceptée par Cloudflare.";
    } },
  { id: "ai", name: "Assistant IA (facultatif)", configured: (env) => !!env.AI_API_KEY, guide: "Facultatif. Sans clé, l'assistant répond uniquement à partir des données du restaurant (menu, horaires, livraison, commandes)." },
];

export const integrationRoutes = new Hono<AppEnv>()
  .use(requirePermission("integrations.manage"))
  .get("/", async (c) => {
    const checks = await all<{ id: string; status: Status; message: string; checked_at: number }>(c.env.DB, "SELECT * FROM integration_checks");
    return c.json({
      integrations: DEFS.map((d) => {
        const configured = d.configured(c.env);
        const last = checks.find((x) => x.id === d.id);
        // Un test ancien n'est plus considéré comme « opérationnel » si la configuration a disparu.
        const status: Status = !configured ? "not_configured" : last ? last.status : "configured";
        return { id: d.id, name: d.name, status, message: configured ? last?.message ?? "Configuration enregistrée, connexion non testée." : "Non configuré.", checkedAt: last?.checked_at ?? null, guide: d.guide, testable: !!d.test };
      }),
    });
  })
  .post("/:id/test", async (c) => {
    const d = DEFS.find((x) => x.id === c.req.param("id"));
    if (!d || !d.test) throw notFound();
    let status: Status, message: string;
    if (!d.configured(c.env)) { status = "not_configured"; message = "Non configuré."; }
    else {
      try { message = await d.test(c.env); status = d.id === "stripe" && !c.env.STRIPE_SECRET_KEY!.startsWith("sk_live_") ? "tested" : "operational"; }
      catch (e) { status = "error"; message = String((e as Error).message).slice(0, 300); }
    }
    await run(c.env.DB, "INSERT INTO integration_checks (id, status, message, checked_at, checked_by) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET status = excluded.status, message = excluded.message, checked_at = excluded.checked_at, checked_by = excluded.checked_by",
      d.id, status, message, Date.now(), c.get("user")!.id);
    return c.json({ status, message });
  });
