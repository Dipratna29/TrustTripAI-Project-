import AsyncStorage from "@react-native-async-storage/async-storage";
import api from "../config/api";

export type Facility = {
  /** number for TrustTrip facilities, "osm:n123" for OpenStreetMap places */
  id: number | string;
  name: string;
  category: string;
  address?: string | null;
  phone?: string | null;
  opening_hours?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  is_verified: boolean;
  is_stale: boolean;
  updated_at?: string | null;
  distance_km?: number | null;
  /** "openstreetmap" for public map data; admin-curated facilities have no source */
  source?: "openstreetmap";
};

export type Weather = {
  temperature_c: number;
  /** null when the provider (MET Norway) has no apparent temperature */
  feels_like_c: number | null;
  humidity?: number | null;
  wind_kph?: number | null;
  wind_direction?: string | null;
  wind_direction_deg?: number | null;
  precipitation_mm?: number | null;
  precipitation_probability?: number | null;
  uv_index?: number | null;
  uv_index_max?: number | null;
  /** Local times "YYYY-MM-DDTHH:MM" in the location's timezone */
  sunrise?: string | null;
  sunset?: string | null;
  condition: string;
  icon: string;
  weather_code?: number | null;
  is_day: boolean;
  observed_at?: string;
  provider: string;
  /** Server: every provider failed and this is the last good reading */
  stale?: boolean;
  /** When the server fetched it from the provider (ISO) */
  fetched_at?: string;
  fetchedAt: number;
  latitude: number;
  longitude: number;
};

export type Offer = {
  id: number;
  title: string;
  description?: string | null;
  discount?: string | number | null;
  vendor?: string | null;
  image_url?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  days_left?: number | null;
};

export const distanceKm = (aLat: number, aLon: number, bLat: number, bLon: number) => {
  const R = 6371;
  const dLat = ((bLat - aLat) * Math.PI) / 180;
  const dLon = ((bLon - aLon) * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((aLat * Math.PI) / 180) * Math.cos((bLat * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

/**
 * Facilities are fetched without the traveler's coordinates; distance is computed on the phone
 * so the precise location never leaves the device for this feature.
 */
export async function fetchFacilities(origin?: { latitude: number; longitude: number } | null): Promise<Facility[]> {
  const res = await api.get("/facilities", { timeout: 15000 });
  const list: Facility[] = Array.isArray(res.data) ? res.data : [];
  const withDistance = list.map((f) => ({
    ...f,
    distance_km:
      origin && typeof f.latitude === "number" && typeof f.longitude === "number"
        ? distanceKm(origin.latitude, origin.longitude, f.latitude, f.longitude)
        : null,
  }));
  if (origin) withDistance.sort((a, b) => (a.distance_km ?? Infinity) - (b.distance_km ?? Infinity));
  return withDistance;
}

/**
 * Real nearby police stations and hospitals from OpenStreetMap (through the TrustTrip API).
 * Only a ~1 km rounded position is sent; exact distances are computed here on the phone.
 * These are public map data, not verified by TrustTrip (is_verified=false, source="openstreetmap").
 */
export async function fetchNearbySafetyPoints(
  origin: { latitude: number; longitude: number },
  types: ("police" | "hospital")[] = ["police", "hospital"]
): Promise<Facility[]> {
  const res = await api.get("/location/nearby", {
    params: { lat: origin.latitude.toFixed(2), lon: origin.longitude.toFixed(2), types: types.join(",") },
    timeout: 45000,
  });
  const list: Facility[] = Array.isArray(res.data?.places) ? res.data.places : [];
  return list
    .filter((p) => typeof p.latitude === "number" && typeof p.longitude === "number" && p.name)
    .map((p) => ({ ...p, is_verified: false, source: "openstreetmap" as const,
      distance_km: distanceKm(origin.latitude, origin.longitude, p.latitude as number, p.longitude as number) }))
    .sort((a, b) => (a.distance_km ?? Infinity) - (b.distance_km ?? Infinity));
}

/** Verified facilities first; an OpenStreetMap point within 150 m of a verified one of the same kind is a duplicate. */
export function mergeSafetyPoints(verified: Facility[], osm: Facility[]): Facility[] {
  const kind = (c: string) => (/police/i.test(c) ? "police" : /hospital|medical|clinic/i.test(c) ? "hospital" : c.toLowerCase());
  const unique = osm.filter(
    (o) =>
      !verified.some(
        (v) =>
          kind(v.category || "") === kind(o.category || "") &&
          typeof v.latitude === "number" && typeof v.longitude === "number" &&
          distanceKm(v.latitude, v.longitude, o.latitude as number, o.longitude as number) < 0.15
      )
  );
  return [...verified, ...unique].sort((a, b) => (a.distance_km ?? Infinity) - (b.distance_km ?? Infinity));
}

const WEATHER_CACHE_KEY = "@trusttrip_weather";
const WEATHER_TTL_MS = 10 * 60 * 1000;

/** Live weather for the active location, cached for 10 minutes or until the traveler moves ~2 km. */
export async function fetchWeather(lat: number, lon: number, force = false): Promise<Weather> {
  if (!force) {
    try {
      const cached = JSON.parse((await AsyncStorage.getItem(WEATHER_CACHE_KEY)) || "null") as Weather | null;
      if (
        cached &&
        Date.now() - cached.fetchedAt < WEATHER_TTL_MS &&
        distanceKm(cached.latitude, cached.longitude, lat, lon) < 2
      ) {
        return cached;
      }
    } catch {
      // ignore cache errors
    }
  }
  // ~1 km precision is plenty for weather and avoids sending an exact position
  const res = await api.get("/weather", { params: { lat: lat.toFixed(2), lon: lon.toFixed(2) }, timeout: 15000 });
  if (!res.data?.success) throw new Error(res.data?.message || "Weather unavailable");
  const fetchedAt = res.data.fetched_at ? Date.parse(res.data.fetched_at) || Date.now() : Date.now();
  const weather: Weather = { ...res.data, fetchedAt, latitude: lat, longitude: lon };
  AsyncStorage.setItem(WEATHER_CACHE_KEY, JSON.stringify(weather)).catch(() => {});
  return weather;
}

/** Last successful weather (shown, clearly timestamped, when offline). */
export async function getCachedWeather(): Promise<Weather | null> {
  try {
    return JSON.parse((await AsyncStorage.getItem(WEATHER_CACHE_KEY)) || "null");
  } catch {
    return null;
  }
}

export async function fetchOffers(): Promise<Offer[]> {
  const res = await api.get("/offers", { timeout: 15000 });
  return Array.isArray(res.data) ? res.data : [];
}
