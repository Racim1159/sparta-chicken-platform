import type { Env } from "../env";
import { hmacSha256Hex, newId, timingSafeEqual } from "../lib/crypto";
import { first, run } from "../lib/db";
import { badRequest, conflict, unavailable } from "../lib/errors";
import { notifyOrderReceived, transitionOrder } from "./orders";

const API = "https://api.stripe.com/v1";

function form(data: Record<string, string | number | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(data)) if (v !== undefined) p.append(k, String(v));
  return p.toString();
}

export async function stripeRequest<T>(env: Env, method: "GET" | "POST", path: string, body?: Record<string, string | number | undefined>, idempotencyKey?: string): Promise<T> {
  if (!env.STRIPE_SECRET_KEY) throw unavailable("stripe_not_configured", "Le paiement en ligne n'est pas encore configuré.");
  const headers: Record<string, string> = { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, "Stripe-Version": "2024-06-20" };
  if (body) headers["Content-Type"] = "application/x-www-form-urlencoded";
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  const res = await fetch(`${API}${path}`, { method, headers, body: body ? form(body) : undefined });
  const data = (await res.json()) as T & { error?: { message: string } };
  if (!res.ok) {
    console.error(JSON.stringify({ level: "error", source: "stripe", path, status: res.status, message: data.error?.message }));
    throw unavailable("stripe_error", "Le service de paiement a refusé la demande. Réessayez ou choisissez un autre mode de paiement.");
  }
  return data;
}

interface PaymentIntent { id: string; client_secret: string; status: string; amount: number; currency: string; metadata: Record<string, string>; latest_charge?: string | null; last_payment_error?: { message?: string } | null }

/** Crée (ou réutilise) le PaymentIntent d'une commande. Le montant vient de D1, jamais du navigateur. */
export async function createPaymentForOrder(env: Env, orderId: string): Promise<{ clientSecret: string }> {
  const o = await first<{ id: string; number: number; total_cents: number; payment_status: string; customer_email: string; status: string }>(env.DB,
    "SELECT id, number, total_cents, payment_status, customer_email, status FROM orders WHERE id = ?", orderId);
  if (!o) throw badRequest("order_not_found", "Commande introuvable.");
  if (o.payment_status === "paid") throw conflict("already_paid", "Cette commande est déjà payée.");
  if (o.status === "cancelled" || o.status === "rejected") throw conflict("order_closed", "Cette commande est annulée.");
  const existing = await first<{ provider_ref: string }>(env.DB, "SELECT provider_ref FROM payments WHERE order_id = ? AND provider = 'stripe' AND status = 'pending' ORDER BY created_at DESC LIMIT 1", orderId);
  if (existing) {
    const pi = await stripeRequest<PaymentIntent>(env, "GET", `/payment_intents/${existing.provider_ref}`);
    if (pi.amount === o.total_cents) return { clientSecret: pi.client_secret };
  }
  const pi = await stripeRequest<PaymentIntent>(env, "POST", "/payment_intents", {
    amount: o.total_cents, currency: "cad", "automatic_payment_methods[enabled]": "true",
    receipt_email: o.customer_email, description: `Sparta Chicken — commande n° ${o.number}`,
    "metadata[order_id]": o.id, "metadata[order_number]": o.number, "metadata[platform]": "sparta-chicken",
  }, `pi_${o.id}_${o.total_cents}`);
  const now = Date.now();
  await run(env.DB,
    `INSERT INTO payments (id, order_id, provider, provider_ref, amount_cents, status, created_at, updated_at) VALUES (?, ?, 'stripe', ?, ?, 'pending', ?, ?)
     ON CONFLICT(provider_ref) DO NOTHING`,
    newId("pay"), o.id, pi.id, o.total_cents, now, now);
  return { clientSecret: pi.client_secret };
}

/** Vérifie la signature Stripe (en-tête Stripe-Signature, tolérance 5 minutes). */
export async function verifyStripeSignature(secret: string, payload: string, header: string | undefined, now = Date.now()): Promise<boolean> {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=", 2) as [string, string]).filter((p) => p.length === 2));
  const t = Number(parts.t);
  if (!t || Math.abs(now / 1000 - t) > 300) return false;
  const expected = await hmacSha256Hex(secret, `${t}.${payload}`);
  const sigs = header.split(",").filter((p) => p.startsWith("v1=")).map((p) => p.slice(3));
  return sigs.some((s) => timingSafeEqual(s, expected));
}

interface StripeEvent { id: string; type: string; data: { object: any } }

