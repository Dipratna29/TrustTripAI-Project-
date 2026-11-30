import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, Linking, ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useNavigation, useRoute } from "@react-navigation/native";
import CosmicBackground from "../../components/common/CosmicBackground";
import ScreenHeader from "../../components/common/ScreenHeader";
import AppIcon from "../../components/common/AppIcon";
import LeafletMap, { MapMarker } from "../../components/map/LeafletMap";
import { deleteTrip, getTrip, googleMapsPlaceUrl, googleMapsRouteUrl, Trip, TripPlace, updateTrip } from "../../services/tripService";
import { getFriendlyErrorMessage } from "../../utils/apiError";
import { colors, shadows } from "../../theme";

type Tab = "plan" | "places" | "tips";
const START = "#16A34A";
const END = "#DC2626";
const ON_WAY = "#2563EB";
const AT_DEST = "#7C3AED";
const short = (name?: string) => (name || "").split(",")[0];

export default function TripDetailScreen() {
  const navigation = useNavigation<any>();
  const route = useRoute<any>();
  const id: number = route.params?.id;
  const [trip, setTrip] = useState<Trip | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("plan");
  const [selected, setSelected] = useState<string | number | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      setTrip(await getTrip(id));
      setError(null);
    } catch (err) {
      setError(getFriendlyErrorMessage(err, "Couldn't load this trip."));
    }
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  const markers = useMemo<MapMarker[]>(() => {
    if (!trip) return [];
    return [
      { id: "start", latitude: trip.origin.latitude, longitude: trip.origin.longitude, title: `Start: ${short(trip.origin.name)}`, label: "A", color: START },
      ...trip.places.map((p) => ({
        id: `p${p.order}`,
        latitude: p.latitude,
        longitude: p.longitude,
        title: `${p.order}. ${p.name}`,
        subtitle: p.where === "on_the_way" ? `On the way · km ${Math.round(p.km_from_start)}` : `At ${short(trip.destination.name)}`,
        label: String(p.order),
        color: p.where === "on_the_way" ? ON_WAY : AT_DEST,
      })),
      { id: "end", latitude: trip.destination.latitude, longitude: trip.destination.longitude, title: `Destination: ${short(trip.destination.name)}`, label: "B", color: END },
    ];
  }, [trip]);

  const setStatus = async (status: Trip["status"]) => {
    if (!trip) return;
    setSaving(true);
    try {
      setTrip(await updateTrip(trip.id, { status }));
    } catch (err) {
      Alert.alert("Couldn't update the trip", getFriendlyErrorMessage(err, "Please try again."));
    } finally {
      setSaving(false);
    }
  };

  const remove = () => {
    if (!trip) return;
    Alert.alert("Delete this trip?", `"${trip.title}" will be removed from Your Trip.`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          try {
            await deleteTrip(trip.id);
            navigation.goBack();
          } catch (err) {
            Alert.alert("Couldn't delete the trip", getFriendlyErrorMessage(err, "Please try again."));
          }
        },
      },
    ]);
  };

  const showOnMap = (p: TripPlace) => {
    setSelected(`p${p.order}`);
  };

  if (!trip) {
    return (
      <CosmicBackground>
        <ScreenHeader title="Your Trip" showBack onBack={() => navigation.goBack()} />
        <View style={styles.center}>
          {error ? (
            <TouchableOpacity onPress={load}><Text style={styles.errorText}>{error} Tap to retry.</Text></TouchableOpacity>
          ) : (
            <ActivityIndicator color={colors.primary} />
          )}
        </View>
      </CosmicBackground>
    );
  }

  const onWay = trip.places.filter((p) => p.where === "on_the_way");
  const atDest = trip.places.filter((p) => p.where === "destination");
  const nextStatus: Record<string, { to: Trip["status"]; label: string } | null> = {
    PLANNED: { to: "ONGOING", label: "Start trip" },
    ONGOING: { to: "COMPLETED", label: "Mark completed" },
    COMPLETED: null,
  };
  const action = nextStatus[trip.status];

  return (
    <CosmicBackground>
      <ScreenHeader
        title={trip.title}
        subtitle={`${short(trip.origin.name)} → ${short(trip.destination.name)}`}
        showBack
        onBack={() => navigation.goBack()}
        rightAction={
          <TouchableOpacity onPress={remove} accessibilityLabel="Delete trip" style={styles.iconBtn}>
            <AppIcon name="trash-outline" size={18} color={colors.danger} />
          </TouchableOpacity>
        }
      />

      <View style={styles.mapWrap}>
        <LeafletMap
          style={{ flex: 1 }}
          center={{ latitude: trip.destination.latitude, longitude: trip.destination.longitude }}
          zoom={8}
          markers={markers}
          routes={[{ points: trip.route.points, color: ON_WAY, weight: 5, dashed: trip.route.source !== "osrm" }]}
          fitToMarkers
          selectedId={selected}
          baseLayer="streets"
          onMarkerPress={(mid) => setSelected(mid)}
        />
      </View>

      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.stats}>
          <Stat icon="navigate-outline" value={`${Math.round(trip.route.distance_km)} km`} label="by road" />
          <Stat icon="time-outline" value={`${trip.route.duration_h} h`} label="driving" />
          <Stat icon="calendar-outline" value={`${trip.days}`} label={trip.days === 1 ? "day" : "days"} />
          <Stat icon="location-outline" value={`${trip.places.length}`} label="places" />
        </View>
        {trip.route.source !== "osrm" ? (
          <Text style={styles.note}>The road router was unavailable, so the line is approximate. Use Google Maps for directions.</Text>
        ) : null}

        <View style={styles.actions}>
          <TouchableOpacity style={styles.primaryBtn} onPress={() => Linking.openURL(googleMapsRouteUrl(trip))} accessibilityRole="button">
            <AppIcon name="navigate" size={16} color="#FFFFFF" />
            <Text style={styles.primaryText}>Navigate route</Text>
          </TouchableOpacity>
          {action ? (
            <TouchableOpacity style={styles.secondaryBtn} onPress={() => setStatus(action.to)} disabled={saving} accessibilityRole="button">
              {saving ? <ActivityIndicator size="small" color={colors.primary} /> : <AppIcon name="checkmark-circle-outline" size={16} color={colors.primary} />}
              <Text style={styles.secondaryText}>{action.label}</Text>
            </TouchableOpacity>
          ) : (
            <View style={styles.doneBadge}><Text style={styles.doneText}>Completed</Text></View>
          )}
        </View>

        <View style={styles.tabs}>
          {(["plan", "places", "tips"] as Tab[]).map((t) => (
            <TouchableOpacity key={t} style={[styles.tab, tab === t && styles.tabActive]} onPress={() => setTab(t)} accessibilityRole="tab"
              accessibilityState={{ selected: tab === t }}>
              <Text style={[styles.tabText, tab === t && styles.tabTextActive]}>
                {t === "plan" ? "Day plan" : t === "places" ? `Places (${trip.places.length})` : "Tips"}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        {tab === "plan" ? (
          <View>
            <Text style={styles.summary}>{trip.plan.summary}</Text>
            {trip.plan.best_time ? <InfoRow icon="sunny-outline" title="Best time" text={trip.plan.best_time} /> : null}
            {trip.plan.budget?.estimate_per_person ? (
              <InfoRow icon="cash-outline" title={`Budget (${trip.plan.budget.level})`}
                text={`${trip.plan.budget.estimate_per_person}${trip.plan.budget.notes ? ` · ${trip.plan.budget.notes}` : ""}`} />
            ) : null}
            {trip.plan.days.map((d) => (
              <View key={d.day} style={styles.dayCard}>
                <Text style={styles.dayTitle}>Day {d.day} · {d.title}</Text>
                {d.items.map((it, i) => {
                  const place = it.place ? trip.places.find((p) => p.name.toLowerCase() === (it.place || "").toLowerCase()) : undefined;
                  return (
                    <TouchableOpacity key={i} style={styles.item} disabled={!place} onPress={() => place && showOnMap(place)}>
                      <Text style={styles.itemTime}>{it.time || "•"}</Text>
                      <Text style={styles.itemText}>
                        {it.activity}
                        {place ? <Text style={styles.itemPlace}>  📍{place.order}</Text> : null}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            ))}
            {!trip.plan.ai ? (
              <Text style={styles.note}>The AI planner was busy, so this is a basic plan. Ask TrustTrip AI for ideas, or plan the trip again later.</Text>
            ) : null}
          </View>
        ) : null}

        {tab === "places" ? (
          <View>
            {trip.places.length === 0 ? (
              <Text style={styles.note}>No verified places for this trip yet.</Text>
            ) : null}
            {onWay.length ? <Text style={styles.groupTitle}>On the way</Text> : null}
            {onWay.map((p) => <PlaceRow key={p.order} p={p} onShow={() => showOnMap(p)} selected={selected === `p${p.order}`} />)}
            {atDest.length ? <Text style={styles.groupTitle}>At {short(trip.destination.name)}</Text> : null}
            {atDest.map((p) => <PlaceRow key={p.order} p={p} onShow={() => showOnMap(p)} selected={selected === `p${p.order}`} />)}
          </View>
        ) : null}

        {tab === "tips" ? (
          <View>
            <ListBlock title="Safety" icon="shield-checkmark" items={trip.plan.safety_tips} tint={colors.danger} />
            <ListBlock title="Travel tips" icon="sparkles" items={trip.plan.tips} tint={colors.primary} />
            <ListBlock title="Packing list" icon="bag-check" items={trip.plan.packing} tint="#8B5CF6" />
            <TouchableOpacity style={styles.sosLink} onPress={() => navigation.navigate("SOS")}>
              <AppIcon name="alert-circle" size={16} color="#FFFFFF" />
              <Text style={styles.sosText}>Emergency? Open SOS</Text>
            </TouchableOpacity>
          </View>
        ) : null}
      </ScrollView>
    </CosmicBackground>
  );
}

function Stat({ icon, value, label }: { icon: string; value: string; label: string }) {
  return (
    <View style={styles.stat}>
      <AppIcon name={icon} size={16} color={colors.primary} />
      <Text style={styles.statValue}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

function InfoRow({ icon, title, text }: { icon: string; title: string; text: string }) {
  return (
    <View style={styles.infoRow}>
      <AppIcon name={icon} size={16} color={colors.textSecondary} />
      <Text style={styles.infoText}><Text style={styles.infoTitle}>{title}: </Text>{text}</Text>
    </View>
  );
}

function PlaceRow({ p, onShow, selected }: { p: TripPlace; onShow: () => void; selected: boolean }) {
  const color = p.where === "on_the_way" ? ON_WAY : AT_DEST;
  return (
    <View style={[styles.place, selected && styles.placeSelected]}>
      <View style={[styles.placeBadge, { backgroundColor: color }]}><Text style={styles.placeBadgeText}>{p.order}</Text></View>
      <View style={{ flex: 1 }}>
        <Text style={styles.placeName}>{p.name}</Text>
        <Text style={styles.placeMeta}>
          {[p.town, p.category !== "other" ? p.category : null, p.where === "on_the_way" ? `km ${Math.round(p.km_from_start)} of the route` : null,
            p.visit_hours ? `~${p.visit_hours} h` : null, p.day ? `Day ${p.day}` : null].filter(Boolean).join(" · ")}
        </Text>
        {p.description ? <Text style={styles.placeDesc}>{p.description}</Text> : null}
        <View style={styles.placeActions}>
          <TouchableOpacity onPress={onShow} style={styles.linkBtn}><AppIcon name="map-outline" size={14} color={colors.primary} /><Text style={styles.linkText}>Show on map</Text></TouchableOpacity>
          <TouchableOpacity onPress={() => Linking.openURL(googleMapsPlaceUrl(p))} style={styles.linkBtn}>
            <AppIcon name="navigate-outline" size={14} color={colors.primary} /><Text style={styles.linkText}>Directions</Text>
          </TouchableOpacity>
        </View>
      </View>
    </View>
  );
}

function ListBlock({ title, icon, items, tint }: { title: string; icon: string; items: string[]; tint: string }) {
  if (!items?.length) return null;
  return (
    <View style={styles.block}>
      <View style={styles.blockHead}><AppIcon name={icon} size={16} color={tint} /><Text style={styles.blockTitle}>{title}</Text></View>
      {items.map((t, i) => <Text key={i} style={styles.blockItem}>•  {t}</Text>)}
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  errorText: { color: "#B91C1C", textAlign: "center" },
  iconBtn: { width: 38, height: 38, borderRadius: 19, backgroundColor: "#FEF2F2", alignItems: "center", justifyContent: "center" },
  mapWrap: { height: 300, marginHorizontal: 16, borderRadius: 18, overflow: "hidden", borderWidth: 1, borderColor: colors.border },
  scroll: { padding: 16, paddingBottom: 60 },
  stats: { flexDirection: "row", backgroundColor: "rgba(255, 255, 255, 0.96)", borderRadius: 16, borderWidth: 1, borderColor: colors.border, paddingVertical: 12 },
  stat: { flex: 1, alignItems: "center", gap: 2 },
  statValue: { fontSize: 16, fontWeight: "800", color: colors.textPrimary },
  statLabel: { fontSize: 11, color: colors.textSecondary },
  note: { fontSize: 12, color: colors.textMuted, marginTop: 8 },
  actions: { flexDirection: "row", gap: 10, marginTop: 12 },
  primaryBtn: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, backgroundColor: colors.primary, borderRadius: 999, paddingVertical: 13, ...shadows.glowPrimary },
  primaryText: { color: "#FFFFFF", fontWeight: "800" },
  secondaryBtn: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, borderRadius: 999, paddingVertical: 12, borderWidth: 1.5, borderColor: colors.primary, backgroundColor: "rgba(255,255,255,0.7)" },
  secondaryText: { color: colors.primary, fontWeight: "800" },
  doneBadge: { flex: 1, alignItems: "center", justifyContent: "center", borderRadius: 999, backgroundColor: "#F0EFFB" },
  doneText: { color: "#475569", fontWeight: "800" },
  tabs: { flexDirection: "row", backgroundColor: "#F0EFFB", borderRadius: 12, padding: 4, marginTop: 16, marginBottom: 12 },
  tab: { flex: 1, paddingVertical: 9, borderRadius: 9, alignItems: "center" },
  tabActive: { backgroundColor: "rgba(255, 255, 255, 0.96)" },
  tabText: { fontSize: 13, fontWeight: "700", color: colors.textSecondary },
  tabTextActive: { color: colors.textPrimary },
  summary: { fontSize: 14, color: colors.textPrimary, lineHeight: 20, marginBottom: 10 },
  infoRow: { flexDirection: "row", gap: 8, alignItems: "flex-start", marginBottom: 8 },
  infoText: { flex: 1, fontSize: 13, color: colors.textSecondary, lineHeight: 19 },
  infoTitle: { fontWeight: "800", color: colors.textPrimary },
  dayCard: { backgroundColor: "rgba(255, 255, 255, 0.96)", borderRadius: 14, borderWidth: 1, borderColor: colors.border, padding: 14, marginTop: 10 },
  dayTitle: { fontSize: 15, fontWeight: "800", color: colors.textPrimary, marginBottom: 6 },
  item: { flexDirection: "row", gap: 10, paddingVertical: 5 },
  itemTime: { width: 44, fontSize: 12, fontWeight: "700", color: colors.primary, paddingTop: 1 },
  itemText: { flex: 1, fontSize: 13, color: colors.textPrimary, lineHeight: 19 },
  itemPlace: { color: ON_WAY, fontWeight: "800" },
  groupTitle: { fontSize: 13, fontWeight: "800", color: colors.textSecondary, marginTop: 6, marginBottom: 8, textTransform: "uppercase", letterSpacing: 0.5 },
  place: { flexDirection: "row", gap: 12, backgroundColor: "rgba(255, 255, 255, 0.96)", borderRadius: 14, borderWidth: 1, borderColor: colors.border, padding: 12, marginBottom: 10 },
  placeSelected: { borderColor: colors.primary, borderWidth: 2 },
  placeBadge: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  placeBadgeText: { color: "#FFFFFF", fontWeight: "800", fontSize: 13 },
  placeName: { fontSize: 15, fontWeight: "800", color: colors.textPrimary },
  placeMeta: { fontSize: 12, color: colors.textSecondary, marginTop: 2, textTransform: "none" },
  placeDesc: { fontSize: 13, color: colors.textPrimary, marginTop: 4, lineHeight: 18 },
  placeActions: { flexDirection: "row", gap: 16, marginTop: 8 },
  linkBtn: { flexDirection: "row", alignItems: "center", gap: 4 },
  linkText: { color: colors.primary, fontWeight: "700", fontSize: 13 },
  block: { backgroundColor: "rgba(255, 255, 255, 0.96)", borderRadius: 14, borderWidth: 1, borderColor: colors.border, padding: 14, marginBottom: 10 },
  blockHead: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 6 },
  blockTitle: { fontSize: 15, fontWeight: "800", color: colors.textPrimary },
  blockItem: { fontSize: 13, color: colors.textPrimary, lineHeight: 20 },
  sosLink: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, backgroundColor: "#DC2626", borderRadius: 999, paddingVertical: 13, marginTop: 4, ...shadows.glowDanger },
  sosText: { color: "#FFFFFF", fontWeight: "800" },
});
