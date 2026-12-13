import type { Env } from "../env";
import { all } from "../lib/db";
import { conflict, unavailable } from "../lib/errors";
import { getSetting, type DeliveryRules } from "../lib/settings";

export interface GeoPoint { lat: number; lng: number }

export function haversineM(a: GeoPoint, b: GeoPoint): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Géocodage Google (Geocoding API). Retourne null si l'adresse est introuvable. */
export async function geocode(env: Env, address: string): Promise<(GeoPoint & { formatted: string; postalCode: string | null }) | null> {
  if (!env.GOOGLE_MAPS_API_KEY) throw unavailable("maps_not_configured", "La vérification d'adresse n'est pas encore configurée. Le ramassage reste disponible.");
  const url = new URL("https://maps.googleapis.com/maps/api/geocode/json");
  url.searchParams.set("address", address);
  url.searchParams.set("region", "ca");
  url.searchParams.set("components", "country:CA");
  url.searchParams.set("key", env.GOOGLE_MAPS_API_KEY);
  const res = await fetch(url);
  const data = (await res.json()) as {
    status: string; error_message?: string;
    results: { formatted_address: string; geometry: { location: GeoPoint; location_type: string }; partial_match?: boolean; address_components: { types: string[]; long_name: string }[] }[];
  };
  if (data.status === "ZERO_RESULTS") return null;
  if (data.status !== "OK") throw unavailable("maps_error", "Le service de cartographie ne répond pas correctement. Réessayez ou choisissez le ramassage.");
  const r = data.results[0]!;
  // Une adresse approximative (centre de rue ou de ville) n'est pas acceptée pour une livraison.
  if (r.geometry.location_type === "APPROXIMATE") return null;
  const pc = r.address_components.find((c) => c.types.includes("postal_code"))?.long_name ?? null;
  return { ...r.geometry.location, formatted: r.formatted_address, postalCode: pc };
}

/** Distance et durée routières (Google Routes API, avec trafic). Null si indisponible. */
export async function roadRoute(env: Env, from: GeoPoint, to: GeoPoint): Promise<{ distanceM: number; durationMin: number } | null> {
  if (!env.GOOGLE_MAPS_API_KEY) return null;
  try {
    const res = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Goog-Api-Key": env.GOOGLE_MAPS_API_KEY, "X-Goog-FieldMask": "routes.distanceMeters,routes.duration" },
      body: JSON.stringify({
        origin: { location: { latLng: { latitude: from.lat, longitude: from.lng } } },
        destination: { location: { latLng: { latitude: to.lat, longitude: to.lng } } },
        travelMode: "DRIVE", routingPreference: "TRAFFIC_AWARE",
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { routes?: { distanceMeters: number; duration: string }[] };
    const r = data.routes?.[0];
    if (!r) return null;
    return { distanceM: r.distanceMeters, durationMin: Math.ceil(parseInt(r.duration, 10) / 60) };
  } catch {
    return null;
  }
}

export interface DeliveryQuote {
  feeCents: number; zoneId: string | null; distanceM: number; travelMinutes: number; minOrderCents: number;
  freeOverCents: number | null; point: GeoPoint; formatted: string;
}

/** Vérifie une adresse et calcule les frais. Lève une erreur claire si l'adresse est hors zone. */
export async function quoteDelivery(env: Env, address: { line: string; city: string; postalCode: string }): Promise<DeliveryQuote> {
  const rules: DeliveryRules = await getSetting(env.DB, "delivery.rules");
  if (!rules.enabled) throw conflict("delivery_disabled", "La livraison est momentanément indisponible. Le ramassage est possible.");
  const store = await getSetting(env.DB, "store.address");
  if (store.lat === null || store.lng === null) {
    throw unavailable("store_not_geocoded", "La livraison n'est pas encore configurée (position du restaurant à valider dans l'administration).");
  }
  const point = await geocode(env, `${address.line}, ${address.city}, QC ${address.postalCode}, Canada`);
  if (!point) throw conflict("address_not_found", "Adresse introuvable. Vérifiez le numéro, la rue et le code postal.");
  const storePt = { lat: store.lat, lng: store.lng };
  const straight = haversineM(storePt, point);

  // Zones personnalisées (tarifs par rayon) si définies, sinon règle générale.
  const zones = await all<{ id: string; center_lat: number; center_lng: number; radius_m: number; fee_cents: number; min_order_cents: number; free_over_cents: number | null }>(
    env.DB, "SELECT * FROM delivery_zones WHERE active = 1 ORDER BY radius_m ASC");
  let fee = rules.feeCents, zoneId: string | null = null, minOrder = rules.minOrderCents, freeOver = rules.freeOverCents;
  if (zones.length) {
    const z = zones.find((z) => haversineM({ lat: z.center_lat, lng: z.center_lng }, point) <= z.radius_m);
    if (!z) throw conflict("out_of_zone", "Cette adresse est en dehors de notre zone de livraison. Le ramassage au restaurant reste possible.");
    fee = z.fee_cents; zoneId = z.id; minOrder = z.min_order_cents; freeOver = z.free_over_cents;
  } else if (straight > rules.radiusM) {
    throw conflict("out_of_zone", "Cette adresse est en dehors de notre zone de livraison. Le ramassage au restaurant reste possible.");
  }
  const route = await roadRoute(env, storePt, point);
  const distanceM = route?.distanceM ?? Math.round(straight * 1.35);
  const travelMinutes = route?.durationMin ?? Math.ceil((distanceM / 1000 / rules.avgSpeedKmh) * 60);
  if (travelMinutes > rules.maxDeliveryMinutes) {
    throw conflict("out_of_zone", "Le temps de trajet vers cette adresse est trop long pour garantir la qualité. Le ramassage reste possible.");
  }
  return { feeCents: fee, zoneId, distanceM, travelMinutes: travelMinutes + rules.handoffMinutes, minOrderCents: minOrder, freeOverCents: freeOver, point, formatted: point.formatted };
}
