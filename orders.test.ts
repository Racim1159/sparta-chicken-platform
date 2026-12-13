import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeTotals } from "../src/services/pricing";
import { runMinuteJobs } from "../src/services/scheduler";
import { localToUtc, toLocal } from "../src/lib/time";
import { Client, createStaff, enablePayments, env, mockMaps, openEveryDay, seedMenu, setStorePosition, setupOwner } from "./helpers";

const TAX = { tpsRateMilliPct: 5000, tvqRateMilliPct: 9975, tpsNumber: "", tvqNumber: "", taxDeliveryFee: true, taxTips: false };
const CUSTOMER = { name: "Sami Haddad", email: "sami@exemple.ca", phone: "514-555-0199" };
const ADDRESS = { streetNumber: "1234", street: "Rue Test", city: "Montréal", postalCode: "H2X 1E6" };
const key = () => `test-${crypto.randomUUID()}`;

let restoreFetch: (() => void) | null = null;
afterEach(() => { vi.useRealTimers(); restoreFetch?.(); restoreFetch = null; });

function at(date: string, time: string) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(localToUtc(date, time)!);
}

describe("heure de Montréal et changements d'heure", () => {
  it("convertit correctement en heure normale et en heure avancée", () => {
    expect(new Date(localToUtc("2027-01-15", "19:00")!).toISOString()).toBe("2027-01-16T00:00:00.000Z"); // UTC−5
    expect(new Date(localToUtc("2027-07-15", "19:00")!).toISOString()).toBe("2027-07-15T23:00:00.000Z"); // UTC−4
  });
  it("rejette l'heure inexistante du passage à l'heure d'été et résout l'heure ambiguë d'automne", () => {
    expect(localToUtc("2027-03-14", "02:30")).toBeNull();
    const ambiguous = localToUtc("2027-11-07", "01:30")!;
    expect(toLocal(ambiguous).time).toBe("01:30");
    expect(new Date(ambiguous).toISOString()).toBe("2027-11-07T05:30:00.000Z"); // première occurrence (UTC−4)
  });
});

describe("taxes et totaux (calcul serveur)", () => {
  it("applique TPS 5 % et TVQ 9,975 % sur la base taxable, livraison incluse", () => {
    const line: any = { productId: "p", lineTotalCents: 2000, taxable: true, lineNutrition: { calories: 1000, protein_g: 50, carbs_g: 100, fat_g: 40, fiber_g: null, sodium_mg: null }, nutritionComplete: true };
    const t = computeTotals({ lines: [line], tax: TAX, deliveryFeeCents: 699, tipCents: 300 });
    expect(t.taxableBaseCents).toBe(2699);
    expect(t.tpsCents).toBe(135); // 134,95 → 135
    expect(t.tvqCents).toBe(269); // 269,22 → 269
    expect(t.totalCents).toBe(2000 + 699 + 300 + 135 + 269);
  });
  it("répartit une réduction en pourcentage uniquement sur les articles admissibles", () => {
    const a: any = { productId: "a", lineTotalCents: 1000, taxable: true, lineNutrition: {}, nutritionComplete: false };
    const b: any = { productId: "b", lineTotalCents: 3000, taxable: true, lineNutrition: {}, nutritionComplete: false };
    const coupon: any = { coupon: { kind: "percent", value: 1000 }, eligibleProductIds: new Set(["b"]) };
    const t = computeTotals({ lines: [a, b], tax: TAX, deliveryFeeCents: 0, tipCents: 0, coupon });
    expect(t.discountCents).toBe(300);
    expect(t.taxableBaseCents).toBe(3700);
  });
});

