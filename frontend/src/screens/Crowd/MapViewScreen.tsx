/**
 * Safety Map: full-screen satellite map around the traveler.
 *   Green  - safe spots: police stations and hospitals (TrustTrip-verified + OpenStreetMap)
 *   Yellow - caution: areas with 2-3 SOS alerts / safety complaints in the last 90 days,
 *            or moderately crowded monitored places
 *   Red    - danger: areas with 4+ reports, or crowded monitored places
 * Every zone comes from recorded data (see backend/services/safety_zones_service.py);
 * tap a spot to see what it is based on.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import api from "../../config/api";
import CosmicBackground from "../../components/common/CosmicBackground";
import AppIcon from "../../components/common/AppIcon";
import LeafletMap, { LeafletMapHandle, MapMarker } from "../../components/map/LeafletMap";
import { useLocationContext } from "../../context/LocationContext";
import { Facility, fetchFacilities, fetchNearbySafetyPoints, mergeSafetyPoints } from "../../services/placesService";
import { colors } from "../../theme";

type Level = "safe" | "caution" | "danger";
type Filter = "all" | Level;
type Zone = {
  id: string;
  kind: "reports" | "crowd";
  level: Level;
  latitude: number;
  longitude: number;
  radius_m: number;
  reports: number | null;
  title: string;
  reason: string;
  last_report_date?: string | null;
};

const GREEN = "#16A34A";
const YELLOW = "#EAB308";
const RED = "#DC2626";
const COLOR: Record<Level, string> = { safe: GREEN, caution: YELLOW, danger: RED };
const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "safe", label: "Safe" },
  { key: "caution", label: "Caution" },
  { key: "danger", label: "Danger" },
];
const fmtKm = (km?: number | null) => (km == null ? "" : km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`);

export default function MapViewScreen() {
  const navigation = useNavigation<any>();
  const { activeLocation } = useLocationContext();
  const mapRef = useRef<LeafletMapHandle>(null);
  const [zones, setZones] = useState<Zone[]>([]);
  const [spots, setSpots] = useState<Facility[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [selectedId, setSelectedId] = useState<string | number | null>(null);

  const origin = activeLocation ? { latitude: activeLocation.latitude, longitude: activeLocation.longitude } : null;

  const load = useCallback(async () => {
    if (!origin) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    const problems: string[] = [];
    const [zonesRes, osmRes, verifiedRes] = await Promise.allSettled([
      api.get("/location/safety-zones", {
        params: { lat: origin.latitude.toFixed(3), lon: origin.longitude.toFixed(3), radius_km: 25 },
        timeout: 30000,
      }),
      fetchNearbySafetyPoints(origin),
      fetchFacilities(origin),
    ]);
    if (zonesRes.status === "fulfilled") setZones(zonesRes.value.data?.zones || []);
    else problems.push("danger/caution zones");
    const osm = osmRes.status === "fulfilled" ? osmRes.value : [];
    const verified = verifiedRes.status === "fulfilled"
      ? verifiedRes.value.filter((f) => f.is_verified && /police|hospital|medical|clinic|women|safe/i.test(f.category || "") && (f.distance_km ?? 99) <= 25)
      : [];
    if (osmRes.status === "rejected" && verifiedRes.status === "rejected") problems.push("police stations and hospitals");
    setSpots(mergeSafetyPoints(verified, osm));
    setError(problems.length ? `Couldn't load ${problems.join(" and ")}. Tap refresh to retry.` : null);
    setLoading(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [origin?.latitude, origin?.longitude]);

  useEffect(() => {
    load();
  }, [load]);

  const counts = useMemo(
    () => ({
      safe: spots.length + zones.filter((z) => z.level === "safe").length,
      caution: zones.filter((z) => z.level === "caution").length,
      danger: zones.filter((z) => z.level === "danger").length,
    }),
    [spots, zones]
  );

  const markers: MapMarker[] = useMemo(() => {
    const out: MapMarker[] = [];
    if (filter === "all" || filter === "safe") {
      spots
        .filter((s) => s.latitude != null && s.longitude != null)
        .forEach((s) =>
          out.push({
            id: `spot-${s.id}`,
            latitude: s.latitude as number,
            longitude: s.longitude as number,
            title: s.name,
            subtitle: `${s.category} · ${fmtKm(s.distance_km)} away · ${s.is_verified ? "Verified by TrustTrip" : "OpenStreetMap"}`,
            color: GREEN,
            size: 7,
          })
        );
    }
    zones
      .filter((z) => filter === "all" || z.level === filter)
      .forEach((z) =>
        out.push({
          id: z.id,
          latitude: z.latitude,
          longitude: z.longitude,
          title: z.kind === "crowd" ? `${z.title} (${z.level})` : z.title,
          subtitle: `${z.reason}${z.last_report_date ? ` · latest ${z.last_report_date}` : ""}`,
          color: COLOR[z.level],
          radius: z.radius_m,
          zoneOpacity: z.level === "danger" ? 0.3 : z.level === "caution" ? 0.25 : 0.15,
          size: 8,
        })
      );
    return out;
  }, [spots, zones, filter]);

  return (
    <CosmicBackground variant="light">
      <View style={styles.container}>
        {origin ? (
          <LeafletMap
            ref={mapRef}
            style={StyleSheet.absoluteFillObject}
            center={origin}
            zoom={13}
            controlsTop={error ? 150 : 104}
            markers={markers}
            selectedId={selectedId}
            user={{ latitude: origin.latitude, longitude: origin.longitude, accuracy: activeLocation?.accuracy ?? null }}
            onMarkerPress={(id) => setSelectedId(id)}
          />
        ) : (
          <View style={styles.noLocation}>
            <AppIcon name="location-outline" size={32} color={colors.textMuted} />
            <Text style={styles.noLocTitle}>Set your location to see the safety map</Text>
            <TouchableOpacity style={styles.noLocBtn} onPress={() => navigation.navigate("SelectLocation")}>
              <Text style={styles.noLocBtnText}>Choose location</Text>
            </TouchableOpacity>
          </View>
        )}

        {/* Header overlay */}
        <View style={styles.topBar} pointerEvents="box-none">
          <TouchableOpacity style={styles.roundBtn} onPress={() => navigation.goBack()} accessibilityLabel="Go back">
            <AppIcon name="arrow-back" size={20} color={colors.textPrimary} />
          </TouchableOpacity>
          <View style={styles.titleCard}>
            <Text style={styles.title}>Safety Map</Text>
            <Text style={styles.subtitle} numberOfLines={1}>
              {loading ? "Loading safety data…" : `${counts.safe} safe · ${counts.caution} caution · ${counts.danger} danger`}
            </Text>
          </View>
          <TouchableOpacity style={styles.roundBtn} onPress={load} disabled={loading} accessibilityLabel="Refresh">
            {loading ? <ActivityIndicator size="small" color={colors.primary} /> : <AppIcon name="refresh-outline" size={18} color={colors.primary} />}
          </TouchableOpacity>
        </View>

        <View style={styles.filters} pointerEvents="box-none">
          {FILTERS.map((f) => {
            const active = filter === f.key;
            const tint = f.key === "all" ? colors.primary : COLOR[f.key as Level];
            return (
              <TouchableOpacity
                key={f.key}
                style={[styles.chip, active && { backgroundColor: tint, borderColor: tint }]}
                onPress={() => setFilter(f.key)}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
              >
                {f.key !== "all" ? <View style={[styles.dot, { backgroundColor: active ? "#FFFFFF" : tint }]} /> : null}
                <Text style={[styles.chipText, active && { color: "#FFFFFF" }]}>{f.label}</Text>
              </TouchableOpacity>
            );
          })}
        </View>

        {error ? (
          <TouchableOpacity style={styles.error} onPress={load}>
            <AppIcon name="alert-circle" size={14} color="#B45309" />
            <Text style={styles.errorText}>{error}</Text>
          </TouchableOpacity>
        ) : null}

        {/* Legend */}
        <View style={styles.legend}>
          <LegendRow color={GREEN} label="Safe spot" note="Police station / hospital" />
          <LegendRow color={YELLOW} label="Caution" note="2-3 reports or moderate crowd" />
          <LegendRow color={RED} label="Danger zone" note="4+ reports or crowded" />
          <Text style={styles.legendFoot}>Reports = SOS alerts & safety complaints, last 90 days. Tap a spot for details.</Text>
        </View>

        {origin ? (
          <TouchableOpacity style={styles.recenter} onPress={() => mapRef.current?.recenter()} accessibilityLabel="Center on my location">
            <AppIcon name="navigate" size={20} color={colors.primary} />
          </TouchableOpacity>
        ) : null}
      </View>
    </CosmicBackground>
  );
}

