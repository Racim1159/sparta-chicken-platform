import { exports, env } from "cloudflare:workers";

export const BASE = "https://sparta.test";

/** Client HTTP de test qui conserve le cookie de session et le jeton CSRF, comme un navigateur. */
export class Client {
  cookie = "";
  csrf = "";

  async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const h: Record<string, string> = { ...headers };
    if (body !== undefined) h["Content-Type"] = "application/json";
    if (method !== "GET") h["Origin"] ??= BASE;
    if (this.cookie) h["Cookie"] = this.cookie;
    if (this.csrf && method !== "GET") h["X-CSRF-Token"] ??= this.csrf;
    const res = await (exports as unknown as { default: Fetcher }).default.fetch(`${BASE}${path}`, {
      method, headers: h, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = res.headers.get("Set-Cookie");
    if (setCookie) {
      const m = /sc_session=([^;]*)/.exec(setCookie);
      if (m) this.cookie = m[1] ? `sc_session=${m[1]}` : "";
    }
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, json, headers: res.headers };
  }
  get(path: string) { return this.req("GET", path); }
  post(path: string, body?: unknown, headers?: Record<string, string>) { return this.req("POST", path, body ?? {}, headers); }
  patch(path: string, body?: unknown) { return this.req("PATCH", path, body ?? {}); }
  delete(path: string) { return this.req("DELETE", path); }

  async refreshCsrf() {
    const r = await this.get("/api/auth/me");
    this.csrf = r.json.csrfToken ?? "";
    return r;
  }
}

export const OWNER = { email: "proprio@sparta.test", password: "Proprietaire2026", firstName: "Nora", lastName: "Sparta" };

export async function setupOwner(): Promise<Client> {
  const c = new Client();
  const r = await c.post("/api/setup/owner", { setupToken: "test-setup-token-0123456789", ...OWNER });
  if (r.status !== 201) throw new Error(`setup failed ${r.status} ${JSON.stringify(r.json)}`);
  await login(c, OWNER.email, OWNER.password);
  return c;
}

export async function login(c: Client, email: string, password: string) {
  const r = await c.post("/api/auth/login", { email, password });
  if (r.status !== 200) throw new Error(`login failed ${r.status} ${JSON.stringify(r.json)}`);
  await c.refreshCsrf();
  return c;
}

export async function createStaff(owner: Client, role: string, email: string): Promise<Client> {
  const password = "MotDePasse2026x";
  const r = await owner.post("/api/admin/staff", { email, password, firstName: "Test", lastName: role, role });
  if (r.status !== 201) throw new Error(`staff create failed ${r.status} ${JSON.stringify(r.json)}`);
  return login(new Client(), email, password);
}

export { env };

/** Catalogue de test créé via l'API d'administration, comme le ferait le propriétaire. */
export async function seedMenu(owner: Client) {
  const menu = await owner.get("/api/admin/menu");
  const cat = menu.json.categories.find((c: any) => c.slug === "burgers-doubles");
  const burger = await owner.post("/api/admin/menu/products", {
    category_id: cat.id, slug: "burger-double-test", name_fr: "Burger double test", price_cents: 1499, cost_cents: 520, prep_minutes: 15, max_quantity: 5,
    nutrition: { calories: 750, protein_g: 42, carbs_g: 55, fat_g: 38, is_estimate: false, validated: true },
    allergens: [{ id: "wheat", level: "contains" }, { id: "milk", level: "contains" }],
  });
  if (burger.status !== 201) throw new Error(JSON.stringify(burger.json));
  const sideOpt = await owner.post(`/api/admin/menu/products/${burger.json.id}/options`, { kind: "side", name_fr: "Accompagnement", min_select: 1, max_select: 1 });
  const fries = await owner.post(`/api/admin/menu/options/${sideOpt.json.id}/values`, { name_fr: "Frites", price_delta_cents: 399, nutrition: { calories: 380, protein_g: 4, carbs_g: 48, fat_g: 19 } });
  const salad = await owner.post(`/api/admin/menu/options/${sideOpt.json.id}/values`, { name_fr: "Salade", price_delta_cents: 299, nutrition: { calories: 90, protein_g: 2, carbs_g: 8, fat_g: 6 } });
  const drinkOpt = await owner.post(`/api/admin/menu/products/${burger.json.id}/options`, { kind: "drink", name_fr: "Boisson", min_select: 0, max_select: 1 });
  const drink = await owner.post(`/api/admin/menu/options/${drinkOpt.json.id}/values`, { name_fr: "Boisson gazeuse", price_delta_cents: 249, nutrition: { calories: 140, protein_g: 0, carbs_g: 39, fat_g: 0 } });
  const cat2 = menu.json.categories.find((c: any) => c.slug === "poulet-grec");
  const plate = await owner.post("/api/admin/menu/products", { category_id: cat2.id, slug: "assiette-grecque", name_fr: "Assiette grecque", price_cents: 1795, prep_minutes: 20 });
  return { burgerId: burger.json.id, friesId: fries.json.id, saladId: salad.json.id, drinkId: drink.json.id, sideOptionId: sideOpt.json.id, plateId: plate.json.id };
}

/** Horaires : tous les jours 11 h – 23 h (restaurant, ramassage, livraison). */
export async function openEveryDay(owner: Client, opens = "11:00", closes = "23:00") {
  const hours = Array.from({ length: 7 }, (_, weekday) => ({ weekday, opens, closes }));
  const r = await owner.req("PUT", "/api/admin/settings/hours/restaurant", hours);
  if (r.status !== 200) throw new Error(JSON.stringify(r.json));
}

export async function enablePayments(owner: Client, methods = { card: false, cashOnDelivery: true, payAtPickup: true }) {
  const r = await owner.req("PUT", "/api/admin/settings/payments.methods", methods);
  if (r.status !== 200) throw new Error(JSON.stringify(r.json));
}

/** Position du restaurant (normalement obtenue par géocodage depuis l'administration). */
export async function setStorePosition() {
  const row = await env.DB.prepare("SELECT value FROM store_settings WHERE key = 'store.address'").first<{ value: string }>();
  const v = JSON.parse(row!.value);
  await env.DB.prepare("UPDATE store_settings SET value = ? WHERE key = 'store.address'").bind(JSON.stringify({ ...v, lat: 45.5159, lng: -73.5655 })).run();
}

/** Simule les réponses Google (géocodage + itinéraire) pour une adresse à ~3 km. */
export function mockMaps(point = { lat: 45.5405, lng: -73.5980 }, durationS = 720, distanceM = 3900) {
  const real = globalThis.fetch;
  const spy = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith("https://maps.googleapis.com/maps/api/geocode/json")) {
      return Response.json({ status: "OK", results: [{ formatted_address: "1234 Rue Test, Montréal, QC", geometry: { location: point, location_type: "ROOFTOP" }, address_components: [{ types: ["postal_code"], long_name: "H2X 1E6" }] }] });
    }
    if (url.startsWith("https://routes.googleapis.com/")) return Response.json({ routes: [{ distanceMeters: distanceM, duration: `${durationS}s` }] });
    return real(input as any, init);
  };
  globalThis.fetch = spy as typeof fetch;
  return () => { globalThis.fetch = real; };
}
