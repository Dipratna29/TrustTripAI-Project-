jest.mock("../../config/api", () => ({ __esModule: true, default: { get: jest.fn() } }));

const mockStore: Record<string, string> = {};
jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (k: string) => mockStore[k] ?? null),
    setItem: jest.fn(async (k: string, v: string) => {
      mockStore[k] = v;
    }),
  },
}));

import api from "../../config/api";
import { distanceKm, fetchFacilities, fetchNearbySafetyPoints, fetchOffers, fetchWeather, getCachedWeather, mergeSafetyPoints } from "../placesService";

const WEATHER = { success: true, temperature_c: 35, feels_like_c: 36, condition: "Overcast", icon: "cloudy", is_day: true, provider: "Open-Meteo" };

beforeEach(() => {
  jest.clearAllMocks();
  Object.keys(mockStore).forEach((k) => delete mockStore[k]);
});

describe("distanceKm", () => {
  it("computes great-circle distance", () => {
    expect(distanceKm(16.69, 74.46, 16.69, 74.46)).toBeCloseTo(0, 5);
    // Ichalkaranji -> Kolhapur is roughly 25-30 km
    const d = distanceKm(16.691, 74.4605, 16.705, 74.2433);
    expect(d).toBeGreaterThan(20);
    expect(d).toBeLessThan(30);
  });
});

describe("fetchWeather", () => {
  it("sends only ~1 km precision and caches for nearby repeat calls", async () => {
    (api.get as jest.Mock).mockResolvedValue({ data: WEATHER });
    const a = await fetchWeather(16.691234, 74.460567);
    expect(api.get).toHaveBeenCalledWith("/weather", expect.objectContaining({ params: { lat: "16.69", lon: "74.46" } }));
    expect(a.temperature_c).toBe(35);
    await fetchWeather(16.692, 74.461); // within 2 km and 10 min -> cache
    expect(api.get).toHaveBeenCalledTimes(1);
    await fetchWeather(16.692, 74.461, true); // forced refresh
    expect(api.get).toHaveBeenCalledTimes(2);
  });

  it("refetches after moving far and keeps last good value for offline display", async () => {
    (api.get as jest.Mock).mockResolvedValue({ data: WEATHER });
    await fetchWeather(16.69, 74.46);
    await fetchWeather(18.91, 72.81);
    expect(api.get).toHaveBeenCalledTimes(2);
    (api.get as jest.Mock).mockRejectedValue({ request: {} });
    await expect(fetchWeather(10, 10)).rejects.toBeTruthy();
    expect((await getCachedWeather())?.condition).toBe("Overcast");
  });

  it("throws on provider error instead of inventing values", async () => {
    (api.get as jest.Mock).mockResolvedValue({ data: { success: false, message: "Weather service is unavailable" } });
    await expect(fetchWeather(1, 1)).rejects.toThrow("unavailable");
  });
});

describe("fetchFacilities", () => {
  it("does not send coordinates and sorts by distance on the phone", async () => {
    (api.get as jest.Mock).mockResolvedValue({
      data: [
        { id: 1, name: "Far", latitude: 18.91, longitude: 72.81, is_verified: true, is_stale: false },
        { id: 2, name: "Near", latitude: 16.7, longitude: 74.46, is_verified: true, is_stale: false },
        { id: 3, name: "No coords", latitude: null, longitude: null, is_verified: false, is_stale: true },
      ],
    });
    const out = await fetchFacilities({ latitude: 16.69, longitude: 74.46 });
    expect((api.get as jest.Mock).mock.calls[0][1]?.params).toBeUndefined();
    expect(out.map((f) => f.id)).toEqual([2, 1, 3]);
    expect(out[0].distance_km).toBeLessThan(2);
    expect(out[2].distance_km).toBeNull();
  });
});

describe("fetchOffers", () => {
  it("returns an empty list for a non-array payload", async () => {
    (api.get as jest.Mock).mockResolvedValue({ data: { success: false } });
    await expect(fetchOffers()).resolves.toEqual([]);
  });
});


describe("nearby safety points (OpenStreetMap)", () => {
  it("sends only a ~1 km position and computes exact distance on the phone", async () => {
    (api.get as jest.Mock).mockResolvedValue({ data: { places: [
      { id: "osm:n1", name: "Shivaji Nagar Police Station", category: "Police Station", latitude: 16.6912, longitude: 74.4605, is_verified: false },
      { id: "osm:n2", name: "", category: "Police Station", latitude: 16.7, longitude: 74.4 },
    ] } });
    const list = await fetchNearbySafetyPoints({ latitude: 16.723123, longitude: 74.437045 });
    expect(api.get).toHaveBeenCalledWith("/location/nearby",
      expect.objectContaining({ params: { lat: "16.72", lon: "74.44", types: "police,hospital" } }));
    expect(list).toHaveLength(1); // unnamed entries are dropped
    expect(list[0]).toMatchObject({ source: "openstreetmap", is_verified: false });
    expect(list[0].distance_km).toBeCloseTo(distanceKm(16.723123, 74.437045, 16.6912, 74.4605), 5);
  });

  it("prefers verified facilities and drops OpenStreetMap duplicates within 150 m", () => {
    const verified = [{ id: 1, name: "Shivaji Nagar PS", category: "Police Station", latitude: 16.6912, longitude: 74.4605,
      is_verified: true, is_stale: false, distance_km: 4.3 }];
    const osm = [
      { id: "osm:n1", name: "Shivaji Nagar Police Station", category: "Police Station", latitude: 16.6913, longitude: 74.4606,
        is_verified: false, is_stale: false, distance_km: 4.3, source: "openstreetmap" as const },
      { id: "osm:n2", name: "IGM Hospital", category: "Hospital", latitude: 16.6914, longitude: 74.4606,
        is_verified: false, is_stale: false, distance_km: 1.2, source: "openstreetmap" as const },
    ];
    const merged = mergeSafetyPoints(verified, osm);
    expect(merged.map((m) => m.id)).toEqual(["osm:n2", 1]); // the hospital is kept (different kind), sorted by distance
  });
});