describe("menu, options et calories", () => {
  it("recalcule prix et calories selon les options, et refuse les choix invalides", async () => {
    at("2027-03-15", "12:00");
    const owner = await setupOwner();
    const m = await seedMenu(owner);
    await openEveryDay(owner);
    const c = new Client();
    const base = { fulfillment: "pickup", timing: "asap" };
    const q = await c.post("/api/quote", { ...base, items: [{ productId: m.burgerId, quantity: 2, optionValueIds: [m.friesId, m.drinkId] }] });
    expect(q.status).toBe(200);
    const line = q.json.lines[0];
    expect(line.unitPriceCents).toBe(1499 + 399 + 249);
    expect(line.unitNutrition.calories).toBe(750 + 380 + 140); // 1 270 kcal
    expect(q.json.totals.nutrition.calories).toBe(2540);
    expect(q.json.totals.nutritionComplete).toBe(true);
    expect(line.allergens.map((a: any) => a.id).sort()).toEqual(["milk", "wheat"]);

    const missing = await c.post("/api/quote", { ...base, items: [{ productId: m.burgerId, quantity: 1, optionValueIds: [] }] });
    expect(missing.json.error.code).toBe("option_required");
    const two = await c.post("/api/quote", { ...base, items: [{ productId: m.burgerId, quantity: 1, optionValueIds: [m.friesId, m.saladId] }] });
    expect(two.json.error.code).toBe("option_too_many");
    const tooMany = await c.post("/api/quote", { ...base, items: [{ productId: m.burgerId, quantity: 6, optionValueIds: [m.friesId] }] });
    expect(tooMany.json.error.code).toBe("quantity_limit");
    const foreign = await c.post("/api/quote", { ...base, items: [{ productId: m.plateId, quantity: 1, optionValueIds: [m.friesId] }] });
    expect(foreign.json.error.code).toBe("invalid_option");
    // Un produit sans valeurs nutritionnelles est signalé comme incomplet, jamais présenté comme 0 kcal.
    const plate = await c.post("/api/quote", { ...base, items: [{ productId: m.plateId, quantity: 1 }] });
    expect(plate.json.totals.nutritionComplete).toBe(false);
  });

  it("ignore tout prix envoyé par le navigateur", async () => {
    at("2027-03-15", "12:00");
    const owner = await setupOwner();
    const m = await seedMenu(owner);
    await openEveryDay(owner);
    await enablePayments(owner);
    const r = await new Client().post("/api/orders", {
      items: [{ productId: m.plateId, quantity: 1, priceCents: 1 }], totalCents: 1, fulfillment: "pickup", timing: "asap",
      customer: CUSTOMER, paymentMethod: "pay_at_pickup", idempotencyKey: key(),
    });
    expect(r.status).toBe(201);
    const o = await env.DB.prepare("SELECT subtotal_cents, total_cents FROM orders WHERE id = ?").bind(r.json.order.id).first<any>();
    expect(o.subtotal_cents).toBe(1795);
    expect(o.total_cents).toBe(1795 + 90 + 179);
  });

  it("le menu public vient de D1 et masque les produits indisponibles", async () => {
    const owner = await setupOwner();
    const m = await seedMenu(owner);
    expect((await new Client().get("/api/menu")).json.products).toHaveLength(2);
    await owner.patch(`/api/admin/menu/products/${m.plateId}`, { available: false });
    const menu = (await new Client().get("/api/menu")).json;
    expect(menu.products.map((p: any) => p.id)).toEqual([m.burgerId]);
    expect(menu.bestSellerIds).toEqual([]);
  });
});

