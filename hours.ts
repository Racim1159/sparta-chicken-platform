import { all } from "../lib/db";
import { addDays, hmToMinutes, localToUtc, minutesToHm, toLocal, weekdayOf } from "../lib/time";

export type Service = "restaurant" | "pickup" | "delivery";
export interface Window { start: number; end: number } // instants UTC

interface HourRow { service: string; weekday: number; opens: string; closes: string }
interface ExceptionRow { local_date: string; service: string; closed: number; opens: string | null; closes: string | null }

function rangeToWindow(date: string, opens: string, closes: string): Window | null {
  const start = localToUtc(date, opens);
  const closeDate = hmToMinutes(closes) <= hmToMinutes(opens) ? addDays(date, 1) : date;
  const end = localToUtc(closeDate, closes);
  if (start === null || end === null || end <= start) return null;
  return { start, end };
}

/**
 * Plages d'ouverture d'un service pour une date locale donnée.
 * Si aucun horaire spécifique n'existe pour ramassage/livraison, les horaires du restaurant s'appliquent.
 * Les exceptions (fériés, fermetures) remplacent les horaires réguliers.
 */
export async function serviceWindows(db: D1Database, service: Service, date: string): Promise<Window[]> {
  const exceptions = await all<ExceptionRow>(db,
    "SELECT local_date, service, closed, opens, closes FROM schedule_exceptions WHERE local_date = ? AND service IN ('all', ?, 'restaurant')", date, service);
  const exc = exceptions.find((e) => e.service === service) ?? exceptions.find((e) => e.service === "all")
    ?? (service !== "restaurant" ? exceptions.find((e) => e.service === "restaurant") : undefined);
  if (exc) {
    if (exc.closed || !exc.opens || !exc.closes) return [];
    const w = rangeToWindow(date, exc.opens, exc.closes);
    return w ? [w] : [];
  }
  const weekday = weekdayOf(date);
  let rows = await all<HourRow>(db, "SELECT * FROM opening_hours WHERE service = ? AND weekday = ? ORDER BY opens", service, weekday);
  if (!rows.length && service !== "restaurant") {
    const any = await all(db, "SELECT 1 FROM opening_hours WHERE service = ? LIMIT 1", service);
    if (!any.length) rows = await all<HourRow>(db, "SELECT * FROM opening_hours WHERE service = 'restaurant' AND weekday = ? ORDER BY opens", weekday);
  }
  return rows.map((r) => rangeToWindow(date, r.opens, r.closes)).filter((w): w is Window => !!w);
}

/** Vrai si le service est ouvert à l'instant donné (y compris une plage commencée la veille et finissant après minuit). */
export async function isOpenAt(db: D1Database, service: Service, ms: number): Promise<boolean> {
  const today = toLocal(ms).date;
  for (const date of [addDays(today, -1), today]) {
    for (const w of await serviceWindows(db, service, date)) if (ms >= w.start && ms < w.end) return true;
  }
  return false;
}

export async function hoursConfigured(db: D1Database): Promise<boolean> {
  return (await all(db, "SELECT 1 FROM opening_hours LIMIT 1")).length > 0;
}

/** Horaires hebdomadaires publics (pour affichage). */
export async function weeklyHours(db: D1Database) {
  const rows = await all<HourRow>(db, "SELECT service, weekday, opens, closes FROM opening_hours ORDER BY service, weekday, opens");
  return rows.map((r) => ({ service: r.service, weekday: r.weekday, opens: r.opens, closes: r.closes }));
}

export { minutesToHm };
