jest.mock("../../config/api", () => ({ __esModule: true, default: { get: jest.fn(), post: jest.fn() } }));
jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: { getItem: jest.fn(async () => null), setItem: jest.fn(async () => undefined) },
}));
jest.mock("expo-location", () => ({
  reverseGeocodeAsync: jest.fn(),
  hasServicesEnabledAsync: jest.fn(),
  getForegroundPermissionsAsync: jest.fn(),
  requestForegroundPermissionsAsync: jest.fn(),
  getLastKnownPositionAsync: jest.fn(),
  getCurrentPositionAsync: jest.fn(),
  watchPositionAsync: jest.fn(),
  enableNetworkProviderAsync: jest.fn(),
  Accuracy: { High: 4, BestForNavigation: 6 },
}));

import * as Location from "expo-location";
import api from "../../config/api";
import { reverseGeocodeCoords, searchLocations } from "../locationService";

beforeEach(() => jest.clearAllMocks());

describe("reverseGeocodeCoords", () => {
  it("uses the phone's geocoder when it returns a city", async () => {
    (Location.reverseGeocodeAsync as jest.Mock).mockResolvedValue([
      { name: "PCFP+6Q4", street: "Main Road", streetNumber: "12", district: "Ward 12", city: "Ichalkaranji",
        region: "Maharashtra", country: "India", isoCountryCode: "IN", postalCode: "416115" },
    ]);
    const p = await reverseGeocodeCoords(16.69, 74.46);
    expect(p).toMatchObject({ city: "Ichalkaranji", state: "Maharashtra", country: "India", area: "Ward 12",
      countryCode: "IN", postcode: "416115", resolved: true, locality: "Ichalkaranji, Maharashtra" });
    expect(p.name).toBe("12 Main Road"); // plus codes are not used as names
    expect(api.get).not.toHaveBeenCalled();
  });

  it("falls back to the TrustTrip API (OpenStreetMap) when the phone has no city", async () => {
    (Location.reverseGeocodeAsync as jest.Mock).mockResolvedValue([{ name: "PCFP+6Q4" }]);
    (api.get as jest.Mock).mockResolvedValue({ data: { place: {
      name: "Main Road", area: "Ward 12", city: "Ichalkaranji", state: "Maharashtra", country: "India",
      country_code: "IN", postcode: "416115", display_address: "Main Road, Ward 12, Ichalkaranji", provider: "Nominatim (OpenStreetMap)" } } });
    const p = await reverseGeocodeCoords(16.69, 74.46);
    expect(api.get).toHaveBeenCalledWith("/location/reverse", expect.objectContaining({ params: { lat: 16.69, lon: 74.46 } }));
    expect(p).toMatchObject({ city: "Ichalkaranji", resolved: true, provider: "Nominatim (OpenStreetMap)" });
  });

  it("never invents a place when no geocoder can name the point", async () => {
    (Location.reverseGeocodeAsync as jest.Mock).mockRejectedValue(new Error("no geocoder"));
    (api.get as jest.Mock).mockRejectedValue(new Error("offline"));
    const p = await reverseGeocodeCoords(18.5204, 73.8567); // near a curated landmark: must not borrow its name
    expect(p.resolved).toBe(false);
    expect(p.city).toBeUndefined();
    expect(p.address).toBe("18.5204, 73.8567");
  });
});

describe("searchLocations", () => {
  it("queries the API with a coarse bias and maps results", async () => {
    (api.get as jest.Mock).mockResolvedValue({ data: { results: [
      { id: "osm:N1", name: "Shaniwar Wada", area: "Kasba Peth", city: "Pune", state: "Maharashtra", country: "India",
        country_code: "IN", latitude: 18.5195, longitude: 73.8553, type: "attraction", display_address: "Shaniwar Wada, Pune" },
    ] } });
    const list = await searchLocations("shaniwar", { latitude: 18.52123, longitude: 73.85678 });
    expect(api.get).toHaveBeenCalledWith("/location/search",
      expect.objectContaining({ params: { q: "shaniwar", limit: 8, lat: "18.5", lon: "73.9" } }));
    expect(list[0]).toMatchObject({ id: "osm:N1", name: "Shaniwar Wada", city: "Pune", countryCode: "IN", latitude: 18.5195 });
  });

  it("does not call the API for very short input and surfaces failures", async () => {
    expect(await searchLocations("p")).toEqual([]);
    expect(api.get).not.toHaveBeenCalled();
    (api.get as jest.Mock).mockRejectedValue(new Error("503"));
    await expect(searchLocations("pune")).rejects.toThrow("503");
  });
});
