import type { Env } from "../env";
import { newId } from "../lib/crypto";
import { first } from "../lib/db";

export interface EnqueueInput {
  userId?: string | null;
  audience: "customer" | "staff";
  channel: "email" | "sms" | "internal";
  recipient?: string | null;
  template: string;
  payload?: Record<string, unknown>;
  marketing?: boolean;
  dedupeKey?: string;
}

/**
 * Enregistre une notification puis la confie à la file d'attente pour envoi.
 * L'envoi réel (Resend / Twilio) et les relances sont traités par le consommateur de la file.
 * Retourne null si une notification avec la même clé de déduplication existe déjà.
 */
export async function enqueueNotification(env: Env, input: EnqueueInput): Promise<string | null> {
  const id = newId("ntf");
  const now = Date.now();
  const res = await env.DB.prepare(
    `INSERT INTO notifications (id, user_id, audience, channel, recipient, template, payload, marketing, dedupe_key, status, next_attempt_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)
     ON CONFLICT(dedupe_key) DO NOTHING`,
  )
    .bind(id, input.userId ?? null, input.audience, input.channel, input.recipient ?? null, input.template,
      JSON.stringify(input.payload ?? {}), input.marketing ? 1 : 0, input.dedupeKey ?? null, now, now)
    .run();
  if (!res.meta.changes) return null;
  if (input.channel !== "internal") {
    await env.JOBS.send({ type: "notification.send", notificationId: id });
  } else {
    await env.DB.prepare("UPDATE notifications SET status = 'sent', sent_at = ? WHERE id = ?").bind(now, id).run();
  }
  return id;
}

export async function getNotification(db: D1Database, id: string) {
  return first<{ id: string; status: string }>(db, "SELECT id, status FROM notifications WHERE id = ?", id);
}