/** Traitement idempotent des événements Stripe : chaque événement n'est appliqué qu'une fois. */
export async function handleStripeEvent(env: Env, event: StripeEvent): Promise<void> {
  const inserted = await env.DB.prepare("INSERT INTO webhook_events (id, provider, type, received_at) VALUES (?, 'stripe', ?, ?) ON CONFLICT(id) DO NOTHING")
    .bind(event.id, event.type, Date.now()).run();
  if (!inserted.meta.changes) {
    const prev = await first<{ processed_at: number | null }>(env.DB, "SELECT processed_at FROM webhook_events WHERE id = ?", event.id);
    if (prev?.processed_at) return; // déjà traité
  }
  try {
    const obj = event.data.object;
    const now = Date.now();
    if (event.type === "payment_intent.succeeded") {
      const pay = await first<{ id: string; order_id: string; amount_cents: number }>(env.DB, "SELECT id, order_id, amount_cents FROM payments WHERE provider_ref = ?", obj.id);
      if (!pay) {
        // Compte Stripe partagé avec un autre site : ses paiements arrivent aussi ici et sont ignorés.
        // Un paiement marqué comme le nôtre mais introuvable est une vraie anomalie : Stripe le renverra.
        if (obj.metadata?.platform === "sparta-chicken") throw new Error(`Paiement inconnu ${obj.id}`);
        await run(env.DB, "UPDATE webhook_events SET processed_at = ?, error = ? WHERE id = ?", Date.now(), "Paiement d'un autre site : ignoré", event.id);
        return;
      }
      if (obj.amount_received !== pay.amount_cents || obj.currency !== "cad") throw new Error(`Montant incohérent pour ${obj.id}`);
      let fee: number | null = null;
      if (obj.latest_charge) {
        try {
          const charge = await stripeRequest<{ receipt_url?: string; balance_transaction?: { fee: number } }>(env, "GET", `/charges/${obj.latest_charge}?expand[]=balance_transaction`);
          fee = charge.balance_transaction?.fee ?? null;
          await run(env.DB, "UPDATE payments SET receipt_url = ? WHERE id = ?", charge.receipt_url ?? null, pay.id);
        } catch { /* frais récupérables plus tard ; le paiement reste confirmé */ }
      }
      await run(env.DB, "UPDATE payments SET status = 'succeeded', fee_cents = ?, updated_at = ? WHERE id = ?", fee, now, pay.id);
      await run(env.DB, "UPDATE orders SET payment_status = 'paid', updated_at = ? WHERE id = ? AND payment_status != 'paid'", now, pay.order_id);
      const order = await first<{ status: string }>(env.DB, "SELECT status FROM orders WHERE id = ?", pay.order_id);
      if (order?.status === "received") await transitionOrder(env, pay.order_id, "payment_confirmed", null, null);
      // Confirmation client + alerte au restaurant (dédupliquées : jamais envoyées deux fois).
      await notifyOrderReceived(env, pay.order_id);
    } else if (event.type === "payment_intent.payment_failed") {
      const pay = await first<{ id: string; order_id: string }>(env.DB, "SELECT id, order_id FROM payments WHERE provider_ref = ?", obj.id);
      if (pay) {
        await run(env.DB, "UPDATE payments SET status = 'failed', failure_reason = ?, updated_at = ? WHERE id = ?", obj.last_payment_error?.message ?? null, now, pay.id);
        await run(env.DB, "UPDATE orders SET payment_status = 'failed', updated_at = ? WHERE id = ? AND payment_status = 'pending'", now, pay.order_id);
      }
    } else if (event.type === "refund.updated" || event.type === "refund.created" || event.type === "charge.refund.updated") {
      if (obj.id && obj.status) {
        const status = obj.status === "succeeded" ? "succeeded" : obj.status === "failed" || obj.status === "canceled" ? "failed" : "pending";
        await run(env.DB, "UPDATE refunds SET status = ?, updated_at = ? WHERE provider_ref = ?", status, now, obj.id);
      }
    }
    await run(env.DB, "UPDATE webhook_events SET processed_at = ?, error = NULL WHERE id = ?", Date.now(), event.id);
  } catch (e) {
    await run(env.DB, "UPDATE webhook_events SET error = ? WHERE id = ?", String((e as Error).message).slice(0, 500), event.id);
    throw e; // Stripe renverra l'événement
  }
}

/** Remboursement total ou partiel (permission orders.refund). */
export async function refundOrder(env: Env, orderId: string, amountCents: number, reason: string, actorId: string) {
  const pay = await first<{ id: string; provider: string; provider_ref: string | null; amount_cents: number; status: string }>(env.DB,
    "SELECT id, provider, provider_ref, amount_cents, status FROM payments WHERE order_id = ? AND status IN ('succeeded','partially_refunded') ORDER BY created_at DESC LIMIT 1", orderId);
  if (!pay) throw conflict("no_payment", "Aucun paiement en ligne confirmé à rembourser pour cette commande.");
  const refunded = await first<{ s: number }>(env.DB, "SELECT COALESCE(SUM(amount_cents), 0) AS s FROM refunds WHERE payment_id = ? AND status != 'failed'", pay.id);
  const remaining = pay.amount_cents - (refunded?.s ?? 0);
  if (amountCents <= 0 || amountCents > remaining) throw badRequest("invalid_amount", `Montant remboursable maximum : ${(remaining / 100).toFixed(2)} $.`);
  const refundId = newId("rfd");
  const now = Date.now();
  await run(env.DB, "INSERT INTO refunds (id, payment_id, order_id, amount_cents, reason, status, actor_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)",
    refundId, pay.id, orderId, amountCents, reason, actorId, now, now);
  let r: { id: string; status: string };
  try {
    r = await stripeRequest<{ id: string; status: string }>(env, "POST", "/refunds", { payment_intent: pay.provider_ref!, amount: amountCents, "metadata[order_id]": orderId }, `refund_${refundId}`);
  } catch (e) {
    await run(env.DB, "UPDATE refunds SET status = 'failed', updated_at = ? WHERE id = ?", Date.now(), refundId);
    throw e;
  }
  const full = amountCents === remaining;
  const status = r.status === "succeeded" ? "succeeded" : r.status === "failed" ? "failed" : "pending";
  await env.DB.batch([
    env.DB.prepare("UPDATE refunds SET provider_ref = ?, status = ?, updated_at = ? WHERE id = ?").bind(r.id, status, now, refundId),
    env.DB.prepare("UPDATE payments SET status = ?, updated_at = ? WHERE id = ?").bind(full ? "refunded" : "partially_refunded", now, pay.id),
    env.DB.prepare("UPDATE orders SET payment_status = ?, updated_at = ? WHERE id = ?").bind(full ? "refunded" : "partially_refunded", now, orderId),
  ]);
  return { refundId, status };
}