function LegendRow({ color, label, note }: { color: string; label: string; note: string }) {
  return (
    <View style={styles.legendRow}>
      <View style={[styles.legendSwatch, { backgroundColor: `${color}55`, borderColor: color }]} />
      <Text style={styles.legendLabel}>{label}</Text>
      <Text style={styles.legendNote} numberOfLines={1}>{note}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  topBar: { position: "absolute", top: 8, left: 12, right: 12, flexDirection: "row", alignItems: "center", gap: 8 },
  roundBtn: { width: 44, height: 44, borderRadius: 22, backgroundColor: "rgba(255, 255, 255, 0.96)", alignItems: "center", justifyContent: "center", elevation: 4, shadowColor: "#000", shadowOpacity: 0.15, shadowRadius: 6, shadowOffset: { width: 0, height: 2 } },
  titleCard: { flex: 1, backgroundColor: "rgba(255,255,255,0.95)", borderRadius: 16, paddingHorizontal: 14, paddingVertical: 6, elevation: 4 },
  title: { fontSize: 17, fontWeight: "800", color: colors.textPrimary },
  subtitle: { fontSize: 12, color: colors.textSecondary },
  filters: { position: "absolute", top: 62, left: 12, right: 12, flexDirection: "row", gap: 8 },
  chip: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, height: 34, borderRadius: 17, backgroundColor: "rgba(255,255,255,0.95)", borderWidth: 1, borderColor: "#E7E5F6", elevation: 3 },
  chipText: { fontSize: 13, fontWeight: "700", color: colors.textPrimary },
  dot: { width: 10, height: 10, borderRadius: 5 },
  error: { position: "absolute", top: 104, left: 12, right: 12, flexDirection: "row", gap: 6, alignItems: "center", backgroundColor: "#FFFBEB", borderRadius: 12, padding: 10, elevation: 3 },
  errorText: { flex: 1, fontSize: 12, color: "#B45309" },
  legend: { position: "absolute", left: 12, bottom: 20, right: 76, backgroundColor: "rgba(255,255,255,0.95)", borderRadius: 16, padding: 12, gap: 6, elevation: 4 },
  legendRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  legendSwatch: { width: 16, height: 16, borderRadius: 8, borderWidth: 2 },
  legendLabel: { fontSize: 13, fontWeight: "800", color: colors.textPrimary, width: 88 },
  legendNote: { flex: 1, fontSize: 11, color: colors.textSecondary },
  legendFoot: { fontSize: 10, color: colors.textMuted, marginTop: 2 },
  recenter: { position: "absolute", right: 12, bottom: 20, width: 52, height: 52, borderRadius: 26, backgroundColor: "rgba(255, 255, 255, 0.96)", alignItems: "center", justifyContent: "center", elevation: 5 },
  noLocation: { flex: 1, alignItems: "center", justifyContent: "center", gap: 10, padding: 24 },
  noLocTitle: { fontSize: 15, fontWeight: "700", color: colors.textPrimary, textAlign: "center" },
  noLocBtn: { backgroundColor: colors.primary, borderRadius: 12, paddingHorizontal: 18, paddingVertical: 10 },
  noLocBtnText: { color: "#FFFFFF", fontWeight: "800" },
});
