/**
 * "Your Trip": AI-planned trips with a real road route and verified tourist places.
 */
import api from "../config/api";

export type TripPoint = { name: string; latitude: number; longitude: number };

export type TripPlace = {
  order: number;
  name: string;
  town?: string | null;
  where: "on_the_way" | "destination";
  category: string;
  description?: string;
  visit_hours?: number;
  day?: number;
  latitude: number;
  longitude: number;
  address?: string | null;
  km_from_start: number;
  km_off_route: number;
};

export type TripDay = { day: number; title: string; items: { time: string | null; activity: string; place: string | null }[] };

export type Trip = {
  id: number;
  title: string;
  origin: TripPoint;
  destination: TripPoint;
  days: number;
  start_date?: string | null;
  travel_mode: string;
  interests: string[];
  status: "PLANNED" | "ONGOING" | "COMPLETED";
  route: { points: [number, number][]; distance_km: number; duration_h: number; source: "osrm" | "estimate" };
  places: TripPlace[];
  plan: {
    summary: string;
    best_time?: string | null;
    budget: { level: string; estimate_per_person?: string | null; notes?: string | null };
    days: TripDay[];
    tips: string[];
    safety_tips: string[];
    packing: string[];
    ai: boolean;
  };
  created_at: string;
};

export type TripSummary = Pick<Trip, "id" | "title" | "origin" | "destination" | "days" | "start_date" | "travel_mode" | "status" | "created_at"> & {
  distance_km?: number;
  duration_h?: number;
  place_count: number;
};

export type TripRequest = {
  destination: string;
  origin?: string;
  days?: number;
  interests?: string[];
  travel_mode?: string;
  budget?: string;
  start_date?: string | null;
  notes?: string;
  /** From the assistant: real road distance/time worked out by the server */
  route_preview?: { distance_km: number; duration_h: number; source: string } | null;
};

export const INTERESTS = ["heritage", "nature", "beaches", "temples", "food", "adventure", "shopping", "nightlife",
  "wildlife", "museums", "hill stations", "family"];
export const MODES = ["car", "bike", "bus", "train"];
export const BUDGETS = ["budget", "moderate", "premium"];

/** Plans can take 15-40 s: the AI writes the plan and every place is checked on the map. */
const PLAN_TIMEOUT = 90000;

export async function planTrip(
  req: TripRequest,
  location?: { latitude: number; longitude: number; name?: string } | null
): Promise<Trip> {
  const res = await api.post(
    "/trips/plan",
    {
      ...req,
      location: location ? { latitude: location.latitude, longitude: location.longitude } : undefined,
      origin_label: location?.name,
    },
    { timeout: PLAN_TIMEOUT }
  );
  return res.data.trip;
}

export async function listTrips(): Promise<TripSummary[]> {
  const res = await api.get("/trips");
  return res.data.trips || [];
}

export async function getTrip(id: number): Promise<Trip> {
  const res = await api.get(`/trips/${id}`);
  return res.data.trip;
}

export async function updateTrip(id: number, patch: { title?: string; status?: Trip["status"] }): Promise<Trip> {
  const res = await api.patch(`/trips/${id}`, patch);
  return res.data.trip;
}

export async function deleteTrip(id: number): Promise<void> {
  await api.delete(`/trips/${id}`);
}

/** Google Maps directions from the start through the on-the-way places to the destination. */
export function googleMapsRouteUrl(trip: Trip): string {
  const fmt = (p: { latitude: number; longitude: number }) => `${p.latitude},${p.longitude}`;
  const via = trip.places.filter((p) => p.where === "on_the_way").slice(0, 8).map(fmt).join("|");
  const q = new URLSearchParams({ api: "1", origin: fmt(trip.origin), destination: fmt(trip.destination), travelmode: "driving" });
  if (via) q.set("waypoints", via);
  return `https://www.google.com/maps/dir/?${q.toString()}`;
}

export function googleMapsPlaceUrl(p: { latitude: number; longitude: number; name?: string }): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${p.latitude},${p.longitude}&travelmode=driving`;
}
