import { Hono } from "hono";
import type { AppEnv } from "./env";
import { sessionMiddleware } from "./auth/middleware";
import { first } from "./lib/db";
import { badRequest, handleError, notFound } from "./lib/errors";
import { authRoutes } from "./routes/auth";
import { setupRoutes } from "./routes/setup";
import { accountRoutes } from "./routes/account";
import { adminStaffRoutes } from "./routes/admin-staff";
import { meRoutes, publicRoutes } from "./routes/public";
import { adminDeliveryRoutes, adminOrderRoutes, driverRoutes, kitchenRoutes } from "./routes/ops";
import { adminGroupRoutes, adminReservationRoutes, adminReviewRoutes, groupRoutes, loyaltyRoutes, reservationRoutes, reviewRoutes } from "./routes/engagement";
import { adminMenuRoutes } from "./routes/admin-menu";
import { adminCustomerRoutes, adminFinanceRoutes, adminInventoryRoutes, adminLogRoutes, adminMarketingRoutes, adminSettingsRoutes } from "./routes/admin-business";
import { integrationRoutes } from "./routes/integrations";
import { assistantRoutes } from "./routes/assistant";
import { handleStripeEvent, verifyStripeSignature } from "./services/stripe";

export const app = new Hono<AppEnv>();

app.use("*", async (c, next) => {
  c.set("requestId", c.req.header("CF-Ray") ?? crypto.randomUUID());
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");
  c.header("X-Frame-Options", "DENY");
  c.header("Permissions-Policy", "geolocation=(self), camera=(), microphone=(), payment=(self \"https://js.stripe.com\")");
  if (c.req.path.startsWith("/api/") && !c.req.path.startsWith("/api/media/")) c.header("Cache-Control", "no-store");
});

/** Webhook Stripe : hors protection CSRF (vérifié par signature HMAC), monté avant le middleware de session. */
app.post("/api/webhooks/stripe", async (c) => {
  if (!c.env.STRIPE_WEBHOOK_SECRET) return c.json({ error: "not_configured" }, 503);
  const payload = await c.req.text();
  if (!(await verifyStripeSignature(c.env.STRIPE_WEBHOOK_SECRET, payload, c.req.header("Stripe-Signature")))) {
    return c.json({ error: "invalid_signature" }, 400);
  }
  await handleStripeEvent(c.env, JSON.parse(payload));
  return c.json({ received: true });
});

/** Fichiers médias publics (photos produits, logo, vidéo). Les reçus et documents ne sont jamais servis ici. */
app.get("/api/media/*", async (c) => {
  const key = decodeURIComponent(c.req.path.slice("/api/media/".length));
  if (key.includes("..") || !/^(products|categories|branding|reviews)\//.test(key)) throw notFound();
  if (key.startsWith("reviews/")) {
    const ok = await first(c.env.DB, "SELECT 1 FROM review_photos p JOIN reviews r ON r.id = p.review_id WHERE p.r2_key = ? AND r.status = 'published'", key);
    if (!ok) throw notFound();
  }
  const range = c.req.header("Range");
  const m = range && /^bytes=(\d+)-(\d*)$/.exec(range);
  const obj = await c.env.MEDIA.get(key, m ? { range: { offset: Number(m[1]), length: m[2] ? Number(m[2]) - Number(m[1]) + 1 : undefined } } : undefined);
  if (!obj) throw notFound();
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set("ETag", obj.httpEtag);
  headers.set("Accept-Ranges", "bytes");
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  if (m && "range" in obj && obj.range) {
    const r = obj.range as { offset: number; length: number };
    headers.set("Content-Range", `bytes ${r.offset}-${r.offset + r.length - 1}/${obj.size}`);
    return new Response(obj.body, { status: 206, headers });
  }
  return new Response(obj.body, { headers });
});

app.use("/api/*", sessionMiddleware);

app.get("/api/health", async (c) => {
  const started = Date.now();
  let d1 = "error";
  try { await c.env.DB.prepare("SELECT 1").first(); d1 = "ok"; } catch { /* état renvoyé */ }
  return c.json({ status: d1 === "ok" ? "ok" : "degraded", d1, latencyMs: Date.now() - started }, d1 === "ok" ? 200 : 503);
});

app.route("/api/setup", setupRoutes);
app.route("/api/auth", authRoutes);
app.route("/api/account", accountRoutes);
app.route("/api/me", meRoutes);
app.route("/api", publicRoutes);
app.route("/api/reservations", reservationRoutes);
app.route("/api/reviews", reviewRoutes);
app.route("/api/groups", groupRoutes);
app.route("/api/loyalty", loyaltyRoutes);
app.route("/api/assistant", assistantRoutes);
app.route("/api/kitchen", kitchenRoutes);
app.route("/api/driver", driverRoutes);
app.route("/api/admin/staff", adminStaffRoutes);
app.route("/api/admin/orders", adminOrderRoutes);
app.route("/api/admin/deliveries", adminDeliveryRoutes);
app.route("/api/admin/menu", adminMenuRoutes);
app.route("/api/admin/reservations", adminReservationRoutes);
app.route("/api/admin/groups", adminGroupRoutes);
app.route("/api/admin/reviews", adminReviewRoutes);
app.route("/api/admin/settings", adminSettingsRoutes);
app.route("/api/admin/inventory", adminInventoryRoutes);
app.route("/api/admin/finance", adminFinanceRoutes);
app.route("/api/admin/marketing", adminMarketingRoutes);
app.route("/api/admin/customers", adminCustomerRoutes);
app.route("/api/admin/logs", adminLogRoutes);
app.route("/api/admin/integrations", integrationRoutes);

app.all("/api/*", () => { throw notFound("Point d'API inconnu."); });

app.onError(handleError);
export { badRequest };
