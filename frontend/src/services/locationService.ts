/**
 * Location Service
 * Handles GPS location tracking, manual geocoding, and communication with backend.
 * Production-ready: never crashes or blocks UI on GPS failure.
 */

import * as Location from 'expo-location';
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import api from '../config/api';
import type {
  LocationCoordinates,
  LocationPermissionState,
  LocationUpdateResponse,
  LocationTrackingConfig,
  ActiveLocation,
} from './types';

// Default configuration
const DEFAULT_CONFIG: LocationTrackingConfig = {
  updateIntervalMs: 60000, // 60 seconds between updates
  foregroundTracking: true,
  backgroundTracking: false,
};

/**
 * Check if system location services (GPS) are enabled on the device
 */
export const isLocationServicesEnabled = async (): Promise<boolean> => {
  try {
    return await Location.hasServicesEnabledAsync();
  } catch (error) {
    console.log('[LocationService] hasServicesEnabledAsync check error:', error);
    return false;
  }
};

/**
 * Get current permission state
 */
export const getLocationPermissionState = async (): Promise<LocationPermissionState> => {
  try {
    const { status } = await Location.getForegroundPermissionsAsync();

    if (status === 'granted') {
      return 'granted';
    } else if (status === 'denied') {
      return 'denied';
    } else if (status === 'undetermined') {
      return 'not-requested';
    }

    return 'denied-forever';
  } catch (error) {
    console.log('[LocationService] Error checking location permission:', error);
    return 'denied';
  }
};

/**
 * Request foreground location permission
 */
export const requestLocationPermission = async (): Promise<LocationPermissionState> => {
  try {
    const { status } = await Location.requestForegroundPermissionsAsync();

    if (status === 'granted') {
      return 'granted';
    } else if (status === 'denied') {
      return 'denied';
    }

    return 'denied-forever';
  } catch (error) {
    console.log('[LocationService] Error requesting location permission:', error);
    return 'denied';
  }
};

/**
 * Get last known GPS coordinates (fast, low battery, instant fallback)
 */
export const getLastKnownLocation = async (maxAgeMs: number = 10 * 60 * 1000): Promise<LocationCoordinates | null> => {
  try {
    // An old cached position would show the traveler somewhere they no longer are
    const location = await Location.getLastKnownPositionAsync({ maxAge: maxAgeMs });
    if (!location) return null;

    return {
      latitude: location.coords.latitude,
      longitude: location.coords.longitude,
      accuracy: location.coords.accuracy,
      altitude: location.coords.altitude,
      altitudeAccuracy: location.coords.altitudeAccuracy ?? null,
      heading: location.coords.heading,
      speed: location.coords.speed,
    };
  } catch (error) {
    console.log('[LocationService] Error getting last known location (non-fatal):', error);
    return null;
  }
};

const toCoords = (location: Location.LocationObject): LocationCoordinates => ({
  latitude: location.coords.latitude,
  longitude: location.coords.longitude,
  accuracy: location.coords.accuracy,
  altitude: location.coords.altitude,
  altitudeAccuracy: location.coords.altitudeAccuracy ?? null,
  heading: location.coords.heading,
  speed: location.coords.speed,
});

/** Target accuracy (meters) at which we stop sampling and accept the fix. */
const TARGET_ACCURACY_M = 20;
/** How long to keep refining a fix before returning the best sample. */
const PRECISE_FIX_TIMEOUT_MS = 12000;
/** A cached fix younger than this and at least this accurate is good enough to use immediately. */
const FRESH_FIX_MAX_AGE_MS = 30000;

/**
 * On Android, ask the user to switch on Google "Location Accuracy" (Wi-Fi + cell assisted GPS).
 * Without it the device often reports coarse, network-only positions hundreds of meters off.
 */
let highAccuracyPrompted = false;
const ensureHighAccuracyMode = async () => {
  if (Platform.OS !== 'android' || highAccuracyPrompted) return;
  highAccuracyPrompted = true; // ask at most once per app session
  try {
    await Location.enableNetworkProviderAsync();
  } catch {
    // User declined - continue with GPS only
  }
};

/**
 * Sample high-accuracy positions for a few seconds and return the most accurate one.
 * A single getCurrentPositionAsync call frequently returns the first (coarse) fix.
 */
