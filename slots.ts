import { all } from "../lib/db";
import { getSetting } from "../lib/settings";
import { addDays, toLocal } from "../lib/time";
import { serviceWindows } from "./hours";

export type Fulfillment = "delivery" | "pickup";

export interface Slot { date: string; time: string; startsAt: number; capacity: number; reserved: number; remaining: number }

/**
 * Créneaux réellement disponibles pour une date locale.
 * Un créneau est proposé s'il est : dans les horaires du service, après le délai minimum de préparation,
 * avant l'heure limite de commande du jour, dans la fenêtre de jours à l'avance, et non complet.
 */
export async function availableSlots(db: D1Database, fulfillment: Fulfillment, date: string, now = Date.now(), extraLeadMin = 0): Promise<Slot[]> {
  const rules = await getSetting(db, "ordering.rules");
  if (!rules.scheduledEnabled) return [];
  const today = toLocal(now).date;
  if (date < today || date > addDays(today, rules.maxDaysAhead)) return [];
  if (date === today && rules.sameDayCutoff && toLocal(now).time >= rules.sameDayCutoff) return [];

  const windows = await serviceWindows(db, fulfillment, date);
  const step = rules.slotIntervalMin * 60e3;
  const earliest = now + (rules.minLeadMinutes + extraLeadMin) * 60e3;
  const capacity = fulfillment === "delivery" ? rules.slotCapacityDelivery : rules.slotCapacityPickup;
  const used = await all<{ local_time: string; capacity: number; reserved: number }>(db,
    "SELECT local_time, capacity, reserved FROM delivery_slots WHERE local_date = ? AND fulfillment = ?", date, fulfillment);

  const slots: Slot[] = [];
  for (const w of windows) {
    // Premier créneau aligné sur l'intervalle ; le dernier créneau laisse le temps de servir avant la fermeture.
    for (let t = w.start + step; t <= w.end - Math.min(step, 15 * 60e3); t += step) {
      if (t < earliest) continue;
      const local = toLocal(t);
      if (local.date !== date) continue;
      const row = used.find((u) => u.local_time === local.time);
      const cap = row?.capacity ?? capacity;
      const reserved = row?.reserved ?? 0;
      if (reserved >= cap) continue;
      slots.push({ date, time: local.time, startsAt: t, capacity: cap, reserved, remaining: cap - reserved });
    }
  }
  return slots;
}
