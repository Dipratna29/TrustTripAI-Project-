import React, { useCallback, useEffect, useRef, useState } from "react";
import { Animated, Image, RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import * as Notifications from "expo-notifications";
import api from "../config/api";
import CosmicBackground from "../components/common/CosmicBackground";
import AppIcon from "../components/common/AppIcon";
import CustomBottomNav from "../components/common/CustomBottomNav";
import LocationCard from "../components/home/LocationCard";
import WeatherCard from "../components/home/WeatherCard";
import SafetyCard from "../components/home/SafetyCard";
import { useAuth } from "../context/AuthContext";
import { useLocationContext } from "../context/LocationContext";
import { colors } from "../theme";

const BADGE_POLL_MS = 60 * 1000;

type ActiveSos = {
  id: number;
  status: string;
  emergency_type?: string;
  location_name?: string;
  created_at: string;
  acknowledged_at?: string | null;
  acknowledged_admin_name?: string | null;
};

type Shortcut = { label: string; icon: string; screen: string; tint: string };
const SECTIONS: { title: string; items: Shortcut[] }[] = [
  {
    title: "Safety",
    items: [
      { label: "Emergency SOS", icon: "alert-circle", screen: "SOS", tint: "#FF4D5E" },
      { label: "Safety Map", icon: "map", screen: "CrowdMap", tint: "#3B82F6" },
      { label: "Women Safety", icon: "shield-checkmark", screen: "WomenSafety", tint: "#EC4899" },
      { label: "Report Issue", icon: "document-text", screen: "Complaint", tint: "#F59E0B" },
    ],
  },
  {
    title: "Explore",
    items: [
      { label: "Your Trip", icon: "map", screen: "YourTrips", tint: "#2563EB" },
      { label: "Explore Places", icon: "compass", screen: "Crowd", tint: "#00C292" },
      { label: "Local Guides", icon: "people", screen: "Guide", tint: "#8B5CF6" },
      { label: "AI Assistant", icon: "chatbubble-ellipses", screen: "ChatBot", tint: "#3B82F6" },
      { label: "Translator", icon: "language", screen: "Language", tint: "#00C292" },
      { label: "Fair Prices", icon: "pricetag", screen: "PriceCheck", tint: "#F59E0B" },
      { label: "Offers", icon: "sparkles", screen: "Offers", tint: "#EC4899" },
    ],
  },
  {
    title: "My account",
    items: [
      { label: "My Activity", icon: "stats-chart", screen: "Dashboard", tint: "#8B5CF6" },
      { label: "My Bookings", icon: "calendar", screen: "Dashboard", tint: "#00C292" },
      { label: "My Orders", icon: "bag-check", screen: "MyOrders", tint: "#3B82F6" },
      { label: "Complaints", icon: "document-text", screen: "MyComplaints", tint: "#F59E0B" },
      { label: "Safety Gear", icon: "cube", screen: "Equipment", tint: "#00C292" },
      { label: "Profile", icon: "person", screen: "Profile", tint: "#64748B" },
    ],
  },
];

const greetingFor = (d: Date) => {
  const h = d.getHours();
  return h < 12 ? "Good Morning" : h < 17 ? "Good Afternoon" : "Good Evening";
};

const sinceText = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} h ${m % 60} min ago` : new Date(iso).toLocaleString();
};

export default function HomeScreen() {
  const navigation = useNavigation<any>();
  const { user } = useAuth();
  const { activeLocation } = useLocationContext();
  const [now, setNow] = useState(new Date());
  const [unread, setUnread] = useState<number | null>(null);
  const [activeSos, setActiveSos] = useState<ActiveSos | null>(null);
  const [alerts, setAlerts] = useState<any[]>([]);
  const [summaryError, setSummaryError] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const pulse = useRef(new Animated.Value(1)).current;

  const loadSummary = useCallback(async () => {
    try {
      const res = await api.get("/home/summary", { timeout: 20000 });
      setUnread(res.data.unread_notifications ?? 0);
      setActiveSos(res.data.active_sos || null);
      setAlerts(Array.isArray(res.data.safety_alerts) ? res.data.safety_alerts : []);
      setSummaryError(false);
    } catch {
      setSummaryError(true);
    }
  }, []);

  // Refresh when Home is shown, poll the badge while it stays visible, and react to new pushes
  useFocusEffect(
    useCallback(() => {
      loadSummary();
      setNow(new Date());
      const t = setInterval(() => {
        loadSummary();
        setNow(new Date());
      }, BADGE_POLL_MS);
      const sub = Notifications.addNotificationReceivedListener(() => loadSummary());
      return () => {
        clearInterval(t);
        sub.remove();
      };
    }, [loadSummary])
  );

  useEffect(() => {
    if (!activeSos) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 0.55, duration: 700, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 1, duration: 700, useNativeDriver: true }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [activeSos, pulse]);

  const onRefresh = async () => {
    setRefreshing(true);
    setRefreshKey((k) => k + 1); // weather + safety reload
    await loadSummary();
    setRefreshing(false);
  };

  const firstName = (user?.name || user?.username || "Traveler").split(" ")[0];
  const dateText = now.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
  const placeText =
    activeLocation && activeLocation.resolved !== false
      ? [activeLocation.city || activeLocation.name, activeLocation.country].filter(Boolean).join(", ")
      : null;

  return (
    <CosmicBackground variant="light">
      <ScrollView
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[colors.primary]} />}
      >
        <View style={styles.inner}>
          {/* Greeting */}
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={styles.greeting} accessibilityRole="header">
                {greetingFor(now)}, <Text style={{ color: colors.primary }}>{firstName}</Text>
              </Text>
              <Text style={styles.date}>{dateText}{placeText ? ` · ${placeText}` : ""}</Text>
            </View>
            <TouchableOpacity
              style={styles.iconBtn}
              onPress={() => navigation.navigate("Notifications")}
              accessibilityRole="button"
              accessibilityLabel={unread ? `Notifications, ${unread} unread` : "Notifications"}
            >
              <AppIcon name="notifications-outline" size={20} color={colors.textPrimary} />
              {unread ? (
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>{unread > 99 ? "99+" : unread}</Text>
                </View>
              ) : null}
            </TouchableOpacity>
            <TouchableOpacity style={styles.avatar} onPress={() => navigation.navigate("Profile")} accessibilityLabel="Profile">
              {user?.profile_photo_url ? (
                <Image source={{ uri: user.profile_photo_url }} style={styles.avatarImg} />
              ) : (
                <AppIcon name="person" size={20} color={colors.primary} />
              )}
            </TouchableOpacity>
          </View>

          {/* Active SOS: only when a real ACTIVE/ACKNOWLEDGED incident exists */}
          {activeSos ? (
            <TouchableOpacity style={styles.sosActive} onPress={() => navigation.navigate("SOS")} accessibilityRole="button"
              accessibilityLabel="Active SOS emergency. Open emergency screen">
              <Animated.View style={[styles.sosDot, { opacity: pulse }]} />
              <View style={{ flex: 1 }}>
                <Text style={styles.sosActiveTitle}>
                  SOS {String(activeSos.status).toUpperCase() === "ACKNOWLEDGED" ? "acknowledged" : "active"} · #{activeSos.id}
                </Text>
                <Text style={styles.sosActiveText} numberOfLines={2}>
                  {activeSos.emergency_type || "Emergency"} · sent {sinceText(activeSos.created_at)}
                  {activeSos.acknowledged_at
                    ? ` · responder ${activeSos.acknowledged_admin_name || "assigned"} ${sinceText(activeSos.acknowledged_at)}`
                    : " · waiting for a responder"}
                </Text>
              </View>
              <AppIcon name="chevron-forward" size={18} color="#FFFFFF" />
            </TouchableOpacity>
          ) : null}

          <LocationCard onChange={() => navigation.navigate("SelectLocation")} />
          <WeatherCard latitude={activeLocation?.latitude} longitude={activeLocation?.longitude} refreshKey={refreshKey} />

          {summaryError ? (
            <TouchableOpacity style={styles.warnBanner} onPress={loadSummary} accessibilityRole="button">
              <AppIcon name="alert-circle" size={14} color="#B45309" />
              <Text style={styles.warnText}>Couldn't load alerts and notifications. Tap to retry.</Text>
            </TouchableOpacity>
          ) : null}
          <SafetyCard latitude={activeLocation?.latitude} longitude={activeLocation?.longitude} alerts={alerts} refreshKey={refreshKey} />

          {/* Emergency button: opens the SOS screen (an SOS is never sent from Home) */}
          {!activeSos ? (
            <TouchableOpacity style={styles.sosButton} onPress={() => navigation.navigate("SOS")} accessibilityRole="button"
              accessibilityLabel="Open emergency SOS">
              <View style={styles.sosIcon}><AppIcon name="alert-circle" size={26} color="#FFFFFF" /></View>
              <View style={{ flex: 1 }}>
                <Text style={styles.sosTitle}>Emergency SOS</Text>
                <Text style={styles.sosSub}>Open the SOS screen to alert responders or call 112</Text>
              </View>
              <AppIcon name="chevron-forward" size={18} color="#FFFFFF" />
            </TouchableOpacity>
          ) : null}

          {SECTIONS.map((section) => (
            <View key={section.title} style={{ marginBottom: 8 }}>
              <Text style={styles.sectionTitle}>{section.title}</Text>
              <View style={styles.grid}>
                {section.items.map((s) => (
                  <TouchableOpacity key={s.label} style={styles.tile} onPress={() => navigation.navigate(s.screen)}
                    accessibilityRole="button" accessibilityLabel={s.label}>
                    <View style={[styles.tileIcon, { backgroundColor: `${s.tint}1A` }]}>
                      <AppIcon name={s.icon} size={20} color={s.tint} />
                    </View>
                    <Text style={styles.tileLabel} numberOfLines={2}>{s.label}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          ))}
        </View>
      </ScrollView>
      <CustomBottomNav activeTab="Home" navigation={navigation} />
    </CosmicBackground>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 120 },
  inner: { width: "100%", maxWidth: 640, alignSelf: "center" },
  header: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 16 },
  greeting: { fontSize: 22, fontWeight: "800", color: colors.textPrimary },
  date: { fontSize: 13, color: colors.textSecondary, marginTop: 2 },
  iconBtn: { width: 42, height: 42, borderRadius: 21, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: colors.border, alignItems: "center", justifyContent: "center" },
  badge: { position: "absolute", top: -3, right: -3, minWidth: 20, height: 20, borderRadius: 10, backgroundColor: colors.danger, alignItems: "center", justifyContent: "center", paddingHorizontal: 4, borderWidth: 2, borderColor: "#FFFFFF" },
  badgeText: { color: "#FFFFFF", fontSize: 10, fontWeight: "800" },
  avatar: { width: 42, height: 42, borderRadius: 21, backgroundColor: "rgba(0,194,146,0.12)", alignItems: "center", justifyContent: "center", overflow: "hidden" },
  avatarImg: { width: 42, height: 42 },
  sosActive: { flexDirection: "row", alignItems: "center", gap: 12, backgroundColor: "#DC2626", borderRadius: 18, padding: 14, marginBottom: 14 },
  sosDot: { width: 14, height: 14, borderRadius: 7, backgroundColor: "#FFFFFF" },
  sosActiveTitle: { color: "#FFFFFF", fontWeight: "800", fontSize: 15 },
  sosActiveText: { color: "rgba(255,255,255,0.9)", fontSize: 12, marginTop: 2 },
  warnBanner: { flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: "#FFFBEB", borderRadius: 12, padding: 10, marginBottom: 10 },
  warnText: { fontSize: 12, color: "#B45309", flex: 1 },
  sosButton: { flexDirection: "row", alignItems: "center", gap: 12, backgroundColor: colors.danger, borderRadius: 20, padding: 16, marginBottom: 18 },
  sosIcon: { width: 46, height: 46, borderRadius: 23, backgroundColor: "rgba(255,255,255,0.2)", alignItems: "center", justifyContent: "center" },
  sosTitle: { color: "#FFFFFF", fontSize: 17, fontWeight: "800" },
  sosSub: { color: "rgba(255,255,255,0.9)", fontSize: 12, marginTop: 2 },
  sectionTitle: { fontSize: 13, fontWeight: "800", color: colors.textSecondary, textTransform: "uppercase", letterSpacing: 0.6, marginBottom: 10 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginBottom: 10 },
  tile: { width: "31%", flexGrow: 1, maxWidth: "32%", backgroundColor: "#FFFFFF", borderRadius: 16, borderWidth: 1, borderColor: colors.border, paddingVertical: 14, paddingHorizontal: 8, alignItems: "center", minHeight: 96 },
  tileIcon: { width: 40, height: 40, borderRadius: 12, alignItems: "center", justifyContent: "center", marginBottom: 8 },
  tileLabel: { fontSize: 12, fontWeight: "700", color: colors.textPrimary, textAlign: "center" },
});
