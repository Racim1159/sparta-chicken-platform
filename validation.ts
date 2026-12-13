import { z } from "zod";

export const email = z.string().trim().toLowerCase().email("Courriel invalide.").max(254);
export const phone = z
  .string()
  .trim()
  .transform((s) => s.replace(/[\s().-]/g, ""))
  .refine((s) => /^\+?1?\d{10}$/.test(s), "Numéro de téléphone invalide (format canadien attendu).");
export const name = z.string().trim().min(1, "Champ requis.").max(80);
export const locale = z.enum(["fr", "en", "ar"]);
export const postalCode = z
  .string()
  .trim()
  .toUpperCase()
  .transform((s) => s.replace(/\s/g, ""))
  .refine((s) => /^[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z]\d[ABCEGHJ-NPRSTV-Z]\d$/.test(s), "Code postal canadien invalide.")
  .transform((s) => `${s.slice(0, 3)} ${s.slice(3)}`);
export const localDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date invalide (AAAA-MM-JJ).");
export const localTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Heure invalide (HH:MM).");
export const id = z.string().min(1).max(80);

/** Normalise un téléphone canadien en E.164. */
export function toE164(p: string): string {
  const digits = p.replace(/\D/g, "");
  return digits.length === 10 ? `+1${digits}` : `+${digits}`;
}
