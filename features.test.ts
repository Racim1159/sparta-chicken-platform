import { afterEach, describe, expect, it, vi } from "vitest";
import { hmacSha256Hex } from "../src/lib/crypto";
import { localToUtc } from "../src/lib/time";
import { sendNotification } from "../src/services/messaging";
import { runDailyJobs, runMinuteJobs } from "../src/services/scheduler";
import { answer } from "../src/routes/assistant";
import { BASE, Client, enablePayments, env, openEveryDay, seedMenu, setupOwner } from "./helpers";

const CUSTOMER = { name: "Sami Haddad", email: "sami@exemple.ca", phone: "514-555-0199" };
const key = () => `test-${crypto.randomUUID()}`;
const realFetch = globalThis.fetch;
afterEach(() => { vi.useRealTimers(); globalThis.fetch = realFetch; });
function at(date: string, time: string) { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(localToUtc(date, time)!); }

/** Faux serveur Stripe : enregistre les appels et répond comme l'API. */
function mockStripe() {
  const calls: { url: string; body: string; headers: Headers }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith("https://api.stripe.com/")) return realFetch(input as any, init);
    calls.push({ url, body: String(init?.body ?? ""), headers: new Headers(init?.headers) });
    if (url.endsWith("/payment_intents") && init?.method === "POST") {
      const amount = Number(new URLSearchParams(String(init.body)).get("amount"));
      return Response.json({ id: "pi_123", client_secret: "pi_123_secret_abc", status: "requires_payment_method", amount, currency: "cad", metadata: {} });
    }
    if (url.includes("/charges/")) return Response.json({ receipt_url: "https://pay.stripe.com/receipts/x", balance_transaction: { fee: 87 } });
    if (url.endsWith("/refunds")) return Response.json({ id: "re_1", status: "succeeded" });
    return Response.json({ error: { message: "inattendu" } }, { status: 400 });
  }) as typeof fetch;
  return calls;
}

async function signedWebhook(event: object, secret = "whsec_test_fictif") {
  const payload = JSON.stringify(event);
  const t = Math.floor(Date.now() / 1000);
  const sig = await hmacSha256Hex(secret, `${t}.${payload}`);
  return (exports_default()).fetch(`${BASE}/api/webhooks/stripe`, { method: "POST", body: payload, headers: { "Stripe-Signature": `t=${t},v1=${sig}`, "Content-Type": "application/json" } });
}
import { exports } from "cloudflare:workers";
const exports_default = () => (exports as unknown as { default: Fetcher }).default;

