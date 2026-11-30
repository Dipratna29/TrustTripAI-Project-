import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useIsFocused } from "@react-navigation/native";
import AppIcon from "../common/AppIcon";
import { fetchWeather, getCachedWeather, Weather } from "../../services/placesService";
import { colors } from "../../theme";

const AUTO_REFRESH_MS = 15 * 60 * 1000;
const STALE_AFTER_MS = 30 * 60 * 1000;

const ICON: Record<string, string> = {
  sunny: "sunny", "partly-sunny": "partly-sunny", cloudy: "cloudy", rainy: "rainy", thunderstorm: "thunderstorm", snow: "snow",
};

const hhmm = (local?: string | null) => (local && local.length >= 16 ? local.slice(11, 16) : null);
const timeAgo = (ts: number) => {
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h ago` : new Date(ts).toLocaleString();
};
const uvLabel = (uv: number) => (uv < 3 ? "Low" : uv < 6 ? "Moderate" : uv < 8 ? "High" : uv < 11 ? "Very high" : "Extreme");

type State = "idle" | "loading" | "ok" | "error";

/** Live weather for the active location (Open-Meteo, MET Norway fallback, server + phone cache). */
export default function WeatherCard({ latitude, longitude, refreshKey }: {
  latitude?: number | null;
  longitude?: number | null;
  refreshKey: number;
}) {
  const isFocused = useIsFocused();
  const [weather, setWeather] = useState<Weather | null>(null);
  const [state, setState] = useState<State>("idle");
  const [offline, setOffline] = useState(false);
  const inFlight = useRef(false);

  const load = useCallback(
    async (force: boolean) => {
      if (latitude == null || longitude == null || inFlight.current) return;
      inFlight.current = true;
      setState((s) => (s === "ok" ? s : "loading"));
      try {
        const w = await fetchWeather(latitude, longitude, force);
        setWeather(w);
        setOffline(false);
        setState("ok");
      } catch {
        const cached = await getCachedWeather();
        // Only reuse a cached reading for (roughly) the same place
        if (cached && Math.abs(cached.latitude - latitude) < 0.05 && Math.abs(cached.longitude - longitude) < 0.05) {
          setWeather(cached);
          setOffline(true);
          setState("ok");
        } else {
          setWeather(null);
          setState("error");
        }
      } finally {
        inFlight.current = false;
      }
    },
    [latitude, longitude]
  );

  // New location (rounded to ~1 km) -> fetch; pull-to-refresh -> force
  const placeKey = latitude != null && longitude != null ? `${latitude.toFixed(2)},${longitude.toFixed(2)}` : "";
  useEffect(() => {
    if (placeKey) load(false);
  }, [placeKey, load]);
  useEffect(() => {
    if (refreshKey > 0) load(true);
  }, [refreshKey, load]);
  // Periodic refresh only while Home is visible (the server caches 10 min per area)
  useEffect(() => {
    if (!isFocused || !placeKey) return;
    const t = setInterval(() => load(false), AUTO_REFRESH_MS);
    return () => clearInterval(t);
  }, [isFocused, placeKey, load]);

  if (latitude == null || longitude == null) {
    return (
      <View style={styles.card}>
        <Text style={styles.heading}>Weather</Text>
        <Text style={styles.muted}>Set your location to see live weather.</Text>
      </View>
    );
  }

  if (state === "loading" && !weather) {
    return (
      <View style={[styles.card, styles.center]} accessibilityLabel="Loading weather">
        <View style={styles.skelLine} />
        <View style={[styles.skelLine, { width: "40%" }]} />
        <ActivityIndicator color={colors.primary} style={{ marginTop: 8 }} />
      </View>
    );
  }

  if (state === "error" || !weather) {
    return (
      <View style={styles.card}>
        <Text style={styles.heading}>Weather</Text>
        <Text style={styles.muted}>Weather is unavailable right now (both weather services failed or you're offline).</Text>
        <TouchableOpacity onPress={() => load(true)} style={styles.retry} accessibilityRole="button">
          <Text style={styles.retryText}>Try again</Text>
        </TouchableOpacity>
      </View>
    );
  }

  const age = Date.now() - weather.fetchedAt;
  const stale = offline || weather.stale || age > STALE_AFTER_MS;
  // At night the current UV is 0; show today's peak, clearly labelled as such
  const uvNow = weather.is_day && weather.uv_index != null;
  const uv = uvNow ? weather.uv_index : weather.uv_index_max;
  const stats: [string, string][] = [
    ["Humidity", weather.humidity != null ? `${Math.round(weather.humidity)}%` : "—"],
    ["Wind", weather.wind_kph != null ? `${Math.round(weather.wind_kph)} km/h${weather.wind_direction ? ` ${weather.wind_direction}` : ""}` : "—"],
    [
      weather.precipitation_probability != null ? "Rain now · chance today" : "Rain",
      weather.precipitation_mm != null ? `${weather.precipitation_mm} mm${weather.precipitation_probability != null ? ` · ${weather.precipitation_probability}%` : ""}` : "—",
    ],
    [uvNow ? "UV index" : "UV (today's peak)", uv != null ? `${Math.round(uv)} ${uvLabel(uv)}` : "—"],
  ];
  const sunrise = hhmm(weather.sunrise);
  const sunset = hhmm(weather.sunset);

  return (
    <View style={styles.card} accessible accessibilityLabel={`Weather: ${weather.condition}, ${Math.round(weather.temperature_c)} degrees`}>
      <View style={styles.topRow}>
        <View style={styles.iconBubble}>
          <AppIcon name={ICON[weather.icon] || "cloudy"} size={30} color={colors.cream} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={styles.temp}>{Math.round(weather.temperature_c)}°C</Text>
          <Text style={styles.condition}>
            {weather.condition}
            {weather.feels_like_c != null ? ` · Feels like ${Math.round(weather.feels_like_c)}°C` : ""}
          </Text>
        </View>
        <TouchableOpacity onPress={() => load(true)} style={styles.refresh} accessibilityRole="button" accessibilityLabel="Refresh weather">
          {state === "loading" ? <ActivityIndicator size="small" color={colors.primary} /> : <AppIcon name="refresh-outline" size={16} color={colors.primary} />}
        </TouchableOpacity>
      </View>

      <View style={styles.grid}>
        {stats.map(([label, value]) => (
          <View key={label} style={styles.stat}>
            <Text style={styles.statLabel}>{label}</Text>
            <Text style={styles.statValue}>{value}</Text>
          </View>
        ))}
      </View>

      {sunrise || sunset ? (
        <Text style={styles.sun}>☀ Sunrise {sunrise || "—"}   ·   Sunset {sunset || "—"}</Text>
      ) : null}

      <Text style={[styles.footer, stale && { color: "#B45309" }]}>
        {stale ? "⚠ May be outdated · " : ""}Updated {timeAgo(weather.fetchedAt)} · {weather.provider}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: "rgba(255, 255, 255, 0.96)", borderRadius: 20, padding: 16, borderWidth: 1, borderColor: colors.border, marginBottom: 14 },
  center: { alignItems: "center" },
  heading: { fontSize: 15, fontWeight: "800", color: colors.textPrimary, marginBottom: 4 },
  muted: { fontSize: 13, color: colors.textSecondary },
  retry: { marginTop: 10, alignSelf: "flex-start" },
  retryText: { color: colors.primary, fontWeight: "700" },
  skelLine: { height: 14, width: "70%", borderRadius: 7, backgroundColor: "#EEF2F6", marginBottom: 8 },
  topRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  iconBubble: { width: 52, height: 52, borderRadius: 16, backgroundColor: "rgba(245,158,11,0.12)", alignItems: "center", justifyContent: "center" },
  temp: { fontSize: 30, fontWeight: "800", color: colors.textPrimary, letterSpacing: -0.5 },
  condition: { fontSize: 13, color: colors.textSecondary },
  refresh: { width: 36, height: 36, borderRadius: 18, borderWidth: 1, borderColor: colors.border, alignItems: "center", justifyContent: "center" },
  grid: { flexDirection: "row", flexWrap: "wrap", marginTop: 14, rowGap: 10 },
  stat: { width: "50%" },
  statLabel: { fontSize: 11, color: colors.textMuted, fontWeight: "600" },
  statValue: { fontSize: 14, color: colors.textPrimary, fontWeight: "700", marginTop: 1 },
  sun: { fontSize: 12, color: colors.textSecondary, marginTop: 12 },
  footer: { fontSize: 11, color: colors.textMuted, marginTop: 10 },
});