const getPreciseFix = (): Promise<LocationCoordinates | null> =>
  new Promise((resolve) => {
    let best: LocationCoordinates | null = null;
    let subscription: Location.LocationSubscription | null = null;
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      subscription?.remove();
      resolve(best);
    };

    const timer = setTimeout(finish, PRECISE_FIX_TIMEOUT_MS);

    Location.watchPositionAsync(
      { accuracy: Location.Accuracy.BestForNavigation, timeInterval: 1000, distanceInterval: 0 },
      (location) => {
        const coords = toCoords(location);
        if (!best || (coords.accuracy ?? Infinity) < (best.accuracy ?? Infinity)) best = coords;
        if ((coords.accuracy ?? Infinity) <= TARGET_ACCURACY_M) finish();
      }
    )
      .then((sub) => {
        subscription = sub;
        if (settled) sub.remove();
      })
      .catch((error) => {
        console.log('[LocationService] precise fix watch error:', error);
        finish();
      });
  });

/**
 * Get current GPS coordinates safely and as precisely as the device allows.
 * Never throws blocking errors, never hangs, and never returns fake coordinates.
 */
export const getCurrentLocation = async (): Promise<LocationCoordinates | null> => {
  try {
    // 1. Check if device location services are turned on
    const isEnabled = await isLocationServicesEnabled();
    if (!isEnabled) {
      console.log('[LocationService] Location services disabled on device.');
      return null;
    }

    // 2. Check permission
    const permission = await getLocationPermissionState();
    if (permission !== 'granted') {
      console.log('[LocationService] Location permission not granted:', permission);
      return null;
    }

    await ensureHighAccuracyMode();

    // 3. A very recent, accurate cached fix can be used immediately
    try {
      const cached = await Location.getLastKnownPositionAsync({
        maxAge: FRESH_FIX_MAX_AGE_MS,
        requiredAccuracy: TARGET_ACCURACY_M,
      });
      if (cached) return toCoords(cached);
    } catch {
      // ignore - fall through to a live fix
    }

    // 4. Refine a live high-accuracy fix (returns the best sample within the time budget)
    const precise = await getPreciseFix();
    if (precise) return precise;

    // 5. Last resort: one-shot high accuracy read, then any last known position
    try {
      const single = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
      if (single) return toCoords(single);
    } catch {
      // ignore
    }
    return await getLastKnownLocation();
  } catch (error) {
    console.log('[LocationService] getCurrentLocation non-fatal notice, trying last known position:', error);
    return await getLastKnownLocation();
  }
};

export type DetectFailure = 'gps_disabled' | 'permission_denied' | 'timeout' | 'unavailable';
export type DetectResult = { ok: true; coords: LocationCoordinates } | { ok: false; reason: DetectFailure };

/** Overall budget for one detection, so the UI never waits forever. */
export const DETECT_TIMEOUT_MS = 25000;

/**
 * One explicit GPS detection with a clear failure reason. Requests permission only when
 * `askPermission` is true (i.e. after the app has explained why location is needed).
 */
export const detectCurrentPosition = async (askPermission: boolean): Promise<DetectResult> => {
  if (!(await isLocationServicesEnabled())) return { ok: false, reason: 'gps_disabled' };
  let perm = await getLocationPermissionState();
  if (perm !== 'granted' && askPermission) perm = await requestLocationPermission();
  if (perm !== 'granted') return { ok: false, reason: 'permission_denied' };

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), DETECT_TIMEOUT_MS);
  });
  try {
    const result = await Promise.race([getCurrentLocation(), timeout]);
    if (result === 'timeout') return { ok: false, reason: 'timeout' };
    if (!result || typeof result.latitude !== 'number' || typeof result.longitude !== 'number') {
      return { ok: false, reason: 'unavailable' };
    }
    return { ok: true, coords: result };
  } catch {
    return { ok: false, reason: 'unavailable' };
  } finally {
    if (timer) clearTimeout(timer);
  }
};

/**
 * Watch location changes (for continuous tracking)
 */