describe("paiement Stripe", () => {
  it("crée le paiement côté serveur, ne confirme que par webhook signé, une seule fois, puis rembourse", async () => {
    at("2027-03-15", "12:00");
    const owner = await setupOwner();
    const m = await seedMenu(owner);
    await openEveryDay(owner);
    await enablePayments(owner, { card: true, cashOnDelivery: false, payAtPickup: true });
    const calls = mockStripe();
    const c = new Client();
    const placed = await c.post("/api/orders", { items: [{ productId: m.plateId, quantity: 1 }], fulfillment: "pickup", timing: "asap", customer: CUSTOMER, paymentMethod: "card", idempotencyKey: key() });
    expect(placed.status).toBe(201);
    expect(placed.json.payment.clientSecret).toBe("pi_123_secret_abc");
    expect(new URLSearchParams(calls[0]!.body).get("amount")).toBe(String(1795 + 90 + 179));
    expect(new URLSearchParams(calls[0]!.body).get("metadata[platform]")).toBe("sparta-chicken");
    expect(calls[0]!.headers.get("Idempotency-Key")).toBeTruthy();
    const orderId = placed.json.order.id;

    // Tant que le paiement n'est pas confirmé : invisible en cuisine, aucune confirmation envoyée au client.
    expect((await owner.get("/api/kitchen/board")).json.orders).toHaveLength(0);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM notifications WHERE template = 'order_received'").first<any>()).toMatchObject({ n: 0 });

    // Webhook mal signé : refusé.
    const forged = await exports_default().fetch(`${BASE}/api/webhooks/stripe`, { method: "POST", body: "{}", headers: { "Stripe-Signature": "t=1,v1=faux" } });
    expect(forged.status).toBe(400);

    // Paiement d'un autre site sur le même compte Stripe : accepté (200) mais sans aucun effet.
    const foreign = { id: "evt_autre", type: "payment_intent.succeeded", data: { object: { id: "pi_autre_site", amount_received: 5000, currency: "cad", metadata: {} } } };
    expect((await signedWebhook(foreign)).status).toBe(200);
    expect((await owner.get("/api/kitchen/board")).json.orders).toHaveLength(0);

    const event = { id: "evt_1", type: "payment_intent.succeeded", data: { object: { id: "pi_123", amount_received: 2064, currency: "cad", latest_charge: "ch_1" } } };
    expect((await signedWebhook(event)).status).toBe(200);
    expect((await signedWebhook(event)).status).toBe(200); // renvoi de Stripe : sans effet
    const o = await env.DB.prepare("SELECT status, payment_status FROM orders WHERE id = ?").bind(orderId).first<any>();
    expect(o).toEqual({ status: "payment_confirmed", payment_status: "paid" });
    const pay = await env.DB.prepare("SELECT fee_cents, status FROM payments WHERE provider_ref = 'pi_123'").first<any>();
    expect(pay).toEqual({ fee_cents: 87, status: "succeeded" });
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM notifications WHERE template = 'order_received' AND channel = 'email'").first<any>()).n).toBe(1);
    expect((await owner.get("/api/kitchen/board")).json.orders[0].column).toBe("new");

    // Remboursement partiel puis refus d'un montant supérieur au reste.
    const r1 = await owner.post(`/api/admin/orders/${orderId}/refund`, { amountCents: 1000, reason: "Produit manquant" });
    expect(r1.json.status).toBe("succeeded");
    const r2 = await owner.post(`/api/admin/orders/${orderId}/refund`, { amountCents: 2000, reason: "Erreur" });
    expect(r2.json.error.code).toBe("invalid_amount");
    expect((await env.DB.prepare("SELECT payment_status FROM orders WHERE id = ?").bind(orderId).first<any>()).payment_status).toBe("partially_refunded");
  });

  it("annule automatiquement une commande par carte jamais payée et libère le créneau", async () => {
    at("2027-03-15", "09:00");
    const owner = await setupOwner();
    const m = await seedMenu(owner);
    await openEveryDay(owner);
    await enablePayments(owner, { card: true, cashOnDelivery: false, payAtPickup: false });
    mockStripe();
    const placed = await new Client().post("/api/orders", { items: [{ productId: m.plateId, quantity: 1 }], fulfillment: "pickup", timing: "scheduled", scheduledDate: "2027-03-15", scheduledTime: "19:00", customer: CUSTOMER, paymentMethod: "card", idempotencyKey: key() });
    expect(placed.status).toBe(201);
    vi.setSystemTime(Date.now() + 31 * 60e3);
    expect((await runMinuteJobs(env)).expiredUnpaid).toBe(1);
    expect((await env.DB.prepare("SELECT reserved FROM delivery_slots").first<any>()).reserved).toBe(0);
  });
});

describe("réservations de table", () => {
  it("confirme automatiquement selon les tables, met en liste d'attente sinon, et permet l'annulation par lien", async () => {
    at("2027-03-15", "09:00");
    const owner = await setupOwner();
    await openEveryDay(owner);
    expect((await owner.post("/api/admin/reservations/tables", { label: "T1", seats: 4 })).status).toBe(201);
    const book = (name: string) => new Client().post("/api/reservations", { date: "2027-03-15", time: "19:00", partySize: 3, name, phone: "5145550100", email: `${name}@exemple.ca`, idempotencyKey: key() });
    const avail = await new Client().get("/api/reservations/availability?date=2027-03-15&partySize=3");
    expect(avail.json.times.find((t: any) => t.time === "19:00").available).toBe(true);
    const a = await book("ana");
    expect(a.json.reservation.status).toBe("confirmed");
    const b = await book("ben");
    expect(b.json.reservation.status).toBe("waitlist");
    expect((await new Client().get(`/api/reservations/manage/${a.json.token}`)).json.reservation.status).toBe("confirmed");
    expect((await new Client().post(`/api/reservations/manage/${a.json.token}/cancel`)).status).toBe(200);
    const day = await owner.get("/api/admin/reservations?date=2027-03-15");
    expect(day.json.reservations.map((r: any) => r.status).sort()).toEqual(["cancelled", "waitlist"]);
    // Rappel automatique 3 h avant pour les réservations confirmées.
    const c = await book("cleo");
    expect(c.json.reservation.status).toBe("confirmed");
    vi.setSystemTime(localToUtc("2027-03-15", "16:05")!);
    expect((await runMinuteJobs(env)).reservationReminders).toBe(1);
  });
});

