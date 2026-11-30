import React, { useCallback, useState } from "react";
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import api from "../config/api";
import CosmicBackground from "../components/common/CosmicBackground";
import CustomBottomNav from "../components/common/CustomBottomNav";
import AppIcon from "../components/common/AppIcon";
import { FormBanner } from "../components/auth/AuthUI";
import { getFriendlyErrorMessage } from "../utils/apiError";
import { colors } from "../theme";

type Counts = Record<string, number>;
type Summary = {
  orders: { counts: Counts; recent: any[] };
  complaints: { counts: Counts; recent: any[] };
  bookings: { counts: Counts; recent: any[] };
  activity: { items: any[]; total: number; offset: number; has_more: boolean };
  generated_at: string;
};

const PAGE = 10;
const TONE: Record<string, string> = {
  pending: "#F59E0B", open: "#F59E0B", confirmed: "#3B82F6", in_progress: "#3B82F6", upcoming: "#3B82F6",
  completed: "#10B981", resolved: "#10B981", cancelled: "#85859E", rejected: "#FF4D5E",
};
const LABEL: Record<string, string> = {
  pending: "Pending", open: "Open", confirmed: "Confirmed", in_progress: "In progress", upcoming: "Upcoming",
  completed: "Completed", resolved: "Resolved", cancelled: "Cancelled", rejected: "Rejected / closed",
};
const ACTIVITY_ICON: Record<string, string> = { order: "bag-check", complaint: "document-text", booking: "calendar" };

const fmtDate = (iso?: string | null) => {
  if (!iso) return "—";
  const d = new Date(iso.length <= 10 ? `${iso}T00:00:00` : iso);
  return isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
};
const fmtWhen = (iso: string) => {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
};

