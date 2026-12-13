import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { requireAuth } from "../auth/middleware";
import { audit } from "../lib/audit";
import { newId } from "../lib/crypto";
import { all, first, run } from "../lib/db";
import { forbidden, notFound } from "../lib/errors";
import { clientIp } from "../lib/ratelimit";
import * as v from "../lib/validation";

const addressSchema = z.object({
  label: z.string().trim().max(40).optional(),
  streetNumber: z.string().trim().min(1).max(12),
  street: z.string().trim().min(2).max(120),
  apartment: z.string().trim().max(20).optional(),
  city: z.string().trim().min(2).max(80),
  postalCode: v.postalCode,
  instructions: z.string().trim().max(300).optional(),
  isDefault: z.boolean().default(false),
});

export const accountRoutes = new Hono<AppEnv>()
  .use(requireAuth)
  .get("/profile", async (c) => {
    const user = c.get("user")!;
    const row = await first(c.env.DB,
      `SELECT u.email, u.first_name AS firstName, u.last_name AS lastName, u.phone, u.locale, u.deletion_requested_at AS deletionRequestedAt,
              cu.birthday, cu.marketing_email_consent AS marketingEmail, cu.marketing_sms_consent AS marketingSms
       FROM users u LEFT JOIN customers cu ON cu.user_id = u.id WHERE u.id = ?`, user.id);
    return c.json({ profile: row });
  })
  .patch("/profile", async (c) => {
    const user = c.get("user")!;
    const body = z.object({
      firstName: v.name.optional(), lastName: v.name.optional(), phone: v.phone.nullable().optional(), locale: v.locale.optional(),
      birthday: z.string().regex(/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/).nullable().optional(),
      marketingEmail: z.boolean().optional(), marketingSms: z.boolean().optional(),
    }).parse(await c.req.json());
    const now = Date.now();
    await run(c.env.DB,
      `UPDATE users SET first_name = COALESCE(?, first_name), last_name = COALESCE(?, last_name),
        phone = CASE WHEN ? THEN ? ELSE phone END, locale = COALESCE(?, locale), updated_at = ? WHERE id = ?`,
      body.firstName ?? null, body.lastName ?? null, body.phone !== undefined ? 1 : 0, body.phone ? v.toE164(body.phone) : null,
      body.locale ?? null, now, user.id);
    if (user.kind === "customer") {
      const consentChanged = body.marketingEmail !== undefined || body.marketingSms !== undefined;
      await run(c.env.DB,
        `UPDATE customers SET birthday = CASE WHEN ? THEN ? ELSE birthday END,
          marketing_email_consent = COALESCE(?, marketing_email_consent), marketing_sms_consent = COALESCE(?, marketing_sms_consent),
          consent_updated_at = CASE WHEN ? THEN ? ELSE consent_updated_at END WHERE user_id = ?`,
        body.birthday !== undefined ? 1 : 0, body.birthday ?? null,
        body.marketingEmail === undefined ? null : body.marketingEmail ? 1 : 0,
        body.marketingSms === undefined ? null : body.marketingSms ? 1 : 0,
        consentChanged ? 1 : 0, now, user.id);
      if (consentChanged) await audit(c.env.DB, { actorId: user.id, action: "customer.consent_update", entity: "user", entityId: user.id, details: { email: body.marketingEmail, sms: body.marketingSms }, ip: clientIp(c.req.raw) });
    }
    return c.json({ ok: true });
  })
  .post("/delete-request", async (c) => {
    const user = c.get("user")!;
    if (user.kind !== "customer") throw forbidden("Les comptes du personnel sont gérés par l'administration.");
    await run(c.env.DB, "UPDATE users SET deletion_requested_at = ?, updated_at = ? WHERE id = ? AND deletion_requested_at IS NULL", Date.now(), Date.now(), user.id);
    await audit(c.env.DB, { actorId: user.id, action: "customer.deletion_requested", entity: "user", entityId: user.id, ip: clientIp(c.req.raw) });
    return c.json({ ok: true, message: "Votre demande de suppression a été enregistrée. Elle sera traitée sous 30 jours." });
  })
  .get("/addresses", async (c) => {
    const addresses = await all(c.env.DB,
      `SELECT id, label, street_number AS streetNumber, street, apartment, city, postal_code AS postalCode, instructions, is_default AS isDefault
       FROM customer_addresses WHERE user_id = ? AND deleted_at IS NULL ORDER BY is_default DESC, created_at DESC`, c.get("user")!.id);
    return c.json({ addresses });
  })
  .post("/addresses", async (c) => {
    const user = c.get("user")!;
    const a = addressSchema.parse(await c.req.json());
    const id = newId("adr");
    const stmts = [];
    if (a.isDefault) stmts.push(c.env.DB.prepare("UPDATE customer_addresses SET is_default = 0 WHERE user_id = ?").bind(user.id));
    stmts.push(c.env.DB.prepare(
      `INSERT INTO customer_addresses (id, user_id, label, street_number, street, apartment, city, postal_code, instructions, is_default, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, user.id, a.label ?? null, a.streetNumber, a.street, a.apartment ?? null, a.city, a.postalCode, a.instructions ?? null, a.isDefault ? 1 : 0, Date.now()));
    await c.env.DB.batch(stmts);
    return c.json({ id }, 201);
  })
  .delete("/addresses/:id", async (c) => {
    const res = await run(c.env.DB, "UPDATE customer_addresses SET deleted_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NULL",
      Date.now(), c.req.param("id"), c.get("user")!.id);
    if (!res.meta.changes) throw notFound("Adresse introuvable.");
    return c.json({ ok: true });
  });
