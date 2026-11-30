import React, { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Linking, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import api from "../../config/api";
import AppIcon from "../common/AppIcon";
import { distanceKm, Facility, fetchFacilities, fetchNearbySafetyPoints, getCachedWeather } from "../../services/placesService";
import { colors } from "../../theme";

const HELP_RADIUS_KM = 10;
const POLICE_RADIUS_KM = 25;
const CROWD_RADIUS_KM = 5;
const SEVERE_CODES = new Set([65, 67, 75, 82, 86, 95, 96, 99]);

type Crowd = { name: string; status: string; percent: number; distance: number };
type Alert = { notification_id: number; title: string; body?: string; created_at: string };

const crowdTone = (s: string) =>
  s === "OVERCROWDED" || s === "HIGH" ? colors.danger : s === "MODERATE" ? colors.warning : colors.success;

/**
 * Safety status built only from verified backend data: unread safety alerts, verified help
 * points (admin-curated facilities), monitored crowd zones and severe-weather codes.
 * No score is invented; missing data is shown as unavailable.
 */
export default function SafetyCard({ latitude, longitude, alerts, refreshKey }: {
  latitude?: number | null;
  longitude?: number | null;
  alerts: Alert[];
  refreshKey: number;
}) {
  const navigation = useNavigation<any>();
  const [help, setHelp] = useState<Facility[] | null | undefined>(undefined); // verified; undefined = loading, null = failed
  const [osm, setOsm] = useState<Facility[] | null | undefined>(undefined); // OpenStreetMap police/hospitals
  const [crowd, setCrowd] = useState<Crowd | null | undefined>(undefined);
  const [severe, setSevere] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (latitude == null || longitude == null) return;
    setHelp(undefined);
    setOsm(undefined);
    setCrowd(undefined);
    const origin = { latitude, longitude };
    fetchNearbySafetyPoints(origin)
      .then(setOsm)
      .catch(() => setOsm(null));
    try {
      const list = await fetchFacilities(origin);
      setHelp(list.filter((f) => f.is_verified && f.distance_km != null && f.distance_km <= HELP_RADIUS_KM));
    } catch {
      setHelp(null);
    }
    try {
      const res = await api.get("/crowd/locations", { timeout: 15000 });
      const nearest = (Array.isArray(res.data) ? res.data : [])
        .filter((l: any) => typeof l.latitude === "number" && typeof l.longitude === "number")
        .map((l: any) => ({ l, d: distanceKm(latitude, longitude, l.latitude, l.longitude) }))
        .sort((a: any, b: any) => a.d - b.d)[0];
      setCrowd(
        nearest && nearest.d <= CROWD_RADIUS_KM
          ? { name: nearest.l.location_name, status: nearest.l.crowd_status || "LOW", percent: Math.round(nearest.l.occupancy_percentage || 0), distance: nearest.d }
          : null
      );
    } catch {
      setCrowd(undefined);
    }
    const w = await getCachedWeather();
    setSevere(
      w && Math.abs(w.latitude - latitude) < 0.05 && Math.abs(w.longitude - longitude) < 0.05 && w.weather_code != null && SEVERE_CODES.has(w.weather_code)
        ? w.condition
        : null
    );
  }, [latitude, longitude]);

  const placeKey = latitude != null && longitude != null ? `${latitude.toFixed(3)},${longitude.toFixed(3)}` : "";
  useEffect(() => {
    if (placeKey) load();
  }, [placeKey, refreshKey, load]);

  // Admin-verified first; otherwise the nearest real place from OpenStreetMap (labelled as such)
  const pick = (re: RegExp, radius: number): Facility | undefined =>
    help?.find((f) => re.test(f.category)) ||
    osm?.find((f) => re.test(f.category) && f.distance_km != null && f.distance_km <= radius);
  const police = pick(/police/i, POLICE_RADIUS_KM);
  const hospital = pick(/hospital|medical|clinic/i, HELP_RADIUS_KM);
  const loadingPoints = help === undefined || (osm === undefined && !(help && help.length));
  const failedPoints = help === null && osm === null;
  const describe = (f: Facility | undefined, radius: number) =>
    failedPoints
      ? "Couldn't load"
      : f
      ? `${f.name} · ${f.distance_km!.toFixed(1)} km${f.is_verified ? " · verified" : ""}`
      : osm === undefined
      ? "Searching…"
      : `None found within ${radius} km`;

  return (
    <View style={styles.card}>
      <View style={styles.headRow}>
        <Text style={styles.heading}>Safety around you</Text>
        <TouchableOpacity onPress={() => navigation.navigate("WomenSafety")} accessibilityRole="button">
          <Text style={styles.link}>Help points</Text>
        </TouchableOpacity>
      </View>

      {alerts.length > 0 ? (
        alerts.map((a) => (
          <TouchableOpacity key={a.notification_id} style={styles.alert} onPress={() => navigation.navigate("Notifications")} accessibilityRole="button">
            <AppIcon name="warning" size={16} color={colors.danger} />
            <View style={{ flex: 1 }}>
              <Text style={styles.alertTitle} numberOfLines={1}>{a.title}</Text>
              {a.body ? <Text style={styles.alertBody} numberOfLines={2}>{a.body}</Text> : null}
            </View>
          </TouchableOpacity>
        ))
      ) : null}
      {severe ? (
        <View style={styles.alert}>
          <AppIcon name="thunderstorm" size={16} color={colors.danger} />
          <Text style={[styles.alertTitle, { flex: 1 }]}>Weather warning: {severe}. Avoid travel if you can.</Text>
        </View>
      ) : null}

      {latitude == null || longitude == null ? (
        <Text style={styles.muted}>Set your location to see verified help nearby.</Text>
      ) : (
        <>
          <Row
            icon="shield-checkmark"
            label="Nearest police station"
            loading={loadingPoints && !police}
            value={describe(police, POLICE_RADIUS_KM)}
            onCall={police?.phone ? () => Linking.openURL(`tel:${police.phone}`) : undefined}
            onPress={() => navigation.navigate("WomenSafety")}
          />
          <Row
            icon="medkit"
            label="Nearest hospital"
            loading={loadingPoints && !hospital}
            value={describe(hospital, HELP_RADIUS_KM)}
            onCall={hospital?.phone ? () => Linking.openURL(`tel:${hospital.phone}`) : undefined}
            onPress={() => navigation.navigate("WomenSafety")}
          />
          <Row
            icon="people"
            label="Crowd nearby"
            loading={crowd === undefined && help === undefined}
            value={
              crowd
                ? `${crowd.name}: ${crowd.status.toLowerCase()} (${crowd.percent}%) · ${crowd.distance.toFixed(1)} km`
                : crowd === null
                ? `No monitored area within ${CROWD_RADIUS_KM} km`
                : "Crowd data unavailable"
            }
            tone={crowd ? crowdTone(crowd.status) : undefined}
            onPress={() => navigation.navigate("CrowdMap")}
          />
          <Text style={styles.footnote}>
            {help && help.length > 0 ? `${help.length} TrustTrip-verified help point${help.length === 1 ? "" : "s"} nearby. ` : ""}
            {(police && !police.is_verified) || (hospital && !hospital.is_verified)
              ? "Police/hospital names from OpenStreetMap (not verified by TrustTrip). In an emergency call 112."
              : ""}
          </Text>
        </>
      )}
    </View>
  );
}

