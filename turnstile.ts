import type { Env } from "../env";
import { forbidden } from "./errors";

/**
 * Vérifie un jeton Cloudflare Turnstile. Tant que TURNSTILE_SECRET_KEY n'est pas configuré,
 * la protection est inactive (état visible dans Administration › Intégrations).
 */
export async function verifyTurnstile(env: Env, token: string | undefined, ip: string | null): Promise<void> {
  if (!env.TURNSTILE_SECRET_KEY) return;
  if (!token) throw forbidden("Vérification anti-robot requise.");
  const form = new FormData();
  form.append("secret", env.TURNSTILE_SECRET_KEY);
  form.append("response", token);
  if (ip) form.append("remoteip", ip);
  const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form });
  const data = (await res.json()) as { success: boolean };
  if (!data.success) throw forbidden("Vérification anti-robot échouée. Réessayez.");
}
