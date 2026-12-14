import { describe, expect, it } from "vitest";
import { hashPassword, passwordProblems, verifyPassword } from "../src/auth/password";
import { BASE, Client, createStaff, env, login, OWNER, setupOwner } from "./helpers";

const CUSTOMER = { email: "client@exemple.ca", password: "PouletGrec2026", firstName: "Sami", lastName: "Haddad", phone: "514 555-0199" };

describe("hachage des mots de passe", () => {
  it("vérifie le bon mot de passe et refuse le mauvais", async () => {
    const h = await hashPassword("Correct-Horse-42");
    expect(h.startsWith("pbkdf2-sha256$100000$")).toBe(true);
    expect(await verifyPassword("Correct-Horse-42", h)).toBe(true);
    expect(await verifyPassword("correct-horse-42", h)).toBe(false);
    expect(await verifyPassword("x", null)).toBe(false);
  });
  it("applique la politique de mot de passe", () => {
    expect(passwordProblems("court1")).toMatch(/10 caractères/);
    expect(passwordProblems("sanschiffreici")).toMatch(/chiffre/);
    expect(passwordProblems("Valide2026ok")).toBeNull();
  });
});

describe("schéma et données de référence", () => {
  it("contient les rôles, permissions et paramètres commerciaux fournis", async () => {
    const roles = await env.DB.prepare("SELECT id FROM roles ORDER BY rank DESC").all<{ id: string }>();
    expect(roles.results.map((r) => r.id)).toEqual(["owner", "admin", "manager", "delivery_manager", "staff", "kitchen", "driver"]);
    const delivery = await env.DB.prepare("SELECT value FROM store_settings WHERE key = 'delivery.rules'").first<{ value: string }>();
    expect(JSON.parse(delivery!.value)).toMatchObject({ radiusM: 15000, feeCents: 699 });
    const driverPerms = await env.DB.prepare("SELECT permission_id FROM role_permissions WHERE role_id = 'driver'").all<{ permission_id: string }>();
    expect(driverPerms.results.map((p) => p.permission_id)).toEqual(["delivery.drive"]);
  });
  it("ne contient aucun produit ni avis inventé", async () => {
    const p = await env.DB.prepare("SELECT COUNT(*) AS n FROM products").first<{ n: number }>();
    const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM reviews").first<{ n: number }>();
    expect(p!.n).toBe(0);
    expect(r!.n).toBe(0);
  });
});

describe("installation du propriétaire", () => {
  it("exige le jeton d'installation et ne fonctionne qu'une fois", async () => {
    const c = new Client();
    expect((await c.get("/api/setup/status")).json.needsSetup).toBe(true);
    const bad = await c.post("/api/setup/owner", { setupToken: "mauvais", ...OWNER });
    expect(bad.status).toBe(403);
    await setupOwner();
    expect((await c.get("/api/setup/status")).json.needsSetup).toBe(false);
    const again = await c.post("/api/setup/owner", { setupToken: "test-setup-token-0123456789", ...OWNER, email: "autre@sparta.test" });
    expect(again.status).toBe(409);
  });

  it("récupère l'accès du propriétaire avec le jeton, et seulement avec lui", async () => {
    const owner = await setupOwner();
    const c = new Client();
    const bad = await c.post("/api/setup/recover", { setupToken: "mauvais", email: "nouveau@sparta.test", password: "NouveauProprio2026" });
    expect(bad.status).toBe(403);
    const ok = await c.post("/api/setup/recover", { setupToken: "test-setup-token-0123456789", email: "nouveau@sparta.test", password: "NouveauProprio2026" });
    expect(ok.status).toBe(200);
    // L'ancienne session est fermée, l'ancien mot de passe ne marche plus, le nouveau oui.
    expect((await owner.get("/api/auth/me")).json.user).toBeFalsy();
    expect((await new Client().post("/api/auth/login", { email: OWNER.email, password: OWNER.password })).status).toBe(401);
    const fresh = await login(new Client(), "nouveau@sparta.test", "NouveauProprio2026");
    expect((await fresh.get("/api/auth/me")).json.user.role).toBe("owner");
  });
});