export default function DashboardScreen() {
  const navigation = useNavigation<any>();
  const [data, setData] = useState<Summary | null>(null);
  const [activity, setActivity] = useState<any[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (mode: "initial" | "refresh" = "initial") => {
    if (mode === "refresh") setRefreshing(true);
    try {
      const res = await api.get("/dashboard/summary", { params: { activity_limit: PAGE }, timeout: 25000 });
      setData(res.data);
      setActivity(res.data.activity.items);
      setHasMore(res.data.activity.has_more);
      setError(null);
    } catch (err) {
      setError(getFriendlyErrorMessage(err, "Couldn't load your activity. Pull down to try again."));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  const loadMore = async () => {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      const res = await api.get("/dashboard/summary", { params: { activity_limit: PAGE, activity_offset: activity.length }, timeout: 25000 });
      setActivity((a) => [...a, ...res.data.activity.items]);
      setHasMore(res.data.activity.has_more);
    } catch (err) {
      setError(getFriendlyErrorMessage(err, "Couldn't load more activity."));
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <CosmicBackground variant="light">
      <View style={styles.header}>
        <View>
          <Text style={styles.title} accessibilityRole="header">My Activity</Text>
          <Text style={styles.subtitle}>Your orders, complaints and guide bookings</Text>
        </View>
        <TouchableOpacity style={styles.iconBtn} onPress={() => load("refresh")} disabled={refreshing} accessibilityLabel="Refresh">
          {refreshing ? <ActivityIndicator size="small" color={colors.primary} /> : <AppIcon name="refresh-outline" size={18} color={colors.primary} />}
        </TouchableOpacity>
      </View>

      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load("refresh")} colors={[colors.primary]} />}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.inner}>
          <FormBanner type="error" message={error} />

          {loading && !data ? (
            <View>
              {[0, 1, 2].map((i) => (
                <View key={i} style={[styles.card, { height: 140 }]}>
                  <View style={styles.skel} />
                  <View style={[styles.skel, { width: "50%" }]} />
                </View>
              ))}
            </View>
          ) : data ? (
            <>
              <View style={styles.tiles}>
                <Tile label="Orders" value={data.orders.counts.total} icon="bag-check" onPress={() => navigation.navigate("MyOrders")} />
                <Tile label="Complaints" value={data.complaints.counts.total} icon="document-text" onPress={() => navigation.navigate("MyComplaints")} />
                <Tile label="Bookings" value={data.bookings.counts.total} icon="calendar" onPress={() => navigation.navigate("Guide")} />
              </View>

              <Section
                title="Orders"
                counts={data.orders.counts}
                buckets={["pending", "confirmed", "completed", "cancelled"]}
                emptyText="You haven't ordered any safety gear yet."
                emptyCta={{ label: "Browse safety gear", onPress: () => navigation.navigate("Equipment") }}
                viewAll={() => navigation.navigate("MyOrders")}
              >
                {data.orders.recent.map((o) => (
                  <Item key={o.id} title={o.item_name} meta={`${o.reference} · ${fmtDate(o.created_at)} · qty ${o.quantity}${o.total_price != null ? ` · ₹${o.total_price}` : ""}`}
                    status={o.status} bucket={o.bucket} onPress={() => navigation.navigate("MyOrders")} />
                ))}
              </Section>

              <Section
                title="Complaints"
                counts={data.complaints.counts}
                buckets={["open", "in_progress", "resolved", "rejected"]}
                emptyText="No complaints filed. If something goes wrong, report it here."
                emptyCta={{ label: "Report an issue", onPress: () => navigation.navigate("Complaint") }}
                viewAll={() => navigation.navigate("MyComplaints")}
              >
                {data.complaints.recent.map((c) => (
                  <Item key={c.id} title={c.category} meta={`${c.reference} · filed ${fmtDate(c.created_at)}${c.updated_at && c.updated_at !== c.created_at ? ` · updated ${fmtDate(c.updated_at)}` : ""}${c.has_response ? " · response received" : ""}`}
                    status={String(c.status).replace(/_/g, " ")} bucket={c.bucket} onPress={() => navigation.navigate("MyComplaints")} />
                ))}
              </Section>

              <Section
                title="Guide bookings"
                counts={data.bookings.counts}
                buckets={["upcoming", "pending", "completed", "cancelled"]}
                emptyText="No guide bookings yet."
                emptyCta={{ label: "Find a local guide", onPress: () => navigation.navigate("Guide") }}
                viewAll={() => navigation.navigate("Guide")}
              >
                {data.bookings.recent.map((b) => (
                  <Item key={b.id} title={b.guide_name} meta={`${b.reference} · ${b.booking_date ? `for ${fmtDate(b.booking_date)}` : "date not set"} · booked ${fmtDate(b.created_at)}`}
                    status={b.bucket === "upcoming" ? "Upcoming" : b.status} bucket={b.bucket} onPress={() => navigation.navigate("Guide")} />
                ))}
              </Section>

              <View style={styles.card}>
                <Text style={styles.cardTitle}>Recent activity</Text>
                {activity.length === 0 ? (
                  <Text style={styles.muted}>Your orders, complaints and bookings will appear here.</Text>
                ) : (
                  activity.map((a, i) => (
                    <View key={`${a.type}-${a.ref_id}-${a.at}-${i}`} style={styles.timelineRow}>
                      <View style={styles.timelineRail}>
                        <View style={styles.timelineDot}><AppIcon name={ACTIVITY_ICON[a.type] || "time"} size={12} color="#FFFFFF" /></View>
                        {i < activity.length - 1 ? <View style={styles.timelineLine} /> : null}
                      </View>
                      <View style={{ flex: 1, paddingBottom: 14 }}>
                        <Text style={styles.itemTitle} numberOfLines={2}>{a.title}</Text>
                        <Text style={styles.itemMeta}>{a.detail}</Text>
                        <Text style={styles.itemWhen}>{fmtWhen(a.at)}</Text>
                      </View>
                    </View>
                  ))
                )}
                {hasMore ? (
                  <TouchableOpacity onPress={loadMore} style={styles.moreBtn} disabled={loadingMore} accessibilityRole="button">
                    {loadingMore ? <ActivityIndicator size="small" color={colors.primary} /> : <Text style={styles.link}>Show more</Text>}
                  </TouchableOpacity>
                ) : null}
              </View>
              <Text style={styles.footnote}>Updated {fmtWhen(data.generated_at)}</Text>
            </>
          ) : null}
        </View>
      </ScrollView>
      <CustomBottomNav activeTab="Activity" navigation={navigation} />
    </CosmicBackground>
  );
}

function Tile({ label, value, icon, onPress }: { label: string; value: number; icon: string; onPress: () => void }) {
  return (
    <TouchableOpacity style={styles.tile} onPress={onPress} accessibilityRole="button" accessibilityLabel={`${label}: ${value}`}>
      <AppIcon name={icon} size={18} color={colors.primary} />
      <Text style={styles.tileValue}>{value}</Text>
      <Text style={styles.tileLabel}>{label}</Text>
    </TouchableOpacity>
  );
}

function Section({ title, counts, buckets, emptyText, emptyCta, viewAll, children }: {
  title: string; counts: Counts; buckets: string[]; emptyText: string;
  emptyCta: { label: string; onPress: () => void }; viewAll: () => void; children: React.ReactNode;
}) {
  const total = counts.total || 0;
  return (
    <View style={styles.card}>
      <View style={styles.cardHead}>
        <Text style={styles.cardTitle}>{title}</Text>
        {total > 0 ? <TouchableOpacity onPress={viewAll}><Text style={styles.link}>View all</Text></TouchableOpacity> : null}
      </View>
      {total === 0 ? (
        <View style={styles.empty}>
          <Text style={styles.muted}>{emptyText}</Text>
          <TouchableOpacity onPress={emptyCta.onPress} accessibilityRole="button"><Text style={styles.link}>{emptyCta.label}</Text></TouchableOpacity>
        </View>
      ) : (
        <>
          {/* Status distribution (only drawn when there is data) */}
          <View style={styles.bar} accessibilityLabel={buckets.map((b) => `${LABEL[b]} ${counts[b] || 0}`).join(", ")}>
            {buckets.filter((b) => counts[b]).map((b) => (
              <View key={b} style={{ flex: counts[b], backgroundColor: TONE[b] }} />
            ))}
          </View>
          <View style={styles.legend}>
            {buckets.map((b) => (
              <View key={b} style={styles.legendItem}>
                <View style={[styles.legendDot, { backgroundColor: TONE[b] }]} />
                <Text style={styles.legendText}>{LABEL[b]} <Text style={styles.legendCount}>{counts[b] || 0}</Text></Text>
              </View>
            ))}
          </View>
          <Text style={styles.recentLabel}>Recent</Text>
          {children}
        </>
      )}
    </View>
  );
}

