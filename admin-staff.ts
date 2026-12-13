import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { hashPassword, passwordProblems } from "../auth/password";
import { requirePermission } from "../auth/middleware";
import { revokeAllSessions } from "../auth/session";
import { audit } from "../lib/audit";
import { newId } from "../lib/crypto";
import { all, first } from "../lib/db";
import { badRequest, conflict, forbidden, notFound } from "../lib/errors";
import { clientIp } from "../lib/ratelimit";
import * as v from "../lib/validation";

const roleIds = ["owner", "admin", "manager", "delivery_manager", "staff", "kitchen", "driver"] as const;

async function roleRank(db: D1Database, roleId: string): Promise<number> {
  const r = await first<{ rank: number }>(db, "SELECT rank FROM roles WHERE id = ?", roleId);
  if (!r) throw badRequest("invalid_role", "Rôle inconnu.");
  return r.rank;
}

/** Un membre du personnel ne peut gérer que des rôles strictement inférieurs au sien (sauf le propriétaire). */
function assertCanManage(actorRank: number, actorRole: string | null, targetRank: number) {
  if (actorRole === "owner") return;
  if (targetRank >= actorRank) throw forbidden("Vous ne pouvez pas gérer un rôle égal ou supérieur au vôtre.");
}

export const adminStaffRoutes = new Hono<AppEnv>()
  .use(requirePermission("staff.manage"))
  .get("/roles", async (c) => {
    const roles = await all<{ id: string; name_fr: string; name_en: string; rank: number }>(c.env.DB, "SELECT * FROM roles ORDER BY rank DESC");
    const perms = await all<{ role_id: string; permission_id: string }>(c.env.DB, "SELECT * FROM role_permissions");
    return c.json({ roles: roles.map((r) => ({ ...r, permissions: perms.filter((p) => p.role_id === r.id).map((p) => p.permission_id) })) });
  })
  .get("/", async (c) => {
    const staff = await all(c.env.DB,
      `SELECT u.id, u.email, u.first_name AS firstName, u.last_name AS lastName, u.phone, s.role_id AS role, s.display_name AS displayName,
              s.active, s.gps_consent_at AS gpsConsentAt, s.created_at AS createdAt
       FROM staff s JOIN users u ON u.id = s.user_id ORDER BY s.active DESC, u.first_name`);
    return c.json({ staff });
  })
  .post("/", async (c) => {
    const actor = c.get("user")!;
    const body = z.object({
      email: v.email, password: z.string(), firstName: v.name, lastName: v.name, phone: v.phone.optional(),
      role: z.enum(roleIds), displayName: z.string().trim().max(80).optional(),
    }).parse(await c.req.json());
    assertCanManage(actor.roleRank, actor.roleId, await roleRank(c.env.DB, body.role));
    const problem = passwordProblems(body.password);
    if (problem) throw badRequest("weak_password", problem);
    if (await first(c.env.DB, "SELECT id FROM users WHERE email = ?", body.email)) throw conflict("email_taken", "Ce courriel est déjà utilisé.");
    const id = newId("usr");
    const now = Date.now();
    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO users (id, email, password_hash, first_name, last_name, phone, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'staff', ?, ?)`,
      ).bind(id, body.email, await hashPassword(body.password), body.firstName, body.lastName, body.phone ? v.toE164(body.phone) : null, now, now),
      c.env.DB.prepare("INSERT INTO staff (user_id, role_id, display_name, created_at) VALUES (?, ?, ?, ?)")
        .bind(id, body.role, body.displayName || `${body.firstName} ${body.lastName}`, now),
    ]);
    await audit(c.env.DB, { actorId: actor.id, action: "staff.create", entity: "user", entityId: id, details: { role: body.role }, ip: clientIp(c.req.raw) });
    return c.json({ id }, 201);
  })
  .patch("/:id", async (c) => {
    const actor = c.get("user")!;
    const targetId = c.req.param("id");
    const body = z.object({ role: z.enum(roleIds).optional(), active: z.boolean().optional(), displayName: z.string().trim().min(1).max(80).optional() })
      .parse(await c.req.json());
    const target = await first<{ role_id: string; rank: number }>(c.env.DB,
      "SELECT s.role_id, r.rank FROM staff s JOIN roles r ON r.id = s.role_id WHERE s.user_id = ?", targetId);
    if (!target) throw notFound("Membre du personnel introuvable.");
    if (targetId === actor.id) throw forbidden("Vous ne pouvez pas modifier votre propre rôle ou statut.");
    assertCanManage(actor.roleRank, actor.roleId, target.rank);
    if (body.role) assertCanManage(actor.roleRank, actor.roleId, await roleRank(c.env.DB, body.role));
    if (target.role_id === "owner" && (body.role && body.role !== "owner" || body.active === false)) {
      const owners = await first<{ n: number }>(c.env.DB, "SELECT COUNT(*) AS n FROM staff WHERE role_id = 'owner' AND active = 1");
      if ((owners?.n ?? 0) <= 1) throw conflict("last_owner", "Impossible de retirer le dernier propriétaire actif.");
    }
    await c.env.DB.prepare(
      `UPDATE staff SET role_id = COALESCE(?, role_id), active = COALESCE(?, active), display_name = COALESCE(?, display_name) WHERE user_id = ?`,
    ).bind(body.role ?? null, body.active === undefined ? null : body.active ? 1 : 0, body.displayName ?? null, targetId).run();
    if (body.active === false || body.role) await revokeAllSessions(c.env.DB, targetId);
    await audit(c.env.DB, { actorId: actor.id, action: "staff.update", entity: "user", entityId: targetId, details: body, ip: clientIp(c.req.raw) });
    return c.json({ ok: true });
  })
  .post("/:id/revoke-sessions", async (c) => {
    const actor = c.get("user")!;
    const targetId = c.req.param("id");
    const target = await first<{ rank: number }>(c.env.DB, "SELECT r.rank FROM staff s JOIN roles r ON r.id = s.role_id WHERE s.user_id = ?", targetId);
    if (!target) throw notFound();
    assertCanManage(actor.roleRank, actor.roleId, target.rank);
    await revokeAllSessions(c.env.DB, targetId);
    await audit(c.env.DB, { actorId: actor.id, action: "staff.revoke_sessions", entity: "user", entityId: targetId, ip: clientIp(c.req.raw) });
    return c.json({ ok: true });
  });