describe("compte client", () => {
  it("inscription, session, profil, déconnexion, reconnexion", async () => {
    const c = new Client();
    const reg = await c.post("/api/auth/register", CUSTOMER);
    expect(reg.status).toBe(201);
    expect(c.cookie).toMatch(/^sc_session=/);
    await c.refreshCsrf();
    const me = await c.get("/api/auth/me");
    expect(me.json.user).toMatchObject({ email: CUSTOMER.email, kind: "customer", permissions: [] });

    const prof = await c.get("/api/account/profile");
    expect(prof.json.profile.phone).toBe("+15145550199");

    const dup = await new Client().post("/api/auth/register", CUSTOMER);
    expect(dup.status).toBe(409);

    await c.post("/api/auth/logout");
    expect((await c.get("/api/auth/me")).json.user).toBeNull();

    const wrong = await new Client().post("/api/auth/login", { email: CUSTOMER.email, password: "Mauvais2026xx" });
    expect(wrong.status).toBe(401);
    await login(c, CUSTOMER.email.toUpperCase(), CUSTOMER.password);
    expect((await c.get("/api/auth/me")).json.user.email).toBe(CUSTOMER.email);
  });

  it("refuse un mot de passe faible et des données invalides", async () => {
    const c = new Client();
    expect((await c.post("/api/auth/register", { ...CUSTOMER, password: "faible" })).status).toBe(400);
    const r = await c.post("/api/auth/register", { ...CUSTOMER, email: "pas-un-courriel" });
    expect(r.status).toBe(400);
    expect(r.json.error.code).toBe("validation_error");
  });

  it("gère les adresses enregistrées et isole les clients entre eux", async () => {
    const a = new Client();
    await a.post("/api/auth/register", CUSTOMER);
    await a.refreshCsrf();
    const add = await a.post("/api/account/addresses", { streetNumber: "405", street: "rue Sherbrooke Est", city: "Montréal", postalCode: "h2x1e6", isDefault: true });
    expect(add.status).toBe(201);
    const list = await a.get("/api/account/addresses");
    expect(list.json.addresses[0].postalCode).toBe("H2X 1E6");

    const b = new Client();
    await b.post("/api/auth/register", { ...CUSTOMER, email: "autre@exemple.ca" });
    await b.refreshCsrf();
    expect((await b.get("/api/account/addresses")).json.addresses).toHaveLength(0);
    expect((await b.delete(`/api/account/addresses/${add.json.id}`)).status).toBe(404);
  });

  it("réinitialisation du mot de passe : jeton à usage unique, sans révéler l'existence du compte", async () => {
    const c = new Client();
    await c.post("/api/auth/register", CUSTOMER);
    const anon = new Client();
    const r1 = await anon.post("/api/auth/password/forgot", { email: CUSTOMER.email });
    const r2 = await anon.post("/api/auth/password/forgot", { email: "inconnu@exemple.ca" });
    expect(r1.json).toEqual(r2.json);
    const ntf = await env.DB.prepare("SELECT template, recipient, payload FROM notifications WHERE template = 'password_reset'").first<{ payload: string; recipient: string }>();
    expect(ntf!.recipient).toBe(CUSTOMER.email);
    const token = new URL(JSON.parse(ntf!.payload).url).searchParams.get("token")!;

    const ok = await anon.post("/api/auth/password/reset", { token, password: "NouveauMdp2027" });
    expect(ok.status).toBe(200);
    const reuse = await anon.post("/api/auth/password/reset", { token, password: "EncoreAutre2027" });
    expect(reuse.status).toBe(400);
    // L'ancienne session est révoquée, le nouveau mot de passe fonctionne.
    expect((await c.get("/api/auth/me")).json.user).toBeNull();
    await login(new Client(), CUSTOMER.email, "NouveauMdp2027");
  });
});

describe("sécurité des requêtes", () => {
  it("refuse les requêtes modifiantes d'une autre origine", async () => {
    const c = new Client();
    const r = await c.post("/api/auth/register", CUSTOMER, { Origin: "https://attaquant.example" });
    expect(r.status).toBe(403);
  });

  it("refuse une requête connectée sans jeton CSRF", async () => {
    const c = new Client();
    await c.post("/api/auth/register", CUSTOMER);
    // Pas de refreshCsrf : le jeton n'est pas envoyé.
    const r = await c.patch("/api/account/profile", { firstName: "Pirate" });
    expect(r.status).toBe(403);
  });

  it("limite les tentatives de connexion", async () => {
    const c = new Client();
    let last = 0;
    for (let i = 0; i < 10; i++) last = (await c.post("/api/auth/login", { email: "cible@exemple.ca", password: "Essai12345678" })).status;
    expect(last).toBe(429);
  });

  it("pose un cookie HttpOnly SameSite=Lax", async () => {
    const res = await new Client().post("/api/auth/register", CUSTOMER);
    const sc = String(res.headers.get("Set-Cookie"));
    expect(sc).toMatch(/HttpOnly/i);
    expect(sc).toMatch(/SameSite=Lax/i);
  });
});

describe("permissions par rôle", () => {
  it("le propriétaire crée du personnel ; un livreur n'accède pas à l'administration", async () => {
    const owner = await setupOwner();
    const driver = await createStaff(owner, "driver", "livreur@sparta.test");
    const me = await driver.get("/api/auth/me");
    expect(me.json.user.permissions).toEqual(["delivery.drive"]);
    expect((await driver.get("/api/admin/staff")).status).toBe(403);
    expect((await new Client().get("/api/admin/staff")).status).toBe(401);
    const list = await owner.get("/api/admin/staff");
    expect(list.json.staff).toHaveLength(2);
  });

  it("un responsable ne peut pas créer un administrateur ni gérer le propriétaire", async () => {
    const owner = await setupOwner();
    const admin = await createStaff(owner, "admin", "admin@sparta.test");
    const r = await admin.post("/api/admin/staff", { email: "x@sparta.test", password: "MotDePasse2026x", firstName: "X", lastName: "Y", role: "admin" });
    expect(r.status).toBe(403);
    const ok = await admin.post("/api/admin/staff", { email: "cuisine@sparta.test", password: "MotDePasse2026x", firstName: "C", lastName: "K", role: "kitchen" });
    expect(ok.status).toBe(201);
    const ownerRow = await env.DB.prepare("SELECT user_id FROM staff WHERE role_id = 'owner'").first<{ user_id: string }>();
    expect((await admin.patch(`/api/admin/staff/${ownerRow!.user_id}`, { active: false })).status).toBe(403);
  });

  it("désactiver un employé révoque immédiatement ses sessions", async () => {
    const owner = await setupOwner();
    const kitchen = await createStaff(owner, "kitchen", "cuisine@sparta.test");
    const id = (await kitchen.get("/api/auth/me")).json.user.id;
    expect((await owner.patch(`/api/admin/staff/${id}`, { active: false })).status).toBe(200);
    expect((await kitchen.get("/api/auth/me")).json.user).toBeNull();
    const audit = await env.DB.prepare("SELECT action FROM audit_logs WHERE action = 'staff.update'").first();
    expect(audit).not.toBeNull();
  });
});

it("santé : D1 répond", async () => {
  const r = await new Client().get("/api/health");
  expect(r.status).toBe(200);
  expect(r.json.d1).toBe("ok");
  expect(BASE).toBe("https://sparta.test");
});