export const watchLocation = (
  onLocationChange: (coords: LocationCoordinates) => void,
  onError: (error: Error) => void,
  config: Partial<LocationTrackingConfig> = {}
): (() => void) => {
  const settings = { ...DEFAULT_CONFIG, ...config };
  let unsubscribeFn: (() => void) | null = null;
  let cancelled = false;

  Location.watchPositionAsync(
    {
      accuracy: Location.Accuracy.High,
      timeInterval: settings.updateIntervalMs,
      distanceInterval: 10,
    },
    (location) => {
      onLocationChange(toCoords(location));
    }
  )
    .then((subscription) => {
      // Caller may have unsubscribed before the watch finished starting
      if (cancelled) subscription.remove();
      else unsubscribeFn = () => subscription.remove();
    })
    .catch((error) => {
      console.log('[LocationService] watchLocation notice:', error);
      onError(error instanceof Error ? error : new Error(String(error)));
    });

  return () => {
    cancelled = true;
    if (unsubscribeFn) {
      unsubscribeFn();
    }
  };
};

/** Structured address for a point. Every field comes from a geocoder; nothing is guessed. */
export type ReverseGeocodeResult = {
  name: string;
  address: string;
  /** "City, State" for display, e.g. "Ichalkaranji, Maharashtra" */
  locality?: string;
  area?: string;
  city?: string;
  state?: string;
  country?: string;
  countryCode?: string;
  postcode?: string;
  /** false when no geocoder could describe the point (only coordinates are known) */
  resolved: boolean;
  provider?: string;
};

// Google "plus codes" (e.g. PCFP+6Q4) are returned as place names on Android; they are not human readable
const PLUS_CODE = /^[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,3}/i;
const isMeaningfulName = (value?: string | null) =>
  !!value && !/^[0-9\s/-]+$/.test(value) && !PLUS_CODE.test(value.trim());

const joinLocality = (city?: string | null, region?: string | null) =>
  [city, region].filter(Boolean).filter((v, i, arr) => arr.indexOf(v) === i).join(', ') || undefined;

const uniqueJoin = (parts: (string | null | undefined)[]) =>
  parts.filter(Boolean).filter((v, i, arr) => arr.indexOf(v) === i).join(', ');

/** Map a backend /location place into the app's shape. */
export const fromServerPlace = (p: any): ReverseGeocodeResult => ({
  name: p.name,
  address: p.display_address || uniqueJoin([p.name, p.area, p.city, p.state, p.country]),
  locality: joinLocality(p.city, p.state),
  area: p.area || undefined,
  city: p.city || undefined,
  state: p.state || undefined,
  country: p.country || undefined,
  countryCode: p.country_code || undefined,
  postcode: p.postcode || undefined,
  resolved: true,
  provider: p.provider,
});

/** OpenStreetMap reverse geocoding through the TrustTrip API (Nominatim, Photon fallback). */
const reverseGeocodeServer = async (latitude: number, longitude: number): Promise<ReverseGeocodeResult | null> => {
  try {
    const res = await api.get('/location/reverse', { params: { lat: latitude, lon: longitude }, timeout: 15000 });
    return res.data?.place ? fromServerPlace(res.data.place) : null;
  } catch {
    return null;
  }
};

/**
 * Reverse geocode coordinates into city / area / state / country. Uses the phone's geocoder
 * first (fast, on device) and the TrustTrip API (OpenStreetMap) when the phone has no answer.
 * When nothing can describe the point, `resolved` is false and only coordinates are shown.
 */
export const reverseGeocodeCoords = async (latitude: number, longitude: number): Promise<ReverseGeocodeResult> => {
  try {
    const results = await Location.reverseGeocodeAsync({ latitude, longitude });
    const place = results?.[0];
    if (place && place.city && place.country) {
      const meaningfulName = isMeaningfulName(place.name) && place.name !== place.street ? place.name : null;
      const street = place.street ? (place.streetNumber ? `${place.streetNumber} ${place.street}` : place.street) : null;
      const area = place.district || (place.subregion !== place.city ? place.subregion : null) || undefined;
      return {
        name: meaningfulName || street || area || place.city,
        address: uniqueJoin([meaningfulName, street, area, place.city, place.region, place.postalCode, place.country]),
        locality: joinLocality(place.city, place.region),
        area: area || undefined,
        city: place.city,
        state: place.region || undefined,
        country: place.country,
        countryCode: place.isoCountryCode || undefined,
        postcode: place.postalCode || undefined,
        resolved: true,
        provider: 'Device geocoder',
      };
    }
  } catch (error) {
    console.log('[LocationService] device reverse geocode unavailable:', error);
  }

  const server = await reverseGeocodeServer(latitude, longitude);
  if (server) return server;

  return {
    name: 'Unnamed location',
    address: `${latitude.toFixed(4)}, ${longitude.toFixed(4)}`,
    resolved: false,
  };
};