describe("avis vérifiés", () => {
  it("n'accepte un avis qu'après une commande reçue, une seule fois, et le publie après modération", async () => {
    at("2027-03-15", "12:00");
    const owner = await setupOwner();
    const m = await seedMenu(owner);
    await openEveryDay(owner);
    await enablePayments(owner);
    const placed = await new Client().post("/api/orders", { items: [{ productId: m.plateId, quantity: 1 }], fulfillment: "pickup", timing: "asap", customer: CUSTOMER, paymentMethod: "pay_at_pickup", idempotencyKey: key() });
    const token = placed.json.trackingToken;
    const review = { trackingToken: token, rating: 5, comment: "Excellent poulet grec", items: [{ productId: m.plateId, rating: 5 }] };
    expect((await new Client().post("/api/reviews", review)).json.error.code).toBe("not_eligible");
    for (const s of ["accepted", "preparing", "ready", "picked_up"]) await owner.post(`/api/admin/orders/${placed.json.order.id}/status`, { status: s });
    const r = await new Client().post("/api/reviews", review);
    expect(r.status).toBe(201);
    expect((await new Client().post("/api/reviews", review)).json.error.code).toBe("already_reviewed");
    expect((await new Client().get("/api/reviews")).json.count).toBe(0);
    await owner.patch(`/api/admin/reviews/${r.json.id}`, { status: "published", reply: "Merci !" });
    const pub = await new Client().get("/api/reviews");
    expect(pub.json.reviews[0]).toMatchObject({ rating: 5, verified: 1, reply: "Merci !", authorName: "Sami" });
  });
});

describe("Sparta Rewards", () => {
  it("attribue les points une seule fois à la fin de la commande et permet l'échange contre un coupon personnel", async () => {
    at("2027-03-15", "12:00");
    const owner = await setupOwner();
    const m = await seedMenu(owner);
    await openEveryDay(owner);
    await enablePayments(owner);
    await owner.req("PUT", "/api/admin/settings/loyalty.rules", { enabled: true, pointsPerDollar: 10, welcomePoints: 50, birthdayPoints: 100, milestoneEvery: 0, milestonePoints: 0 });
    await owner.post("/api/admin/marketing/rewards", { name_fr: "5 $ de rabais", pointsCost: 200, kind: "fixed", value: 500 });
    const c = new Client();
    await c.post("/api/auth/register", { email: "fidele@exemple.ca", password: "FidelePoulet2026", firstName: "Lina", lastName: "F", birthday: "03-16" });
    await c.refreshCsrf();
    const placed = await c.post("/api/orders", { items: [{ productId: m.plateId, quantity: 1 }], fulfillment: "pickup", timing: "asap", customer: { ...CUSTOMER, email: "fidele@exemple.ca" }, paymentMethod: "pay_at_pickup", idempotencyKey: key() });
    for (const s of ["accepted", "preparing", "ready", "picked_up"]) await owner.post(`/api/admin/orders/${placed.json.order.id}/status`, { status: s });
    await runMinuteJobs(env);
    await runMinuteJobs(env);
    let me = await c.get("/api/loyalty/me");
    expect(me.json.account.balance).toBe(50 + 170); // bienvenue + 17 $ × 10
    vi.setSystemTime(localToUtc("2027-03-16", "08:00")!);
    await runDailyJobs(env);
    await runDailyJobs(env);
    me = await c.get("/api/loyalty/me");
    expect(me.json.account.balance).toBe(320);
    const rewards = await c.get("/api/loyalty/rewards");
    const redeem = await c.post(`/api/loyalty/redeem/${rewards.json.rewards[0].id}`);
    expect(redeem.status).toBe(201);
    me = await c.get("/api/loyalty/me");
    expect(me.json.account.balance).toBe(120);
    expect(me.json.coupons[0].code).toBe(redeem.json.code);
    expect((await c.post(`/api/loyalty/redeem/${rewards.json.rewards[0].id}`)).json.error.code).toBe("insufficient_points");
  });
});

