/**
 * LocationContext.tsx
 * Single source of truth for the traveler's location across TrustTrip.
 *
 * - GPS is read only when needed: on launch (if permission was already granted), when the
 *   user taps refresh / "use my location", and when the app returns to the foreground with
 *   a GPS fix older than 15 minutes. There is no continuous tracking.
 * - Permission is never requested on launch; the Home screen explains why location is needed
 *   and asks from a button (detectGpsLocation(true)).
 * - A manually confirmed place is respected until the user changes it or asks for GPS.
 * - The chosen/detected place is saved on this phone and on the server
 *   (/location/preference) so it survives restarts and reinstalls; it is cleared on logout.
 * - Every place shown comes from GPS + a geocoder or from the user's own confirmation.
 */

import React, { createContext, useCallback, useContext, useEffect, useRef, useState, ReactNode } from 'react';
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import api from '../config/api';
import { useAuth } from './AuthContext';
import locationService, { DetectFailure, ReverseGeocodeResult } from '../services/locationService';
import type { ActiveLocation, LocationCoordinates, GpsStatusMode, LocationPermissionState, LocationType } from '../services/types';

export type FallbackReason = DetectFailure | 'network_failure' | null;

export type PlaceInput = {
  latitude: number;
  longitude: number;
  name: string;
  address?: string;
  area?: string;
  city?: string;
  state?: string;
  country?: string;
  countryCode?: string;
  postcode?: string;
};

interface LocationContextValue {
  activeLocation: ActiveLocation | null;
  locationType: LocationType;
  gpsStatus: GpsStatusMode;
  isDetecting: boolean;
  isManual: boolean;
  manualLocation: ActiveLocation | null;
  gpsCoordinates: LocationCoordinates | null;
  permissionState: LocationPermissionState;
  /** Why the last GPS attempt failed (null when it succeeded or none was made). */
  lastError: FallbackReason;
  fallbackVisible: boolean;
  fallbackReason: FallbackReason;
  detectGpsLocation: (force?: boolean, showFallbackOnError?: boolean) => Promise<boolean>;
  retryGps: () => Promise<boolean>;
  setManualLocation: (loc: PlaceInput) => Promise<void>;
  clearManualLocation: () => Promise<void>;
  openManualLocationSelection: () => void;
  continueWithoutLocation: () => void;
  showFallback: (reason?: FallbackReason) => void;
  dismissFallback: () => void;
  openSettings: () => Promise<void>;
}

const STORAGE_MANUAL_LOCATION_KEY = '@trusttrip_manual_location';
const STORAGE_LOCATION_MODE_KEY = '@trusttrip_location_mode';
const STORAGE_LAST_GPS_KEY = '@trusttrip_last_gps_location';
const GPS_REFRESH_AFTER_MS = 15 * 60 * 1000;
const SERVER_SAVE_MIN_MOVE_M = 500;
const SERVER_SAVE_MIN_INTERVAL_MS = 30 * 60 * 1000;
const CHECK_IN_EVERY_MS = 10 * 60 * 1000; // crowd check-in while the app is open
const CHECK_IN_MIN_GAP_MS = 2 * 60 * 1000;

const LocationContext = createContext<LocationContextValue | undefined>(undefined);

