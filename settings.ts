import { first, run } from "./db";

export interface DeliveryRules { enabled: boolean; radiusM: number; feeCents: number; minOrderCents: number; freeOverCents: number | null; avgSpeedKmh: number; handoffMinutes: number; driversSelfAssign: boolean; maxDeliveryMinutes: number }
export interface TaxRules { tpsRateMilliPct: number; tvqRateMilliPct: number; tpsNumber: string; tvqNumber: string; taxDeliveryFee: boolean; taxTips: boolean }
export interface OrderingRules {
  asapEnabled: boolean; scheduledEnabled: boolean; maxDaysAhead: number; slotIntervalMin: number;
  slotCapacityDelivery: number; slotCapacityPickup: number; minLeadMinutes: number; sameDayCutoff: string | null;
  kitchenCapacityPer15Min: number; releaseBufferMin: number; reminderMinutesBefore: number;
}
export interface PaymentMethods { card: boolean; cashOnDelivery: boolean; payAtPickup: boolean }
export interface StoreAddress { line: string; city: string; province: string; postalCode: string; country: string; lat: number | null; lng: number | null }

export interface SettingsMap {
  "store.identity": { name: string; phone: string; email: string; social: Record<string, string> };
  "store.address": StoreAddress;
  "store.timezone": string;
  "delivery.rules": DeliveryRules;
  "tax.quebec": TaxRules;
  "ordering.rules": OrderingRules;
  "payments.methods": PaymentMethods;
  "reservations.rules": { enabled: boolean; slotIntervalMin: number; durationMin: number; maxPartyAuto: number; maxPartyOnline: number; autoConfirm: boolean; maxDaysAhead: number; minLeadMinutes: number; lateGraceMin: number; reminderHoursBefore: number };
  "group.rules": { maxItemsDirect: number; maxTotalCentsDirect: number; minLeadHours: number };
  "loyalty.rules": { enabled: boolean; pointsPerDollar: number; welcomePoints: number; birthdayPoints: number; milestoneEvery: number; milestonePoints: number };
  "assistant.settings": { enabled: boolean; model: string; handoffEmail: string };
  "i18n.settings": { defaultLocale: string; locales: string[] };
  branding: { logoKey: string | null; logoDarkKey: string | null; heroVideoKey: string | null; heroPosterKey: string | null };
}
export type SettingKey = keyof SettingsMap;

export async function getSetting<K extends SettingKey>(db: D1Database, key: K): Promise<SettingsMap[K]> {
  const row = await first<{ value: string }>(db, "SELECT value FROM store_settings WHERE key = ?", key);
  if (!row) throw new Error(`Paramètre manquant : ${key}`);
  return JSON.parse(row.value) as SettingsMap[K];
}

export async function setSetting<K extends SettingKey>(db: D1Database, key: K, value: SettingsMap[K], actorId: string | null) {
  await run(
    db,
    `INSERT INTO store_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    key, JSON.stringify(value), Date.now(), actorId,
  );
}
