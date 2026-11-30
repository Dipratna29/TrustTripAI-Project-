import React, { useCallback, useState } from "react";
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import { LinearGradient } from "expo-linear-gradient";
import CosmicBackground from "../../components/common/CosmicBackground";
import ScreenHeader from "../../components/common/ScreenHeader";
import SurfaceCard from "../../components/common/SurfaceCard";
import AppIcon from "../../components/common/AppIcon";
import { listTrips, TripSummary } from "../../services/tripService";
import { getFriendlyErrorMessage } from "../../utils/apiError";
import { colors, gradients, shadows } from "../../theme";

const STATUS: Record<string, { label: string; bg: string; fg: string }> = {
  PLANNED: { label: "Planned", bg: "#EFF6FF", fg: "#1D4ED8" },
  ONGOING: { label: "On the road", bg: "#EFEDFF", fg: "#5145CD" },
  COMPLETED: { label: "Completed", bg: "#F0EFFB", fg: "#475569" },
};

const short = (name?: string) => (name || "").split(",")[0];

export default function YourTripsScreen() {
  const navigation = useNavigation<any>();
  const [trips, setTrips] = useState<TripSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      setTrips(await listTrips());
      setError(null);
    } catch (err) {
      setError(getFriendlyErrorMessage(err, "Couldn't load your trips."));
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  const onRefresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  return (
    <CosmicBackground>
      <ScreenHeader title="Your Trip" subtitle="Routes and places, planned with AI" showBack onBack={() => navigation.goBack()} />
      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />}
      >
        <TouchableOpacity onPress={() => navigation.navigate("PlanTrip")} accessibilityRole="button"
          accessibilityLabel="Plan a new trip" activeOpacity={0.9} style={styles.ctaShadow}>
          <LinearGradient colors={gradients.primary as any} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.cta}>
            <View style={styles.ctaIcon}><AppIcon name="map" size={24} color="#FFFFFF" /></View>
            <View style={{ flex: 1 }}>
              <Text style={styles.ctaTitle}>Plan a new trip</Text>
              <Text style={styles.ctaSub}>Route map, places on the way, day-by-day plan and safety tips</Text>
            </View>
            <AppIcon name="chevron-forward" size={18} color="#FFFFFF" />
          </LinearGradient>
        </TouchableOpacity>

        <TouchableOpacity style={styles.askAi} onPress={() => navigation.navigate("ChatBot")} accessibilityRole="button">
          <AppIcon name="sparkles" size={16} color={colors.primary} />
          <Text style={styles.askAiText}>Or describe your trip to TrustTrip AI</Text>
        </TouchableOpacity>

        {error ? (
          <TouchableOpacity style={styles.errorBox} onPress={load}>
            <Text style={styles.errorText}>{error} Tap to retry.</Text>
          </TouchableOpacity>
        ) : null}

        {trips === null && !error ? (
          <ActivityIndicator color={colors.primary} style={{ marginTop: 30 }} />
        ) : trips && trips.length === 0 ? (
          <View style={styles.empty}>
            <AppIcon name="navigate-outline" size={40} color={colors.textMuted} />
            <Text style={styles.emptyTitle}>No trips yet</Text>
            <Text style={styles.emptyText}>Plan your first trip and it will appear here with its route and places.</Text>
          </View>
        ) : (
          (trips || []).map((t) => {
            const st = STATUS[t.status] || STATUS.PLANNED;
            return (
              <SurfaceCard key={t.id} style={styles.card} variant="elevated" onPress={() => navigation.navigate("TripDetail", { id: t.id })}>
                <View style={styles.cardTop}>
                  <Text style={styles.cardTitle} numberOfLines={2}>{t.title}</Text>
                  <View style={[styles.badge, { backgroundColor: st.bg }]}>
                    <Text style={[styles.badgeText, { color: st.fg }]}>{st.label}</Text>
                  </View>
                </View>
                <View style={styles.routeRow}>
                  <View style={[styles.dot, { backgroundColor: "#16A34A" }]} />
                  <Text style={styles.routeText} numberOfLines={1}>{short(t.origin?.name)}</Text>
                  <AppIcon name="arrow-forward" size={12} color={colors.textMuted} />
                  <View style={[styles.dot, { backgroundColor: "#DC2626" }]} />
                  <Text style={styles.routeText} numberOfLines={1}>{short(t.destination?.name)}</Text>
                </View>
                <View style={styles.metaRow}>
                  <Meta icon="calendar-outline" text={`${t.days} day${t.days === 1 ? "" : "s"}${t.start_date ? ` · ${t.start_date}` : ""}`} />
                  {t.distance_km != null ? <Meta icon="navigate-outline" text={`${Math.round(t.distance_km)} km`} /> : null}
                  {t.duration_h != null ? <Meta icon="time-outline" text={`${t.duration_h} h drive`} /> : null}
                  <Meta icon="location-outline" text={`${t.place_count} places`} />
                </View>
              </SurfaceCard>
            );
          })
        )}
      </ScrollView>
    </CosmicBackground>
  );
}

function Meta({ icon, text }: { icon: string; text: string }) {
  return (
    <View style={styles.meta}>
      <AppIcon name={icon} size={12} color={colors.textSecondary} />
      <Text style={styles.metaText}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  scroll: { padding: 20, paddingBottom: 60 },
  ctaShadow: { borderRadius: 26, ...shadows.glowPrimary },
  cta: { flexDirection: "row", alignItems: "center", gap: 12, borderRadius: 26, padding: 18 },
  ctaIcon: { width: 46, height: 46, borderRadius: 14, backgroundColor: "rgba(255,255,255,0.2)", alignItems: "center", justifyContent: "center" },
  ctaTitle: { color: "#FFFFFF", fontSize: 17, fontWeight: "800" },
  ctaSub: { color: "rgba(255,255,255,0.9)", fontSize: 12, marginTop: 2 },
  askAi: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingVertical: 12, marginBottom: 6 },
  askAiText: { color: colors.primary, fontWeight: "700", fontSize: 13 },
  errorBox: { backgroundColor: "#FEF2F2", borderRadius: 12, padding: 12, marginBottom: 12 },
  errorText: { color: "#B91C1C", fontSize: 13 },
  empty: { alignItems: "center", paddingVertical: 40, paddingHorizontal: 20 },
  emptyTitle: { fontSize: 16, fontWeight: "800", color: colors.textPrimary, marginTop: 10 },
  emptyText: { fontSize: 13, color: colors.textSecondary, textAlign: "center", marginTop: 4 },
  card: { marginBottom: 12, padding: 16 },
  cardTop: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  cardTitle: { flex: 1, fontSize: 16, fontWeight: "800", color: colors.textPrimary },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  badgeText: { fontSize: 11, fontWeight: "800" },
  routeRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 8 },
  routeText: { fontSize: 13, color: colors.textSecondary, flexShrink: 1 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  metaRow: { flexDirection: "row", flexWrap: "wrap", gap: 12, marginTop: 10 },
  meta: { flexDirection: "row", alignItems: "center", gap: 4 },
  metaText: { fontSize: 12, color: colors.textSecondary },
});