describe("commande immédiate", () => {
  it("refuse de commander quand le restaurant est fermé ou sans horaires publiés", async () => {
    at("2027-03-15", "12:00");
    const owner = await setupOwner();
    const m = await seedMenu(owner);
    await enablePayments(owner);
    const body = { items: [{ productId: m.plateId, quantity: 1 }], fulfillment: "pickup", timing: "asap", customer: CUSTOMER, paymentMethod: "pay_at_pickup", idempotencyKey: key() };
    expect((await new Client().post("/api/orders", body)).json.error.code).toBe("hours_not_configured");
    await openEveryDay(owner);
    vi.setSystemTime(localToUtc("2027-03-15", "08:00")!);
    expect((await new Client().post("/api/orders", { ...body, idempotencyKey: key() })).json.error.code).toBe("closed");
  });

  it("une double soumission ne crée qu'une seule commande", async () => {
    at("2027-03-15", "12:00");
    const owner = await setupOwner();
    const m = await seedMenu(owner);
    await openEveryDay(owner);
    await enablePayments(owner);
    const body = { items: [{ productId: m.plateId, quantity: 1 }], fulfillment: "pickup", timing: "asap", customer: CUSTOMER, paymentMethod: "pay_at_pickup", idempotencyKey: key() };
    const c = new Client();
    const [a, b] = await Promise.all([c.post("/api/orders", body), c.post("/api/orders", body)]);
    expect(a.json.order.id).toBe(b.json.order.id);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM orders").first<any>()).n).toBe(1);
  });

  it("empêche une vente impossible (stock) et remet le stock à l'annulation", async () => {
    at("2027-03-15", "12:00");
    const owner = await setupOwner();
    const m = await seedMenu(owner);
    await openEveryDay(owner);
    await enablePayments(owner);
    const ing = await owner.post("/api/admin/inventory/ingredients", { name: "Pain brioché", unit: "unit", unitCostMicros: 450000, minThreshold: 5 });
    await owner.post("/api/admin/inventory/movements", { ingredientId: ing.json.id, kind: "in", quantity: 3 });
    await owner.req("PUT", "/api/admin/inventory/recipes", { productId: m.plateId, lines: [{ ingredientId: ing.json.id, quantity: 2 }] });
    const order = (qty: number) => new Client().post("/api/orders", { items: [{ productId: m.plateId, quantity: qty }], fulfillment: "pickup", timing: "asap", customer: CUSTOMER, paymentMethod: "pay_at_pickup", idempotencyKey: key() });
    expect((await order(2)).json.error.code).toBe("out_of_stock");
    const ok = await order(1);
    expect(ok.status).toBe(201);
    const stock = async () => (await env.DB.prepare("SELECT quantity FROM inventory WHERE ingredient_id = ?").bind(ing.json.id).first<any>()).quantity;
    expect(await stock()).toBe(1);
    expect((await order(1)).json.error.code).toBe("out_of_stock");
    expect((await owner.post(`/api/admin/orders/${ok.json.order.id}/status`, { status: "cancelled", note: "Client absent" })).status).toBe(200);
    expect(await stock()).toBe(3);
    // Le coût de revient a été recalculé depuis la recette : 2 × 0,45 $.
    expect((await env.DB.prepare("SELECT cost_cents FROM products WHERE id = ?").bind(m.plateId).first<any>()).cost_cents).toBe(90);
  });
});

