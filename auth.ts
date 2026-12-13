import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { hashPassword, passwordProblems, verifyPassword } from "../auth/password";
import { createSession, destroySession, revokeAllSessions } from "../auth/session";
import { requireAuth } from "../auth/middleware";
import { audit } from "../lib/audit";
import { newId, randomToken, sha256Hex } from "../lib/crypto";
import { first, run } from "../lib/db";
import { badRequest, conflict, unauthorized } from "../lib/errors";
import { clientIp, rateLimit } from "../lib/ratelimit";
import { verifyTurnstile } from "../lib/turnstile";
import * as v from "../lib/validation";
import { enqueueNotification } from "../services/notifications";
import { grantPoints } from "../services/loyalty";
import { getSetting } from "../lib/settings";

const RESET_TTL_MS = 60 * 60 * 1000;

const registerSchema = z.object({
  email: v.email,
  password: z.string(),
  firstName: v.name,
  lastName: v.name,
  phone: v.phone.optional(),
  locale: v.locale.default("fr"),
  birthday: z.string().regex(/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/).optional(),
  marketingEmail: z.boolean().default(false),
  marketingSms: z.boolean().default(false),
  turnstileToken: z.string().optional(),
});

const loginSchema = z.object({ email: v.email, password: z.string().min(1).max(200), turnstileToken: z.string().optional() });

export function publicUser(u: { id: string; email: string; firstName: string; lastName: string; kind: string; locale: string; roleId: string | null; permissions: Set<string> }) {
  return {
    id: u.id, email: u.email, firstName: u.firstName, lastName: u.lastName, kind: u.kind, locale: u.locale,
    role: u.roleId, permissions: [...u.permissions].sort(),
  };
}