function Item({ title, meta, status, bucket, onPress }: { title: string; meta: string; status: string; bucket: string; onPress: () => void }) {
  return (
    <TouchableOpacity style={styles.item} onPress={onPress} accessibilityRole="button" accessibilityLabel={`${title}, ${status}`}>
      <View style={{ flex: 1 }}>
        <Text style={styles.itemTitle} numberOfLines={1}>{title}</Text>
        <Text style={styles.itemMeta} numberOfLines={2}>{meta}</Text>
      </View>
      <View style={[styles.pill, { backgroundColor: `${TONE[bucket] || "#85859E"}22` }]}>
        <Text style={[styles.pillText, { color: TONE[bucket] || "#5F5F7A" }]} numberOfLines={1}>{status}</Text>
      </View>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 20, paddingTop: 8, paddingBottom: 8 },
  title: { fontSize: 24, fontWeight: "800", color: colors.textPrimary },
  subtitle: { fontSize: 13, color: colors.textSecondary },
  iconBtn: { width: 40, height: 40, borderRadius: 20, backgroundColor: "rgba(255, 255, 255, 0.96)", borderWidth: 1, borderColor: colors.border, alignItems: "center", justifyContent: "center" },
  scroll: { paddingHorizontal: 20, paddingBottom: 120 },
  inner: { width: "100%", maxWidth: 640, alignSelf: "center" },
  tiles: { flexDirection: "row", gap: 10, marginVertical: 12 },
  tile: { flex: 1, backgroundColor: "rgba(255, 255, 255, 0.96)", borderRadius: 16, borderWidth: 1, borderColor: colors.border, padding: 14, alignItems: "center" },
  tileValue: { fontSize: 24, fontWeight: "800", color: colors.textPrimary, marginTop: 4 },
  tileLabel: { fontSize: 12, color: colors.textSecondary, fontWeight: "600" },
  card: { backgroundColor: "rgba(255, 255, 255, 0.96)", borderRadius: 20, padding: 16, borderWidth: 1, borderColor: colors.border, marginBottom: 14 },
  cardHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 10 },
  cardTitle: { fontSize: 16, fontWeight: "800", color: colors.textPrimary, marginBottom: 4 },
  link: { fontSize: 13, fontWeight: "700", color: colors.primary },
  muted: { fontSize: 13, color: colors.textSecondary },
  empty: { gap: 8 },
  bar: { flexDirection: "row", height: 10, borderRadius: 5, overflow: "hidden", backgroundColor: "#EEF2F6" },
  legend: { flexDirection: "row", flexWrap: "wrap", gap: 12, marginTop: 10 },
  legendItem: { flexDirection: "row", alignItems: "center", gap: 5 },
  legendDot: { width: 8, height: 8, borderRadius: 4 },
  legendText: { fontSize: 12, color: colors.textSecondary },
  legendCount: { fontWeight: "800", color: colors.textPrimary },
  recentLabel: { fontSize: 11, fontWeight: "700", color: colors.textMuted, textTransform: "uppercase", letterSpacing: 0.5, marginTop: 14, marginBottom: 2 },
  item: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: "#F0EFFB" },
  itemTitle: { fontSize: 14, fontWeight: "700", color: colors.textPrimary },
  itemMeta: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
  itemWhen: { fontSize: 11, color: colors.textMuted, marginTop: 2 },
  pill: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999, maxWidth: 120 },
  pillText: { fontSize: 11, fontWeight: "800" },
  timelineRow: { flexDirection: "row", gap: 12 },
  timelineRail: { alignItems: "center", width: 22 },
  timelineDot: { width: 22, height: 22, borderRadius: 11, backgroundColor: colors.primary, alignItems: "center", justifyContent: "center" },
  timelineLine: { flex: 1, width: 2, backgroundColor: "#E7E5F6", marginTop: 2 },
  moreBtn: { alignItems: "center", paddingVertical: 8 },
  skel: { height: 14, width: "70%", borderRadius: 7, backgroundColor: "#EEF2F6", marginBottom: 10 },
  footnote: { fontSize: 11, color: colors.textMuted, textAlign: "center", marginTop: 4 },
});