describe("SCÉNARIO PRIORITAIRE : commande à 9 h pour une livraison à 19 h", () => {
  it("enregistre, confirme, réserve le créneau, l'affiche au propriétaire, l'envoie en cuisine au bon moment et l'attribue à un livreur", async () => {
    at("2027-03-15", "09:00");
    const owner = await setupOwner();
    const m = await seedMenu(owner);
    await openEveryDay(owner);
    await enablePayments(owner);
    await setStorePosition();
    const kitchen = await createStaff(owner, "kitchen", "cuisine@sparta.test");
    const driver = await createStaff(owner, "driver", "livreur@sparta.test");
    restoreFetch = mockMaps();

    // 9 h 00 : le client consulte les créneaux de livraison du soir.
    const customer = new Client();
    const days = await customer.get("/api/slots?fulfillment=delivery");
    expect(days.json.days[0]).toMatchObject({ date: "2027-03-15" });
    const slots = await customer.get("/api/slots?fulfillment=delivery&date=2027-03-15");
    expect(slots.json.slots.map((s: any) => s.time)).toContain("19:00");

    const items = [{ productId: m.burgerId, quantity: 2, optionValueIds: [m.friesId, m.drinkId] }];
    const placed = await customer.post("/api/orders", {
      items, fulfillment: "delivery", timing: "scheduled", scheduledDate: "2027-03-15", scheduledTime: "19:00", address: ADDRESS,
      customer: CUSTOMER, paymentMethod: "cash_on_delivery", idempotencyKey: key(),
    });
    expect(placed.status).toBe(201);
    const orderId = placed.json.order.id;
    expect(placed.json.order.number).toBe(1001);

    // Enregistrée et confirmée immédiatement.
    const order = await env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(orderId).first<any>();
    expect(order.status).toBe("received");
    expect(order.timing).toBe("scheduled");
    expect(order.promised_at).toBe(localToUtc("2027-03-15", "19:00"));
    expect(order.delivery_fee_cents).toBe(699);
    const confirmation = await env.DB.prepare("SELECT recipient FROM notifications WHERE template = 'order_received' AND channel = 'email'").first<any>();
    expect(confirmation.recipient).toBe(CUSTOMER.email);

    // Capacité réservée dans le bon créneau.
    const slot = await env.DB.prepare("SELECT reserved FROM delivery_slots WHERE local_date = '2027-03-15' AND local_time = '19:00' AND fulfillment = 'delivery'").first<any>();
    expect(slot.reserved).toBe(1);

    // Envoi en cuisine calculé : 19:00 − (15 min préparation + 12 min trajet + 5 min remise + 10 min marge) = 18:18.
    const sched = await env.DB.prepare("SELECT * FROM scheduled_orders WHERE order_id = ?").bind(orderId).first<any>();
    expect(toLocal(sched.release_at).time).toBe("18:18");
    expect(sched.released_at).toBeNull();

    // Visible par le propriétaire dans les commandes programmées, et pas comme une commande à préparer immédiatement.
    const list = await owner.get("/api/admin/orders/scheduled");
    expect(list.json.orders.map((o: any) => o.id)).toContain(orderId);
    let board = await kitchen.get("/api/kitchen/board");
    expect(board.json.orders.find((o: any) => o.id === orderId).column).toBe("scheduled");

    // 12 h : la tâche programmée ne l'envoie pas encore en cuisine.
    vi.setSystemTime(localToUtc("2027-03-15", "12:00")!);
    expect((await runMinuteJobs(env)).released).toBe(0);
    // 18 h : rappel client (60 min avant).
    vi.setSystemTime(localToUtc("2027-03-15", "18:00")!);
    expect((await runMinuteJobs(env)).reminders).toBe(1);
    // 18 h 18 : envoyée en cuisine, livraison ouverte aux livreurs.
    vi.setSystemTime(localToUtc("2027-03-15", "18:18")!);
    expect((await runMinuteJobs(env)).released).toBe(1);
    expect((await runMinuteJobs(env)).released).toBe(0); // jamais deux fois
    board = await kitchen.get("/api/kitchen/board");
    const card = board.json.orders.find((o: any) => o.id === orderId);
    expect(card.column).toBe("new");
    expect(card.items[0].options).toContain("Accompagnement : Frites");
    expect(card.items[0].allergens.sort()).toEqual(["milk", "wheat"]);

    // La cuisine prépare.
    for (const status of ["accepted", "preparing", "ready"]) {
      expect((await kitchen.post(`/api/kitchen/orders/${orderId}/status`, { status })).status).toBe(200);
    }
    // Le livreur prend la livraison, la récupère, part, livre et encaisse.
    const dl = await driver.get("/api/driver/deliveries");
    const open = dl.json.open.find((d: any) => d.number === 1001);
    expect(open).toBeTruthy();
    expect(open.customerPhone).toBeUndefined(); // pas de données client avant attribution
    expect((await driver.post(`/api/driver/deliveries/${open.id}/claim`)).status).toBe(200);
    for (const status of ["picked_up", "en_route", "delivered"]) {
      expect((await driver.post(`/api/driver/deliveries/${open.id}/status`, { status })).status).toBe(200);
    }
    expect((await driver.post(`/api/driver/deliveries/${open.id}/cash-collected`)).status).toBe(200);

    // Suivi client : toutes les étapes, sans position GPS inventée.
    const track = await new Client().get(`/api/track/${placed.json.trackingToken}`);
    expect(track.json.order.status).toBe("delivered");
    expect(track.json.events.map((e: any) => e.status)).toEqual(["received", "accepted", "preparing", "ready", "driver_assigned", "picked_up", "en_route", "delivered"]);
    expect(track.json.driverLocation).toBeNull();
    expect(track.json.order.paymentStatus).toBe("paid");

    // 20 min plus tard : terminée automatiquement.
    vi.setSystemTime(Date.now() + 21 * 60e3);
    expect((await runMinuteJobs(env)).completed).toBe(1);
  });

  it("refuse un créneau déjà complet", async () => {
    at("2027-03-15", "09:00");
    const owner = await setupOwner();
    const m = await seedMenu(owner);
    await openEveryDay(owner);
    await enablePayments(owner);
    const rules = JSON.parse((await env.DB.prepare("SELECT value FROM store_settings WHERE key = 'ordering.rules'").first<any>()).value);
    await owner.req("PUT", "/api/admin/settings/ordering.rules", { ...rules, slotCapacityPickup: 1 });
    const body = () => ({ items: [{ productId: m.plateId, quantity: 1 }], fulfillment: "pickup", timing: "scheduled", scheduledDate: "2027-03-15", scheduledTime: "19:00", customer: CUSTOMER, paymentMethod: "pay_at_pickup", idempotencyKey: key() });
    expect((await new Client().post("/api/orders", body())).status).toBe(201);
    const full = await new Client().post("/api/orders", body());
    expect(full.json.error.code).toBe("slot_unavailable");
    const slots = await new Client().get("/api/slots?fulfillment=pickup&date=2027-03-15");
    expect(slots.json.slots.map((s: any) => s.time)).not.toContain("19:00");
  });

  it("refuse une adresse hors zone et propose le ramassage", async () => {
    at("2027-03-15", "12:00");
    const owner = await setupOwner();
    const m = await seedMenu(owner);
    await openEveryDay(owner);
    await enablePayments(owner);
    await setStorePosition();
    restoreFetch = mockMaps({ lat: 45.9, lng: -73.2 }); // ~50 km
    const r = await new Client().post("/api/quote", { items: [{ productId: m.plateId, quantity: 1 }], fulfillment: "delivery", timing: "asap", address: ADDRESS });
    expect(r.json.error.code).toBe("out_of_zone");
    expect(r.json.error.message).toMatch(/ramassage/);
  });
});