describe("finances et tableau de bord", () => {
  it("calcule ventes nettes, taxes, dépenses et bénéfice estimé à partir des commandes réelles", async () => {
    at("2027-03-15", "12:00");
    const owner = await setupOwner();
    const m = await seedMenu(owner);
    await openEveryDay(owner);
    await enablePayments(owner);
    const placed = await new Client().post("/api/orders", { items: [{ productId: m.burgerId, quantity: 1, optionValueIds: [m.friesId] }], fulfillment: "pickup", timing: "asap", customer: CUSTOMER, paymentMethod: "pay_at_pickup", idempotencyKey: key() });
    for (const s of ["accepted", "preparing", "ready", "picked_up"]) await owner.post(`/api/admin/orders/${placed.json.order.id}/status`, { status: s });
    await owner.post("/api/admin/finance/expenses", { category: "rent", amountCents: 50000, incurredOn: "2027-03-01" });
    const s = (await owner.get("/api/admin/finance/summary?from=2027-03-01&to=2027-03-31")).json;
    expect(s.orders).toBe(1);
    expect(s.subtotal).toBe(1898);
    expect(s.tps).toBe(95);
    expect(s.tvq).toBe(189);
    expect(s.netSales).toBe(1898);
    expect(s.recipeCost).toBe(520);
    expect(s.estimatedProfit).toBe(1898 - 50000 - 520);
    const dash = (await owner.get("/api/admin/finance/dashboard")).json;
    expect(dash.sales.today).toBe(1898);
    expect(dash.topProducts[0].name).toBe("Burger double test");
    const csv = await owner.get("/api/admin/finance/report.csv?from=2027-03-01&to=2027-03-31");
    expect(String(csv.json)).toContain("Ventes nettes,18.98");
  });
});

describe("notifications", () => {
  it("n'envoie rien sans configuration (état « ignoré »), envoie via Resend une fois configuré, et relance en cas d'échec", async () => {
    const id = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO notifications (id, audience, channel, recipient, template, payload, status, created_at) VALUES (?, 'customer', 'email', 'a@exemple.ca', 'order_ready', ?, 'queued', ?)")
      .bind(id, JSON.stringify({ number: 1001, locale: "ar" }), Date.now()).run();
    expect(await sendNotification(env, id)).toBe("skipped");
    const id2 = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO notifications (id, audience, channel, recipient, template, payload, status, created_at) VALUES (?, 'customer', 'email', 'a@exemple.ca', 'order_ready', ?, 'queued', ?)")
      .bind(id2, JSON.stringify({ number: 1001, locale: "ar" }), Date.now()).run();
    let attempt = 0;
    let sentBody = "";
    globalThis.fetch = (async (_u: any, init?: RequestInit) => { attempt++; sentBody = String(init?.body); return attempt === 1 ? Response.json({ message: "panne" }, { status: 500 }) : Response.json({ id: "email_1" }); }) as typeof fetch;
    const configured = { ...env, RESEND_API_KEY: "re_test", EMAIL_FROM: "Sparta <test@sparta.test>" };
    expect(await sendNotification(configured, id2)).toBe("failed");
    expect(await sendNotification(configured, id2)).toBe("sent");
    expect(sentBody).toContain('dir=\\"rtl\\"');
    const logs = await env.DB.prepare("SELECT status FROM notification_logs WHERE notification_id = ? ORDER BY attempt").bind(id2).all<any>();
    expect(logs.results.map((l: any) => l.status)).toEqual(["failed", "sent"]);
  });
});

describe("assistant client", () => {
  it("répond à partir des données réelles et propose un transfert quand il ne sait pas", async () => {
    const owner = await setupOwner();
    await seedMenu(owner);
    const fees = await answer(env.DB, "Combien coûte la livraison ?", { userId: null });
    expect(fees.answer).toContain("6,99 $");
    const hours = await answer(env.DB, "Quels sont vos horaires ?", { userId: null });
    expect(hours.answer).toMatch(/pas encore été publiés/);
    const cal = await answer(env.DB, "Combien de calories dans le burger double ?", { userId: null });
    expect(cal.answer).toContain("750 kcal");
    const unknown = await answer(env.DB, "Quel est le prénom du chef ?", { userId: null });
    expect(unknown.handoff).toBe(true);
    // Désactivé par défaut : contrôlé par l'administration.
    expect((await new Client().post("/api/assistant/ask", { question: "horaires" })).json.error.code).toBe("assistant_disabled");
  });
});

describe("intégrations", () => {
  it("n'affiche jamais « opérationnel » sans test réussi", async () => {
    const owner = await setupOwner();
    const list = (await owner.get("/api/admin/integrations")).json.integrations;
    const byId = Object.fromEntries(list.map((i: any) => [i.id, i.status]));
    expect(byId.resend).toBe("not_configured");
    expect(byId.twilio).toBe("not_configured");
    expect(byId.stripe).toBe("configured");
    const d1 = await owner.post("/api/admin/integrations/d1/test");
    expect(d1.json.status).toBe("operational");
    globalThis.fetch = (async () => Response.json({ error: { message: "Invalid API Key" } }, { status: 401 })) as typeof fetch;
    const stripe = await owner.post("/api/admin/integrations/stripe/test");
    expect(stripe.json.status).toBe("error");
  });
});