export const authRoutes = new Hono<AppEnv>()
  .post("/register", async (c) => {
    const ip = clientIp(c.req.raw);
    await rateLimit(c.env.DB, `register:${ip}`, 10, 3600);
    const body = registerSchema.parse(await c.req.json());
    await verifyTurnstile(c.env, body.turnstileToken, ip);
    const problem = passwordProblems(body.password);
    if (problem) throw badRequest("weak_password", problem);

    const existing = await first(c.env.DB, "SELECT id FROM users WHERE email = ?", body.email);
    if (existing) throw conflict("email_taken", "Un compte existe déjà avec ce courriel. Connectez-vous ou réinitialisez votre mot de passe.");

    const id = newId("usr");
    const now = Date.now();
    const hash = await hashPassword(body.password);
    const consentAt = body.marketingEmail || body.marketingSms ? now : null;
    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO users (id, email, password_hash, first_name, last_name, phone, locale, kind, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'customer', ?, ?)`,
      ).bind(id, body.email, hash, body.firstName, body.lastName, body.phone ? v.toE164(body.phone) : null, body.locale, now, now),
      c.env.DB.prepare(
        `INSERT INTO customers (user_id, birthday, marketing_email_consent, marketing_sms_consent, consent_updated_at) VALUES (?, ?, ?, ?, ?)`,
      ).bind(id, body.birthday ?? null, body.marketingEmail ? 1 : 0, body.marketingSms ? 1 : 0, consentAt),
      c.env.DB.prepare("INSERT INTO loyalty_accounts (user_id, updated_at) VALUES (?, ?)").bind(id, now),
    ]);
    await audit(c.env.DB, { actorId: id, action: "customer.register", entity: "user", entityId: id, ip });
    const loyalty = await getSetting(c.env.DB, "loyalty.rules");
    if (loyalty.enabled && loyalty.welcomePoints > 0) await grantPoints(c.env, id, "welcome", loyalty.welcomePoints, "welcome", "Bienvenue chez Sparta Rewards");
    const { csrfToken } = await createSession(c, id, "customer");
    return c.json({ user: { id, email: body.email, firstName: body.firstName, lastName: body.lastName, kind: "customer", locale: body.locale, role: null, permissions: [] }, csrfToken }, 201);
  })

  .post("/login", async (c) => {
    const ip = clientIp(c.req.raw);
    const body = loginSchema.parse(await c.req.json());
    // Limites : par IP et par compte, pour freiner les attaques par force brute.
    await rateLimit(c.env.DB, `login-ip:${ip}`, 30, 900);
    await rateLimit(c.env.DB, `login-email:${body.email}`, 8, 900);
    await verifyTurnstile(c.env, body.turnstileToken, ip);

    const user = await first<{ id: string; password_hash: string | null; kind: "customer" | "staff"; status: string }>(
      c.env.DB, "SELECT id, password_hash, kind, status FROM users WHERE email = ?", body.email,
    );
    const ok = await verifyPassword(body.password, user?.password_hash ?? null);
    if (!user || !ok || user.status !== "active") {
      if (user) await audit(c.env.DB, { actorId: user.id, action: "auth.login_failed", entity: "user", entityId: user.id, ip });
      throw unauthorized("Courriel ou mot de passe incorrect.");
    }
    if (user.kind === "staff") {
      const staff = await first<{ active: number }>(c.env.DB, "SELECT active FROM staff WHERE user_id = ?", user.id);
      if (!staff || staff.active !== 1) throw unauthorized("Courriel ou mot de passe incorrect.");
    }
    await createSession(c, user.id, user.kind);
    await audit(c.env.DB, { actorId: user.id, action: "auth.login", entity: "user", entityId: user.id, ip });
    return c.json({ ok: true });
  })

  .post("/logout", async (c) => {
    await destroySession(c);
    return c.json({ ok: true });
  })

  .get("/me", (c) => {
    const user = c.get("user");
    if (!user) return c.json({ user: null, csrfToken: null });
    return c.json({ user: publicUser(user), csrfToken: user.csrfToken });
  })

  .post("/password/forgot", async (c) => {
    const ip = clientIp(c.req.raw);
    await rateLimit(c.env.DB, `forgot-ip:${ip}`, 10, 3600);
    const body = z.object({ email: v.email, turnstileToken: z.string().optional() }).parse(await c.req.json());
    await verifyTurnstile(c.env, body.turnstileToken, ip);
    await rateLimit(c.env.DB, `forgot-email:${body.email}`, 3, 3600);
    const user = await first<{ id: string; locale: string; first_name: string }>(
      c.env.DB, "SELECT id, locale, first_name FROM users WHERE email = ? AND status = 'active'", body.email,
    );
    if (user) {
      const token = randomToken(32);
      const now = Date.now();
      await run(c.env.DB, "INSERT INTO password_resets (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
        await sha256Hex(token), user.id, now, now + RESET_TTL_MS);
      const base = c.env.PUBLIC_BASE_URL || new URL(c.req.url).origin;
      await enqueueNotification(c.env, {
        userId: user.id, audience: "customer", channel: "email", recipient: body.email, template: "password_reset",
        payload: { firstName: user.first_name, locale: user.locale, url: `${base}/compte/reinitialiser?token=${token}` },
      });
    }
    // Réponse identique que le compte existe ou non (pas d'énumération des comptes).
    return c.json({ ok: true, message: "Si un compte existe pour ce courriel, un lien de réinitialisation a été envoyé." });
  })

  .post("/password/reset", async (c) => {
    const ip = clientIp(c.req.raw);
    await rateLimit(c.env.DB, `reset-ip:${ip}`, 20, 3600);
    const body = z.object({ token: z.string().min(20).max(100), password: z.string() }).parse(await c.req.json());
    const problem = passwordProblems(body.password);
    if (problem) throw badRequest("weak_password", problem);
    const tokenHash = await sha256Hex(body.token);
    const now = Date.now();
    // Consommation atomique du jeton : un seul usage possible.
    const consumed = await c.env.DB.prepare(
      "UPDATE password_resets SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? RETURNING user_id",
    ).bind(now, tokenHash, now).first<{ user_id: string }>();
    if (!consumed) throw badRequest("invalid_token", "Ce lien est invalide ou expiré. Faites une nouvelle demande.");
    await run(c.env.DB, "UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?", await hashPassword(body.password), now, consumed.user_id);
    await revokeAllSessions(c.env.DB, consumed.user_id);
    await audit(c.env.DB, { actorId: consumed.user_id, action: "auth.password_reset", entity: "user", entityId: consumed.user_id, ip });
    return c.json({ ok: true });
  })

  .post("/password/change", requireAuth, async (c) => {
    const user = c.get("user")!;
    await rateLimit(c.env.DB, `pwchange:${user.id}`, 10, 3600);
    const body = z.object({ currentPassword: z.string().max(200), newPassword: z.string() }).parse(await c.req.json());
    const row = await first<{ password_hash: string | null }>(c.env.DB, "SELECT password_hash FROM users WHERE id = ?", user.id);
    if (!(await verifyPassword(body.currentPassword, row?.password_hash ?? null))) throw unauthorized("Mot de passe actuel incorrect.");
    const problem = passwordProblems(body.newPassword);
    if (problem) throw badRequest("weak_password", problem);
    await run(c.env.DB, "UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?", await hashPassword(body.newPassword), Date.now(), user.id);
    await revokeAllSessions(c.env.DB, user.id, user.sessionId);
    await audit(c.env.DB, { actorId: user.id, action: "auth.password_change", entity: "user", entityId: user.id, ip: clientIp(c.req.raw) });
    return c.json({ ok: true });
  });