function Row({ icon, label, value, loading, tone, onCall, onPress }: {
  icon: string; label: string; value: string; loading?: boolean; tone?: string; onCall?: () => void; onPress?: () => void;
}) {
  const Body = (
    <View style={styles.row}>
      <View style={styles.rowIcon}><AppIcon name={icon} size={15} color={tone || colors.textSecondary} /></View>
      <View style={{ flex: 1 }}>
        <Text style={styles.rowLabel}>{label}</Text>
        {loading ? <ActivityIndicator size="small" color={colors.primary} style={{ alignSelf: "flex-start" }} /> : (
          <Text style={[styles.rowValue, tone ? { color: tone } : null]} numberOfLines={2}>{value}</Text>
        )}
      </View>
      {onCall ? (
        <TouchableOpacity onPress={onCall} style={styles.callBtn} accessibilityRole="button" accessibilityLabel={`Call ${label}`}>
          <AppIcon name="call" size={14} color="#FFFFFF" />
        </TouchableOpacity>
      ) : null}
    </View>
  );
  return onPress ? <TouchableOpacity onPress={onPress} accessibilityRole="button">{Body}</TouchableOpacity> : Body;
}

const styles = StyleSheet.create({
  card: { backgroundColor: "rgba(255, 255, 255, 0.96)", borderRadius: 20, padding: 16, borderWidth: 1, borderColor: colors.border, marginBottom: 14 },
  headRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 8 },
  heading: { fontSize: 15, fontWeight: "800", color: colors.textPrimary },
  link: { fontSize: 13, fontWeight: "700", color: colors.primary },
  muted: { fontSize: 13, color: colors.textSecondary },
  alert: { flexDirection: "row", gap: 8, alignItems: "flex-start", backgroundColor: "#FEF2F2", borderRadius: 12, padding: 10, marginBottom: 8 },
  alertTitle: { fontSize: 13, fontWeight: "700", color: "#B91C1C" },
  alertBody: { fontSize: 12, color: "#B91C1C", marginTop: 2 },
  row: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8 },
  rowIcon: { width: 30, height: 30, borderRadius: 10, backgroundColor: "#F0EFFB", alignItems: "center", justifyContent: "center" },
  rowLabel: { fontSize: 11, color: colors.textMuted, fontWeight: "600" },
  rowValue: { fontSize: 13, color: colors.textPrimary, fontWeight: "600" },
  callBtn: { width: 30, height: 30, borderRadius: 15, backgroundColor: colors.success, alignItems: "center", justifyContent: "center" },
  footnote: { fontSize: 11, color: colors.textMuted, marginTop: 6 },
});