export interface LocationSearchResult {
  id: string;
  name: string;
  address: string;
  area?: string;
  city?: string;
  state?: string;
  country?: string;
  countryCode?: string;
  postcode?: string;
  latitude: number;
  longitude: number;
  type?: string;
}

/**
 * Place search (city, area, landmark, street, address or postcode) through the TrustTrip API
 * (Photon / Nominatim, OpenStreetMap data). Throws on network/API failure so the screen can
 * tell "no matches" apart from "search unavailable".
 */
export const searchLocations = async (
  query: string,
  bias?: { latitude: number; longitude: number } | null,
  signal?: AbortSignal
): Promise<LocationSearchResult[]> => {
  const q = query.trim();
  if (q.length < 2) return [];
  const params: Record<string, string | number> = { q, limit: 8 };
  if (bias) {
    params.lat = bias.latitude.toFixed(1); // ~10 km is enough to rank nearby results first
    params.lon = bias.longitude.toFixed(1);
  }
  const res = await api.get('/location/search', { params, timeout: 15000, signal });
  const list: any[] = Array.isArray(res.data?.results) ? res.data.results : [];
  return list.map((p) => {
    const place = fromServerPlace(p);
    return {
      id: String(p.id),
      name: place.name,
      address: place.address,
      area: place.area,
      city: place.city,
      state: place.state,
      country: place.country,
      countryCode: place.countryCode,
      postcode: place.postcode,
      latitude: Number(p.latitude),
      longitude: Number(p.longitude),
      type: p.type || undefined,
    };
  });
};

/**
 * Send location to backend
 */
export const sendLocationToBackend = async (
  coordinates: { latitude: number; longitude: number; accuracy?: number | null }
): Promise<LocationUpdateResponse> => {
  try {
    const userStr = await AsyncStorage.getItem('user');
    if (!userStr) {
      return {
        success: false,
        message: 'User not authenticated',
      };
    }

    const user: any = JSON.parse(userStr);
    const userId = user.id || user.user_id;
    if (!userId) {
      return {
        success: false,
        message: 'Invalid user ID',
      };
    }

    const response = await api.post<LocationUpdateResponse>('/crowd/location-update', {
      user_id: userId,
      latitude: coordinates.latitude,
      longitude: coordinates.longitude,
      accuracy: coordinates.accuracy ?? 15,
    });

    return response.data;
  } catch (error) {
    console.log('[LocationService] Error sending location to backend (non-critical):', error);
    const errorMessage = error instanceof Error ? error.message : String(error);
    return {
      success: false,
      message: `Failed to send location: ${errorMessage}`,
    };
  }
};

/**
 * Complete location tracking flow:
 * 1. Check/request permission
 * 2. Get current location
 * 3. Send to backend
 */
export const trackAndSendLocation = async (
  config: Partial<LocationTrackingConfig> = {}
): Promise<{
  success: boolean;
  location: LocationCoordinates | null;
  backendResponse: LocationUpdateResponse | null;
  error: string | null;
}> => {
  try {
    const permissionState = await getLocationPermissionState();

    if (permissionState !== 'granted') {
      return {
        success: false,
        location: null,
        backendResponse: null,
        error: 'Location permission not granted',
      };
    }

    const location = await getCurrentLocation();

    if (!location) {
      return {
        success: false,
        location: null,
        backendResponse: null,
        error: 'Unable to detect location',
      };
    }

    const backendResponse = await sendLocationToBackend(location);

    return {
      success: backendResponse.success,
      location,
      backendResponse,
      error: backendResponse.success ? null : backendResponse.message,
    };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    return {
      success: false,
      location: null,
      backendResponse: null,
      error: errorMessage,
    };
  }
};

export const openLocationSettings = async (): Promise<void> => {
  try {
    const { Linking } = require('react-native');
    await Linking.openSettings();
  } catch (error) {
    console.log('[LocationService] Error opening settings:', error);
  }
};

export default {
  isLocationServicesEnabled,
  getLocationPermissionState,
  requestLocationPermission,
  getCurrentLocation,
  detectCurrentPosition,
  getLastKnownLocation,
  watchLocation,
  reverseGeocodeCoords,
  searchLocations,
  sendLocationToBackend,
  trackAndSendLocation,
  openLocationSettings,
};
