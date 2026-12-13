import type { Env } from "../env";
import { all, first, run } from "../lib/db";
import { addDays, weekdayOf } from "../lib/time";
import { placeOrder, type PaymentMethod } from "./orders";

export function nextDate(from: string, frequency: "weekly" | "monthly", weekday: number | null, dayOfMonth: number | null): string {
  if (frequency === "weekly") {
    let d = addDays(from, 1);
    while (weekdayOf(d) !== (weekday ?? weekdayOf(from))) d = addDays(d, 1);
    return d;
  }
  const [y, m] = from.split("-").map(Number) as [number, number];
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  const day = Math.min(dayOfMonth ?? Number(from.slice(8)), last);
  return `${ny}-${String(nm).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * Crée la commande d'une récurrence (commande programmée, paiement sur place uniquement : on ne débite jamais une carte
 * sans la présence du client). En cas d'échec (créneau complet, produit retiré…), l'erreur est conservée et le client
 * pourra le voir ; la récurrence passe à la date suivante.
 */
export async function placeRecurringOrder(env: Env, recurringId: string, now = Date.now()): Promise<boolean> {
  const r = await first<{ id: string; user_id: string; source_order_id: string; frequency: "weekly" | "monthly"; weekday: number | null; day_of_month: number | null; local_time: string; next_run_date: string }>(
    env.DB, "SELECT * FROM recurring_orders WHERE id = ? AND active = 1", recurringId);
  if (!r) return false;
  const advance = nextDate(r.next_run_date, r.frequency, r.weekday, r.day_of_month);
  const claimed = await env.DB.prepare("UPDATE recurring_orders SET next_run_date = ?, updated_at = ? WHERE id = ? AND next_run_date = ?").bind(advance, now, r.id, r.next_run_date).run();
  if (!claimed.meta.changes) return false;
  const src = await first<{ fulfillment: "delivery" | "pickup"; payment_method: PaymentMethod; address_line: string | null; apartment: string | null; city: string | null; postal_code: string | null; delivery_instructions: string | null; locale: "fr" | "en" | "ar" }>(
    env.DB, "SELECT fulfillment, payment_method, address_line, apartment, city, postal_code, delivery_instructions, locale FROM orders WHERE id = ?", r.source_order_id);
  const user = await first<{ email: string; first_name: string; last_name: string; phone: string | null }>(env.DB, "SELECT email, first_name, last_name, phone FROM users WHERE id = ?", r.user_id);
  if (!src || !user) return false;
  const items = await all<{ id: string; product_id: string; quantity: number; instructions: string | null }>(env.DB, "SELECT id, product_id, quantity, instructions FROM order_items WHERE order_id = ?", r.source_order_id);
  const opts = await all<{ order_item_id: string; option_value_id: string }>(env.DB,
    "SELECT order_item_id, option_value_id FROM order_item_options WHERE order_item_id IN (SELECT id FROM order_items WHERE order_id = ?)", r.source_order_id);
  const method: PaymentMethod = src.fulfillment === "delivery" ? "cash_on_delivery" : "pay_at_pickup";
  const [streetNumber, ...rest] = (src.address_line ?? "").split(" ");
  try {
    const placed = await placeOrder(env, {
      items: items.map((i) => ({ productId: i.product_id, quantity: i.quantity, instructions: i.instructions ?? undefined, optionValueIds: opts.filter((o) => o.order_item_id === i.id).map((o) => o.option_value_id) })),
      fulfillment: src.fulfillment, timing: "scheduled", scheduledDate: r.next_run_date, scheduledTime: r.local_time,
      address: src.fulfillment === "delivery" ? { streetNumber: streetNumber ?? "", street: rest.join(" "), apartment: src.apartment ?? undefined, city: src.city ?? "", postalCode: src.postal_code ?? "", instructions: src.delivery_instructions ?? undefined } : undefined,
      customer: { name: `${user.first_name} ${user.last_name}`.trim(), email: user.email, phone: user.phone ?? "" },
      paymentMethod: method, locale: src.locale, idempotencyKey: `recurring:${r.id}:${r.next_run_date}`,
    }, r.user_id);
    await run(env.DB, "UPDATE recurring_orders SET last_order_id = ?, last_error = NULL WHERE id = ?", placed.id, r.id);
    return true;
  } catch (e) {
    await run(env.DB, "UPDATE recurring_orders SET last_error = ? WHERE id = ?", `${r.next_run_date} : ${(e as Error).message}`.slice(0, 300), r.id);
    return false;
  }
}
