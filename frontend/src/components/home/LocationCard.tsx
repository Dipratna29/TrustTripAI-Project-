import React from "react";
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import AppIcon from "../common/AppIcon";
import { useLocationContext } from "../../context/LocationContext";
import { colors } from "../../theme";

const ERROR_TEXT: Record<string, string> = {
  gps_disabled: "Location (GPS) is turned off on your phone.",
  permission_denied: "TrustTrip doesn't have permission to use your location.",
  timeout: "GPS took too long to get a fix. Try near a window or outdoors.",
  unavailable: "Your phone couldn't determine a location right now.",
  network_failure: "No connection to look up your address.",
};

const ago = (ts?: number) => {
  if (!ts) return "";
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(ts).toLocaleDateString();
};

/** Where the traveler is (or chose to be), how we know it, and controls to refresh/change it. */
export default function LocationCard({ onChange }: { onChange: () => void }) {
  const { activeLocation: loc, isManual, isDetecting, lastError, permissionState, detectGpsLocation, openSettings } =
    useLocationContext();

  const neverAsked = !loc && (permissionState === "not-requested" || permissionState === "requesting");
  const denied = permissionState === "denied" || permissionState === "denied-forever";

  // First run: explain why before asking for permission
  if (neverAsked && !isDetecting) {
    return (
      <View style={[styles.card, styles.explainCard]}>
        <View style={styles.row}>
          <View style={styles.iconWrap}>
            <AppIcon name="location" size={20} color={colors.primary} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.title}>Show safety info for where you are</Text>
            <Text style={styles.body}>
              TrustTrip uses your location for local weather, nearby police and hospitals, crowd levels, and to send your
              position with an SOS. It's read only when you open the app or tap refresh - never in the background.
            </Text>
          </View>
        </View>
        <View style={styles.actions}>
          <TouchableOpacity style={styles.primaryBtn} onPress={() => detectGpsLocation(true, true)} accessibilityRole="button">
            <AppIcon name="navigate" size={16} color="#FFFFFF" />
            <Text style={styles.primaryText}>Use my location</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.secondaryBtn} onPress={onChange} accessibilityRole="button">
            <Text style={styles.secondaryText}>Choose a place</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  const source = loc ? (isManual || loc.source === "MANUAL" ? "Selected manually" : "GPS") : null;
  const parts = loc ? [loc.area, loc.city, loc.state, loc.country].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i) : [];
  const gpsAge = loc && loc.source === "GPS" ? ago(loc.timestamp) : "";
  const showError = !isDetecting && lastError && !isManual;

  return (
    <View style={styles.card} accessible={false}>
      <View style={styles.row}>
        <View style={styles.iconWrap}>
          <AppIcon name={isManual ? "location" : "navigate"} size={20} color={colors.primary} />
        </View>
        <TouchableOpacity style={{ flex: 1 }} onPress={onChange} accessibilityRole="button" accessibilityLabel="Change location">
          <Text style={styles.label}>
            {isDetecting ? "Detecting your location…" : loc ? "Current location" : "Location not set"}
          </Text>
          <Text style={styles.city} numberOfLines={1}>
            {loc ? loc.city || loc.name : isDetecting ? " " : "Tap to choose a place"}
          </Text>
          {loc ? (
            <Text style={styles.region} numberOfLines={2}>
              {loc.resolved === false ? `${loc.latitude.toFixed(4)}, ${loc.longitude.toFixed(4)} · address unavailable` : parts.join(", ")}
            </Text>
          ) : null}
        </TouchableOpacity>
        <TouchableOpacity
          style={styles.refreshBtn}
          onPress={() => detectGpsLocation(true, true)}
          disabled={isDetecting}
          accessibilityRole="button"
          accessibilityLabel="Detect my location with GPS"
        >
          {isDetecting ? <ActivityIndicator size="small" color={colors.primary} /> : <AppIcon name="refresh-outline" size={18} color={colors.primary} />}
        </TouchableOpacity>
      </View>

      {loc ? (
        <View style={styles.chips}>
          <View style={[styles.chip, isManual ? styles.chipManual : styles.chipGps]}>
            <Text style={[styles.chipText, { color: isManual ? "#B45309" : "#5145CD" }]}>{source}</Text>
          </View>
          {!isManual && loc.accuracy != null ? (
            <View style={styles.chip}><Text style={styles.chipText}>± {Math.round(loc.accuracy)} m</Text></View>
          ) : null}
          {gpsAge ? <View style={styles.chip}><Text style={styles.chipText}>Updated {gpsAge}</Text></View> : null}
          <TouchableOpacity onPress={onChange} style={styles.changeLink} accessibilityRole="button">
            <Text style={styles.changeText}>Change</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {showError ? (
        <View style={styles.errorRow} accessibilityLiveRegion="polite">
          <AppIcon name="alert-circle" size={14} color={colors.danger} />
          <Text style={styles.errorText}>
            {ERROR_TEXT[lastError as string] || ERROR_TEXT.unavailable}
            {loc ? " Showing your last known location." : ""}
          </Text>
          {denied || lastError === "gps_disabled" ? (
            <TouchableOpacity onPress={openSettings}><Text style={styles.changeText}>Settings</Text></TouchableOpacity>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: "rgba(255, 255, 255, 0.96)", borderRadius: 20, padding: 16, borderWidth: 1, borderColor: colors.border, marginBottom: 14 },
  explainCard: { borderColor: "rgba(105, 87, 245,0.35)" },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  iconWrap: { width: 42, height: 42, borderRadius: 14, backgroundColor: "rgba(105, 87, 245,0.12)", alignItems: "center", justifyContent: "center" },
  label: { fontSize: 12, color: colors.textMuted, fontWeight: "600" },
  city: { fontSize: 18, fontWeight: "800", color: colors.textPrimary, marginTop: 1 },
  region: { fontSize: 13, color: colors.textSecondary, marginTop: 1 },
  refreshBtn: { width: 40, height: 40, borderRadius: 20, borderWidth: 1, borderColor: colors.border, alignItems: "center", justifyContent: "center" },
  chips: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, marginTop: 12 },
  chip: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, backgroundColor: "#F0EFFB" },
  chipGps: { backgroundColor: "#EFEDFF" },
  chipManual: { backgroundColor: "#FFFBEB" },
  chipText: { fontSize: 11, fontWeight: "700", color: colors.textSecondary },
  changeLink: { marginLeft: "auto" },
  changeText: { fontSize: 13, fontWeight: "700", color: colors.primary },
  errorRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 10 },
  errorText: { flex: 1, fontSize: 12, color: colors.danger },
  title: { fontSize: 15, fontWeight: "800", color: colors.textPrimary },
  body: { fontSize: 12, color: colors.textSecondary, marginTop: 4, lineHeight: 17 },
  actions: { flexDirection: "row", gap: 10, marginTop: 14 },
  primaryBtn: { flex: 1, flexDirection: "row", gap: 6, alignItems: "center", justifyContent: "center", backgroundColor: colors.primary, borderRadius: 12, height: 44 },
  primaryText: { color: "#FFFFFF", fontWeight: "800", fontSize: 14 },
  secondaryBtn: { flex: 1, alignItems: "center", justifyContent: "center", borderRadius: 12, height: 44, borderWidth: 1, borderColor: colors.primary },
  secondaryText: { color: colors.primary, fontWeight: "800", fontSize: 14 },
});