const metersBetween = (a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }) => {
  const R = 6371000;
  const dLat = ((b.latitude - a.latitude) * Math.PI) / 180;
  const dLon = ((b.longitude - a.longitude) * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a.latitude * Math.PI) / 180) * Math.cos((b.latitude * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

const toActive = (p: PlaceInput | ReverseGeocodeResult & { latitude: number; longitude: number }, source: 'GPS' | 'MANUAL',
  extra: Partial<ActiveLocation> = {}): ActiveLocation => ({
  latitude: p.latitude,
  longitude: p.longitude,
  name: p.name,
  address: p.address,
  locality: [p.city, p.state].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(', ') || undefined,
  area: p.area,
  city: p.city,
  state: p.state,
  country: p.country,
  countryCode: p.countryCode,
  postcode: p.postcode,
  resolved: 'resolved' in p ? (p as ReverseGeocodeResult).resolved : true,
  source,
  timestamp: Date.now(),
  ...extra,
});

/** Server row (snake_case) -> ActiveLocation */
const fromServer = (row: any): ActiveLocation =>
  toActive(
    {
      latitude: Number(row.latitude),
      longitude: Number(row.longitude),
      name: row.name,
      address: row.display_address || undefined,
      area: row.area || undefined,
      city: row.city || undefined,
      state: row.state || undefined,
      country: row.country || undefined,
      countryCode: row.country_code || undefined,
      postcode: row.postcode || undefined,
    },
    row.source === 'gps' ? 'GPS' : 'MANUAL',
    { accuracy: row.accuracy_m ?? null, timestamp: row.updated_at ? Date.parse(row.updated_at) : Date.now() }
  );

const toServer = (loc: ActiveLocation) => ({
  source: loc.source === 'GPS' ? 'gps' : 'manual',
  latitude: loc.latitude,
  longitude: loc.longitude,
  accuracy_m: loc.accuracy ?? null,
  name: loc.name,
  area: loc.area,
  city: loc.city,
  state: loc.state,
  country: loc.country,
  country_code: loc.countryCode,
  postcode: loc.postcode,
  display_address: loc.address,
});

export const LocationProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const { isAuthenticated } = useAuth();
  const [activeLocation, setActiveLocation] = useState<ActiveLocation | null>(null);
  const [manualLocation, setManualLocationState] = useState<ActiveLocation | null>(null);
  const [gpsCoordinates, setGpsCoordinates] = useState<LocationCoordinates | null>(null);
  const [isManual, setIsManual] = useState(false);
  const [isDetecting, setIsDetecting] = useState(false);
  const [gpsStatus, setGpsStatus] = useState<GpsStatusMode>('SEARCHING');
  const [permissionState, setPermissionState] = useState<LocationPermissionState>('not-requested');
  const [lastError, setLastError] = useState<FallbackReason>(null);
  const [fallbackVisible, setFallbackVisible] = useState(false);
  const [fallbackReason, setFallbackReason] = useState<FallbackReason>(null);

  const isManualRef = useRef(false);
  const detectingRef = useRef(false);
  const activeRef = useRef<ActiveLocation | null>(null);
  const lastServerSave = useRef<{ at: number; loc: ActiveLocation } | null>(null);
  const wasAuthenticated = useRef(false);
  isManualRef.current = isManual;
  activeRef.current = activeLocation;

  const saveToServer = useCallback(async (loc: ActiveLocation, force = false) => {
    const last = lastServerSave.current;
    if (!force && last && last.loc.source === loc.source &&
        Date.now() - last.at < SERVER_SAVE_MIN_INTERVAL_MS && metersBetween(last.loc, loc) < SERVER_SAVE_MIN_MOVE_M) {
      return;
    }
    try {
      await api.put('/location/preference', toServer(loc), { timeout: 15000 });
      lastServerSave.current = { at: Date.now(), loc };
    } catch (err) {
      console.log('[LocationContext] saving location to server failed (kept on phone):', err);
    }
  }, []);

  /** One explicit GPS detection. `askPermission` must only be true after explaining why. */
  const detectGpsLocation = useCallback(
    async (force: boolean = false, showFallbackOnError: boolean = true): Promise<boolean> => {
      if (detectingRef.current) return false;
      detectingRef.current = true;
      setIsDetecting(true);
      if (!isManualRef.current || force) setGpsStatus('SEARCHING');
      try {
        const result = await locationService.detectCurrentPosition(force || showFallbackOnError);
        setPermissionState(await locationService.getLocationPermissionState());
        if (!result.ok) {
          setLastError(result.reason);
          setGpsStatus(
            result.reason === 'gps_disabled' ? 'OFF' : result.reason === 'permission_denied' ? 'PERMISSION_DENIED' : 'ERROR'
          );
          if (isManualRef.current && !force) setGpsStatus('MANUAL');
          if (showFallbackOnError && (force || !isManualRef.current)) {
            setFallbackReason(result.reason);
            setFallbackVisible(true);
          }
          return false;
        }

        const coords = result.coords;
        setGpsCoordinates(coords);
        setLastError(null);
        if (isManualRef.current && !force) {
          setGpsStatus('MANUAL'); // keep the user's chosen place
          return true;
        }

        const place = await locationService.reverseGeocodeCoords(coords.latitude, coords.longitude);
        const gpsLoc = toActive({ ...place, latitude: coords.latitude, longitude: coords.longitude }, 'GPS', {
          accuracy: coords.accuracy ?? null,
        });
        setActiveLocation(gpsLoc);
        setIsManual(false);
        setGpsStatus('ACTIVE');
        setFallbackVisible(false);
        setFallbackReason(null);
        await Promise.all([
          AsyncStorage.setItem(STORAGE_LOCATION_MODE_KEY, 'gps'),
          AsyncStorage.setItem(STORAGE_LAST_GPS_KEY, JSON.stringify(gpsLoc)),
        ]).catch(() => {});
        if (gpsLoc.resolved !== false) saveToServer(gpsLoc, force);
        return true;
      } catch (error) {
        console.log('[LocationContext] detectGpsLocation error:', error);
        setLastError('unavailable');
        setGpsStatus(isManualRef.current ? 'MANUAL' : 'ERROR');
        if (showFallbackOnError && !isManualRef.current) {
          setFallbackReason('unavailable');
          setFallbackVisible(true);
        }
        return false;
      } finally {
        detectingRef.current = false;
        setIsDetecting(false);
      }
    },
    [saveToServer]
  );

  // Startup: restore what the user chose/last saw, then refresh GPS only if already permitted
  useEffect(() => {
    (async () => {
      try {
        const [savedManual, savedMode, savedGps] = await Promise.all([
          AsyncStorage.getItem(STORAGE_MANUAL_LOCATION_KEY),
          AsyncStorage.getItem(STORAGE_LOCATION_MODE_KEY),
          AsyncStorage.getItem(STORAGE_LAST_GPS_KEY),
        ]);
        const manual = savedManual ? (JSON.parse(savedManual) as ActiveLocation) : null;
        if (manual && typeof manual.latitude === 'number') setManualLocationState(manual);
        if (savedMode === 'manual' && manual) {
          setActiveLocation(manual);
          setIsManual(true);
          isManualRef.current = true;
          setGpsStatus('MANUAL');
          setPermissionState(await locationService.getLocationPermissionState());
          return;
        }
        const lastGps = savedGps ? (JSON.parse(savedGps) as ActiveLocation) : null;
        if (lastGps && typeof lastGps.latitude === 'number') setActiveLocation(lastGps); // shown with its age until refreshed
        const perm = await locationService.getLocationPermissionState();
        setPermissionState(perm);
        if (perm === 'granted') {
          await detectGpsLocation(false, false);
        } else {
          const denied = perm === 'denied' || perm === 'denied-forever';
          setGpsStatus(denied ? 'PERMISSION_DENIED' : 'OFF');
          if (denied) setLastError('permission_denied');
        }
      } catch (err) {
        console.log('[LocationContext] init error (non-fatal):', err);
        setGpsStatus('OFF');
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // After sign-in: adopt the server-saved location when this phone has none (e.g. reinstall).
  // After sign-out: forget the location on this phone.
  useEffect(() => {
    if (isAuthenticated) {
      wasAuthenticated.current = true;
      (async () => {
        try {
          const res = await api.get('/location/preference', { timeout: 15000 });
          const row = res.data?.location;
          if (!row) {
            if (activeRef.current && activeRef.current.resolved !== false) saveToServer(activeRef.current, true);
            return;
          }
          const server = fromServer(row);
          lastServerSave.current = { at: Date.now(), loc: server };
          if (!activeRef.current) {
            setActiveLocation(server);
            if (server.source === 'MANUAL') {
              setManualLocationState(server);
              setIsManual(true);
              setGpsStatus('MANUAL');
              await AsyncStorage.multiSet([
                [STORAGE_MANUAL_LOCATION_KEY, JSON.stringify(server)],
                [STORAGE_LOCATION_MODE_KEY, 'manual'],
              ]);
            }
          }
        } catch {
          // offline: keep the phone's copy
        }
      })();
    } else if (wasAuthenticated.current) {
      wasAuthenticated.current = false;
      AsyncStorage.multiRemove([STORAGE_MANUAL_LOCATION_KEY, STORAGE_LOCATION_MODE_KEY, STORAGE_LAST_GPS_KEY]).catch(() => {});
      setActiveLocation(null);
      setManualLocationState(null);
      setIsManual(false);
      lastServerSave.current = null;
    }
  }, [isAuthenticated, saveToServer]);

  // Coordinates are known but no address yet (offline / geocoder down): retry the lookup
  // without touching GPS, a few times, 20 s apart
  const unresolvedKey =
    activeLocation && activeLocation.resolved === false ? `${activeLocation.latitude},${activeLocation.longitude}` : null;
  useEffect(() => {
    if (!unresolvedKey) return;
    let attempts = 0;
    let cancelled = false;
    const tryAgain = async () => {
      const loc = activeRef.current;
      if (cancelled || !loc || loc.resolved !== false) return;
      const place = await locationService.reverseGeocodeCoords(loc.latitude, loc.longitude);
      if (cancelled || !place.resolved) return;
      const named = toActive({ ...place, latitude: loc.latitude, longitude: loc.longitude }, loc.source === 'GPS' ? 'GPS' : 'MANUAL', {
        accuracy: loc.accuracy ?? null,
        timestamp: loc.timestamp,
      });
      setActiveLocation(named);
      if (named.source === 'GPS') {
        AsyncStorage.setItem(STORAGE_LAST_GPS_KEY, JSON.stringify(named)).catch(() => {});
        saveToServer(named, true);
      }
    };
    tryAgain();
    const timer = setInterval(() => {
      attempts += 1;
      if (attempts > 3) clearInterval(timer);
      else tryAgain();
    }, 20000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [unresolvedKey, saveToServer]);

  // Crowd check-in: while the app is open and on GPS, report the position every few minutes so
  // crowd zones and the safety team see who is where. Never prompts for permission.
  const lastCheckIn = useRef(0);
  const checkIn = useCallback(async () => {
    if (!isAuthenticated || isManualRef.current || Date.now() - lastCheckIn.current < CHECK_IN_MIN_GAP_MS) return;
    try {
      if ((await locationService.getLocationPermissionState()) !== 'granted') return;
      const fix = (await locationService.getLastKnownLocation(5 * 60 * 1000)) || (await locationService.getCurrentLocation());
      if (!fix) return;
      lastCheckIn.current = Date.now();
      await api.post(
        '/crowd/location-update',
        { latitude: fix.latitude, longitude: fix.longitude, accuracy: fix.accuracy ?? null },
        { timeout: 15000 }
      );
    } catch (err) {
      console.log('[LocationContext] crowd check-in failed (will retry later):', err);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    if (!isAuthenticated) return;
    checkIn();
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') checkIn();
    }, CHECK_IN_EVERY_MS);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') checkIn();
    });
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [isAuthenticated, checkIn]);

  // Back in the foreground with an old GPS fix: refresh once (no permission prompt)
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      const loc = activeRef.current;
      if (state === 'active' && !isManualRef.current && (!loc || Date.now() - (loc.timestamp || 0) > GPS_REFRESH_AFTER_MS)) {
        locationService.getLocationPermissionState().then((perm) => {
          if (perm === 'granted') detectGpsLocation(false, false);
        });
      }
    });
    return () => sub.remove();
  }, [detectGpsLocation]);

  const setManualLocation = useCallback(async (loc: PlaceInput) => {
    const manualLoc = toActive(loc, 'MANUAL');
    setManualLocationState(manualLoc);
    setActiveLocation(manualLoc);
    setIsManual(true);
    isManualRef.current = true;
    setGpsStatus('MANUAL');
    setFallbackVisible(false);
    setFallbackReason(null);
    try {
      await AsyncStorage.multiSet([
        [STORAGE_MANUAL_LOCATION_KEY, JSON.stringify(manualLoc)],
        [STORAGE_LOCATION_MODE_KEY, 'manual'],
      ]);
    } catch (err) {
      console.log('[LocationContext] Error saving manual location:', err);
    }
    saveToServer(manualLoc, true);
  }, [saveToServer]);

  /** Leave the manual place and use GPS again (asks for permission if needed). */
  const clearManualLocation = useCallback(async () => {
    await AsyncStorage.multiRemove([STORAGE_MANUAL_LOCATION_KEY]).catch(() => {});
    await AsyncStorage.setItem(STORAGE_LOCATION_MODE_KEY, 'gps').catch(() => {});
    setManualLocationState(null);
    setIsManual(false);
    isManualRef.current = false;
    await detectGpsLocation(true, true);
  }, [detectGpsLocation]);

  const retryGps = useCallback(() => detectGpsLocation(true, true), [detectGpsLocation]);

  const showFallback = useCallback((reason: FallbackReason = 'unavailable') => {
    setFallbackReason(reason);
    setFallbackVisible(true);
  }, []);
  const dismissFallback = useCallback(() => {
    setFallbackVisible(false);
    setFallbackReason(null);
  }, []);
  const continueWithoutLocation = dismissFallback;
  const openManualLocationSelection = dismissFallback;
  const openSettings = useCallback(async () => {
    await locationService.openLocationSettings();
  }, []);

  const locationType: LocationType = !activeLocation
    ? 'none'
    : isManual || activeLocation.source === 'MANUAL'
    ? 'manual'
    : 'gps';

  return (
    <LocationContext.Provider
      value={{
        activeLocation,
        locationType,
        gpsStatus,
        isDetecting,
        isManual,
        manualLocation,
        gpsCoordinates,
        permissionState,
        lastError,
        fallbackVisible,
        fallbackReason,
        detectGpsLocation,
        retryGps,
        setManualLocation,
        clearManualLocation,
        openManualLocationSelection,
        continueWithoutLocation,
        showFallback,
        dismissFallback,
        openSettings,
      }}
    >
      {children}
    </LocationContext.Provider>
  );
};

export const useLocationContext = (): LocationContextValue => {
  const context = useContext(LocationContext);
  if (!context) {
    throw new Error('useLocationContext must be used within a LocationProvider');
  }
  return context;
};

export default LocationContext;