describe("sécurité des commandes", () => {
  it("un client ne voit pas la commande d'un autre ; un livreur ne voit que ses livraisons", async () => {
    at("2027-03-15", "12:00");
    const owner = await setupOwner();
    const m = await seedMenu(owner);
    await openEveryDay(owner);
    await enablePayments(owner);
    const alice = new Client();
    await alice.post("/api/auth/register", { email: "alice@exemple.ca", password: "AlicePoulet2026", firstName: "Alice", lastName: "A" });
    await alice.refreshCsrf();
    const placed = await alice.post("/api/orders", { items: [{ productId: m.plateId, quantity: 1 }], fulfillment: "pickup", timing: "asap", customer: { ...CUSTOMER, email: "alice@exemple.ca" }, paymentMethod: "pay_at_pickup", idempotencyKey: key() });
    expect((await alice.get(`/api/me/orders/${placed.json.order.id}`)).status).toBe(200);
    const bob = new Client();
    await bob.post("/api/auth/register", { email: "bob@exemple.ca", password: "BobPoulet20266", firstName: "Bob", lastName: "B" });
    await bob.refreshCsrf();
    expect((await bob.get(`/api/me/orders/${placed.json.order.id}`)).status).toBe(404);
    expect((await bob.get("/api/admin/orders")).status).toBe(403);
    const driver = await createStaff(owner, "driver", "livreur@sparta.test");
    expect((await driver.get("/api/admin/orders")).status).toBe(403);
    expect((await driver.get("/api/admin/finance/summary")).status).toBe(403);
    expect((await driver.get("/api/kitchen/board")).status).toBe(403);
    expect((await new Client().get("/api/track/jeton-invente")).status).toBe(404);
  });

  it("les transitions de statut invalides sont refusées", async () => {
    at("2027-03-15", "12:00");
    const owner = await setupOwner();
    const m = await seedMenu(owner);
    await openEveryDay(owner);
    await enablePayments(owner);
    const placed = await new Client().post("/api/orders", { items: [{ productId: m.plateId, quantity: 1 }], fulfillment: "pickup", timing: "asap", customer: CUSTOMER, paymentMethod: "pay_at_pickup", idempotencyKey: key() });
    const r = await owner.post(`/api/admin/orders/${placed.json.order.id}/status`, { status: "ready" });
    expect(r.json.error.code).toBe("invalid_transition");
    expect((await owner.post(`/api/admin/orders/${placed.json.order.id}/status`, { status: "rejected" })).json.error.code).toBe("reason_required");
  });
});

beforeEach(() => { /* isolation assurée par test/apply-migrations.ts */ });
