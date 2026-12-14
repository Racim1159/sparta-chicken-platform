import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { hashPassword, passwordProblems } from "../auth/password";
import { audit } from "../lib/audit";
import { newId, timingSafeEqual } from "../lib/crypto";
import { first } from "../lib/db";
import { badRequest, conflict, forbidden, unavailable } from "../lib/errors";
import { clientIp, rateLimit } from "../lib/ratelimit";
import * as v from "../lib/validation";

async function ownerExists(db: D1Database) {
  return !!(await first(db, "SELECT user_id FROM staff WHERE role_id = 'owner' LIMIT 1"));
}

/** Création unique du compte propriétaire, protégée par le secret SETUP_TOKEN. */
export const setupRoutes = new Hono<AppEnv>()
  .get("/status", async (c) => {
    return c.json({ needsSetup: !(await ownerExists(c.env.DB)), setupTokenConfigured: !!c.env.SETUP_TOKEN });
  })
  .post("/owner", async (c) => {
    const ip = clientIp(c.req.raw);
    await rateLimit(c.env.DB, `setup:${ip}`, 5, 3600);
    if (!c.env.SETUP_TOKEN) throw unavailable("setup_disabled", "SETUP_TOKEN n'est pas configuré (voir INSTALLATION.md).");
    const body = z.object({
      setupToken: z.string(), email: v.email, password: z.string(), firstName: v.name, lastName: v.name, phone: v.phone.optional(),
    }).parse(await c.req.json());
    if (!timingSafeEqual(body.setupToken, c.env.SETUP_TOKEN)) throw forbidden("Jeton d'installation invalide.");
    if (await ownerExists(c.env.DB)) throw conflict("already_setup", "Le compte propriétaire existe déjà.");
    const problem = passwordProblems(body.password);
    if (problem) throw badRequest("weak_password", problem);
    if (await first(c.env.DB, "SELECT id FROM users WHERE email = ?", body.email)) throw conflict("email_taken", "Ce courriel est déjà utilisé.");

    const id = newId("usr");
    const now = Date.now();
    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO users (id, email, password_hash, first_name, last_name, phone, kind, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'staff', ?, ?)`,
      ).bind(id, body.email, await hashPassword(body.password), body.firstName, body.lastName, body.phone ? v.toE164(body.phone) : null, now, now),
      c.env.DB.prepare("INSERT INTO staff (user_id, role_id, display_name, created_at) VALUES (?, 'owner', ?, ?)")
        .bind(id, `${body.firstName} ${body.lastName}`, now),
    ]);
    await audit(c.env.DB, { actorId: id, action: "setup.owner_created", entity: "user", entityId: id, ip });
    return c.json({ ok: true, userId: id }, 201);
  })
  /**
   * Récupération de l'accès du propriétaire (courriel ou mot de passe perdu).
   * Protégée par le même secret SETUP_TOKEN, que seul le titulaire du compte Cloudflare peut définir.
   * Remplace le courriel et le mot de passe du propriétaire, puis ferme toutes ses sessions ouvertes.
   */
  .post("/recover", async (c) => {
    const ip = clientIp(c.req.raw);
    await rateLimit(c.env.DB, `setup-recover:${ip}`, 5, 3600);
    if (!c.env.SETUP_TOKEN) throw unavailable("setup_disabled", "SETUP_TOKEN n'est pas configuré (voir INSTALLATION.md).");
    const body = z.object({ setupToken: z.string(), email: v.email, password: z.string() }).parse(await c.req.json());
    if (!timingSafeEqual(body.setupToken, c.env.SETUP_TOKEN)) throw forbidden("Jeton d'installation invalide.");
    const owner = await first<{ user_id: string }>(c.env.DB, "SELECT user_id FROM staff WHERE role_id = 'owner' ORDER BY created_at LIMIT 1");
    if (!owner) throw conflict("no_owner", "Aucun compte propriétaire n'existe encore : utilisez la création.");
    const problem = passwordProblems(body.password);
    if (problem) throw badRequest("weak_password", problem);
    if (await first(c.env.DB, "SELECT id FROM users WHERE email = ? AND id <> ?", body.email, owner.user_id)) {
      throw conflict("email_taken", "Ce courriel est déjà utilisé par un autre compte.");
    }
    const now = Date.now();
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE users SET email = ?, password_hash = ?, status = 'active', updated_at = ? WHERE id = ?")
        .bind(body.email, await hashPassword(body.password), now, owner.user_id),
      c.env.DB.prepare("UPDATE staff SET active = 1 WHERE user_id = ?").bind(owner.user_id),
      c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(owner.user_id),
    ]);
    await audit(c.env.DB, { actorId: owner.user_id, action: "setup.owner_recovered", entity: "user", entityId: owner.user_id, ip });
    return c.json({ ok: true });
  });
