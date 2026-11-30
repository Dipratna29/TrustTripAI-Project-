import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import type { ImagePickerAsset } from "expo-image-picker";
import CosmicBackground from "../components/common/CosmicBackground";
import CustomBottomNav from "../components/common/CustomBottomNav";
import AppIcon from "../components/common/AppIcon";
import Button from "../components/common/Buttons";
import { FormBanner } from "../components/auth/AuthUI";
import { useAuth } from "../context/AuthContext";
import { getFriendlyErrorMessage } from "../utils/apiError";
import { PhotoError, PhotoSource, pickPhoto, preparePhoto, removePhoto, uploadPhoto } from "../services/profilePhotoService";
import { colors } from "../theme";

const formatDate = (iso?: string | null) => {
  if (!iso) return "—";
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "—" : d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
};

const initials = (name?: string, username?: string) =>
  (name || username || "?")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join("");

export default function ProfileScreen({ navigation, route }: any) {
  const { user, refreshProfile, setSessionUser, logout, logoutAllDevices } = useAuth();
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ uri: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [removing, setRemoving] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  const load = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    try {
      await refreshProfile();
      setError(null);
    } catch (err: any) {
      if (err?.response?.status !== 401) {
        setError(getFriendlyErrorMessage(err, "Could not refresh your profile. Showing saved details."));
      }
    } finally {
      setRefreshing(false);
    }
  }, [refreshProfile]);

  useEffect(() => {
    load();
  }, [load]);

  // Success message passed back by Edit Profile / Change Password / Verify Phone
  const incomingNotice: string | undefined = route?.params?.notice;
  useEffect(() => {
    if (incomingNotice) {
      setNotice(incomingNotice);
      setError(null);
      navigation.setParams({ notice: undefined });
    }
  }, [incomingNotice, navigation]);

  // ---------------------------------------------------------------- photo
  const choose = async (source: PhotoSource) => {
    setError(null);
    try {
      const asset: ImagePickerAsset | null = await pickPhoto(source);
      if (!asset) return;
      const prepared = await preparePhoto(asset);
      setPreview({ uri: prepared.uri });
    } catch (err: any) {
      setError(err instanceof PhotoError ? err.message : "Could not open the camera or gallery on this device.");
    }
  };

  const confirmUpload = async () => {
    if (!preview || uploading) return;
    setUploading(true);
    setProgress(0);
    try {
      const updated = await uploadPhoto(preview.uri, setProgress);
      await setSessionUser(updated);
      setPreview(null);
      setNotice("Profile photo updated.");
    } catch (err: any) {
      Alert.alert("Upload failed", getFriendlyErrorMessage(err, "Could not upload your photo. Please try again."));
    } finally {
      setUploading(false);
    }
  };

  const confirmRemove = () => {
    Alert.alert("Remove profile photo?", "Your photo will be deleted. You can add a new one any time.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Remove",
        style: "destructive",
        onPress: async () => {
          setRemoving(true);
          try {
            const updated = await removePhoto();
            await setSessionUser(updated);
            setNotice("Profile photo removed.");
          } catch (err: any) {
            setError(getFriendlyErrorMessage(err, "Could not remove the photo. Please try again."));
          } finally {
            setRemoving(false);
          }
        },
      },
    ]);
  };

  const openPhotoOptions = () => {
    const buttons: any[] = [
      { text: "Take photo", onPress: () => choose("camera") },
      { text: "Choose from gallery", onPress: () => choose("library") },
    ];
    if (user?.profile_photo_url) buttons.push({ text: "Remove photo", style: "destructive", onPress: confirmRemove });
    buttons.push({ text: "Cancel", style: "cancel" });
    Alert.alert("Profile photo", "JPG, PNG or WebP, up to 5 MB.", buttons);
  };

  // ---------------------------------------------------------------- sign out
  const confirmLogout = () => {
    Alert.alert("Sign out?", "You'll need your password to sign in again.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Sign out",
        style: "destructive",
        onPress: async () => {
          setSigningOut(true);
          await logout();
        },
      },
    ]);
  };

  const confirmLogoutAll = () => {
    Alert.alert("Sign out of all devices?", "Every phone signed in to your account, including this one, will be signed out.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Sign out everywhere",
        style: "destructive",
        onPress: async () => {
          setSigningOut(true);
          const result = await logoutAllDevices();
          if (!result.success) {
            setSigningOut(false);
            setError(result.message || "Could not sign out other devices.");
          }
        },
      },
    ]);
  };

  if (!user) return null;
  const busyPhoto = uploading || removing;

  return (
    <CosmicBackground variant="light">
      <View style={styles.header}>
        <View>
          <Text style={styles.headerTitle} accessibilityRole="header">Profile</Text>
          <Text style={styles.headerSubtitle}>Your account details</Text>
        </View>
        <TouchableOpacity
          style={styles.iconBtn}
          onPress={() => load(true)}
          disabled={refreshing}
          accessibilityRole="button"
          accessibilityLabel="Refresh profile"
        >
          {refreshing ? <ActivityIndicator size="small" color={colors.primary} /> : <AppIcon name="refresh-outline" size={18} color={colors.primary} />}
        </TouchableOpacity>
      </View>

      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load(true)} colors={[colors.primary]} />}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.inner}>
          <FormBanner type="error" message={error} />
          <FormBanner type="success" message={notice} />

          {/* Photo + identity */}
          <View style={styles.hero}>
            <TouchableOpacity
              onPress={openPhotoOptions}
              disabled={busyPhoto}
              accessibilityRole="button"
              accessibilityLabel="Change profile photo"
              style={styles.avatar}
            >
              {user.profile_photo_url ? (
                <Image source={{ uri: user.profile_photo_url }} style={styles.avatarImage} />
              ) : (
                <Text style={styles.avatarInitials}>{initials(user.name, user.username)}</Text>
              )}
              {busyPhoto ? (
                <View style={styles.avatarBusy}>
                  <ActivityIndicator color="#FFFFFF" />
                </View>
              ) : null}
              <View style={styles.cameraBadge}>
                <AppIcon name="camera" size={14} color="#FFFFFF" />
              </View>
            </TouchableOpacity>
            <Text style={styles.name}>{user.name || user.username}</Text>
            <Text style={styles.handle}>@{user.username}</Text>
            <Text style={styles.since}>Member since {formatDate(user.created_at)}</Text>
          </View>

          {/* Details */}
          <View style={styles.card}>
            <Row icon="person-outline" label="Full name" value={user.name} />
            <Row icon="person-circle-outline" label="Username" value={`@${user.username}`} />
            <Row icon="mail-outline" label="Email" value={user.email || "Not added"} muted={!user.email} />
            <Row
              icon="call-outline"
              label="Mobile"
              value={user.full_phone_number || user.mob || "Not added"}
              badge={
                user.full_phone_number || user.mob
                  ? user.phone_verified
                    ? { text: "Verified", tone: "ok" }
                    : { text: "Not verified", tone: "warn" }
                  : undefined
              }
            />
            <Row icon="globe-outline" label="Nationality" value={user.nationality || user.country || "Not added"} muted={!(user.nationality || user.country)} />
            <Row icon="location-outline" label="Address" value={user.address || "Not added"} muted={!user.address} />
            <Row icon="call-outline" label="Emergency contact" value={user.emergency_contact || "Not added"} muted={!user.emergency_contact} last />
          </View>

          <Button title="Edit Profile" icon="settings-outline" onPress={() => navigation.navigate("EditProfile")} style={{ marginBottom: 16 }} />

          {/* Account & security */}
          <Text style={styles.sectionTitle}>Account & security</Text>
          <View style={styles.card}>
            {!user.phone_verified && (user.full_phone_number || user.mob) ? (
              <MenuItem icon="shield-checkmark" label="Verify mobile number" hint="Needed for SMS password recovery" onPress={() => navigation.navigate("VerifyPhone")} />
            ) : null}
            <MenuItem icon="lock-closed-outline" label="Change password" hint={user.password_changed_at ? `Last changed ${formatDate(user.password_changed_at)}` : undefined} onPress={() => navigation.navigate("ChangePassword")} />
            <MenuItem icon="log-out-outline" label="Sign out of all devices" onPress={confirmLogoutAll} last />
          </View>

          <Text style={styles.sectionTitle}>More</Text>
          <View style={styles.card}>
            <MenuItem icon="bag-check-outline" label="My orders" onPress={() => navigation.navigate("MyOrders")} />
            <MenuItem icon="notifications-outline" label="Notifications" onPress={() => navigation.navigate("Notifications")} />
            <MenuItem icon="help-circle-outline" label="Help & support" onPress={() => navigation.navigate("ChatBot")} last />
          </View>

          <Button title="Sign Out" variant="danger" icon="log-out-outline" onPress={confirmLogout} loading={signingOut} disabled={signingOut} />
        </View>
      </ScrollView>

      {/* Photo preview before upload */}
      <Modal visible={!!preview} transparent animationType="fade" onRequestClose={() => !uploading && setPreview(null)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Use this photo?</Text>
            {preview ? <Image source={{ uri: preview.uri }} style={styles.previewImage} accessibilityLabel="Selected photo preview" /> : null}
            {uploading ? (
              <View style={styles.progressWrap} accessibilityLabel={`Uploading ${Math.round(progress * 100)} percent`}>
                <View style={styles.progressTrack}>
                  <View style={[styles.progressFill, { width: `${Math.round(progress * 100)}%` }]} />
                </View>
                <Text style={styles.progressText}>Uploading… {Math.round(progress * 100)}%</Text>
              </View>
            ) : null}
            <Button title="Use Photo" onPress={confirmUpload} loading={uploading} disabled={uploading} style={{ marginTop: 16 }} />
            <View style={styles.modalRow}>
              <Button title="Choose Another" variant="outline" size="sm" onPress={() => { setPreview(null); openPhotoOptions(); }} disabled={uploading} style={{ flex: 1 }} />
              <Button title="Cancel" variant="ghost" size="sm" onPress={() => setPreview(null)} disabled={uploading} style={{ flex: 1 }} />
            </View>
          </View>
        </View>
      </Modal>

      <CustomBottomNav activeTab="Profile" navigation={navigation} />
    </CosmicBackground>
  );
}

function Row({ icon, label, value, muted, badge, last }: {
  icon: string; label: string; value?: string | null; muted?: boolean; last?: boolean;
  badge?: { text: string; tone: "ok" | "warn" };
}) {
  return (
    <View style={[styles.row, !last && styles.rowBorder]} accessible accessibilityLabel={`${label}: ${value || "not added"}${badge ? `, ${badge.text}` : ""}`}>
      <View style={styles.rowIcon}>
        <AppIcon name={icon} size={16} color={colors.textSecondary} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.rowLabel}>{label}</Text>
        <Text style={[styles.rowValue, muted && { color: colors.textMuted }]}>{value || "—"}</Text>
      </View>
      {badge ? (
        <View style={[styles.badge, badge.tone === "ok" ? styles.badgeOk : styles.badgeWarn]}>
          <Text style={[styles.badgeText, { color: badge.tone === "ok" ? "#5145CD" : "#B45309" }]}>{badge.text}</Text>
        </View>
      ) : null}
    </View>
  );
}

function MenuItem({ icon, label, hint, onPress, last }: { icon: string; label: string; hint?: string; onPress: () => void; last?: boolean }) {
  return (
    <TouchableOpacity style={[styles.row, !last && styles.rowBorder]} onPress={onPress} accessibilityRole="button" activeOpacity={0.7}>
      <View style={styles.rowIcon}>
        <AppIcon name={icon} size={16} color={colors.textSecondary} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.menuLabel}>{label}</Text>
        {hint ? <Text style={styles.rowLabel}>{hint}</Text> : null}
      </View>
      <AppIcon name="chevron-forward" size={18} color={colors.textMuted} />
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 20, paddingTop: 8, paddingBottom: 8 },
  headerTitle: { fontSize: 24, fontWeight: "800", color: colors.textPrimary },
  headerSubtitle: { fontSize: 13, color: colors.textSecondary },
  iconBtn: { width: 40, height: 40, borderRadius: 20, backgroundColor: "rgba(255, 255, 255, 0.96)", borderWidth: 1, borderColor: colors.border, alignItems: "center", justifyContent: "center" },
  scroll: { paddingHorizontal: 20, paddingBottom: 120 },
  inner: { width: "100%", maxWidth: 560, alignSelf: "center" },
  hero: { alignItems: "center", marginVertical: 16 },
  avatar: { width: 104, height: 104, borderRadius: 52, backgroundColor: "rgba(105, 87, 245, 0.12)", alignItems: "center", justifyContent: "center", borderWidth: 3, borderColor: "#FFFFFF" },
  avatarImage: { width: 98, height: 98, borderRadius: 49 },
  avatarInitials: { fontSize: 34, fontWeight: "800", color: colors.primary },
  avatarBusy: { ...StyleSheet.absoluteFillObject, borderRadius: 52, backgroundColor: "rgba(15, 23, 42, 0.45)", alignItems: "center", justifyContent: "center" },
  cameraBadge: { position: "absolute", right: 2, bottom: 2, width: 30, height: 30, borderRadius: 15, backgroundColor: colors.primary, alignItems: "center", justifyContent: "center", borderWidth: 2, borderColor: "#FFFFFF" },
  name: { fontSize: 20, fontWeight: "800", color: colors.textPrimary, marginTop: 12, textAlign: "center" },
  handle: { fontSize: 14, color: colors.textSecondary, marginTop: 2 },
  since: { fontSize: 12, color: colors.textMuted, marginTop: 4 },
  sectionTitle: { fontSize: 13, fontWeight: "700", color: colors.textSecondary, textTransform: "uppercase", letterSpacing: 0.6, marginBottom: 8, marginTop: 4 },
  card: { backgroundColor: "rgba(255, 255, 255, 0.96)", borderRadius: 18, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 14, marginBottom: 16 },
  row: { flexDirection: "row", alignItems: "center", paddingVertical: 12, gap: 12, minHeight: 52 },
  rowBorder: { borderBottomWidth: 1, borderBottomColor: "#F0EFFB" },
  rowIcon: { width: 32, height: 32, borderRadius: 10, backgroundColor: "#F0EFFB", alignItems: "center", justifyContent: "center" },
  rowLabel: { fontSize: 12, color: colors.textMuted },
  rowValue: { fontSize: 15, color: colors.textPrimary, fontWeight: "600", marginTop: 1 },
  menuLabel: { fontSize: 15, color: colors.textPrimary, fontWeight: "600" },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  badgeOk: { backgroundColor: "#EFEDFF" },
  badgeWarn: { backgroundColor: "#FFFBEB" },
  badgeText: { fontSize: 11, fontWeight: "700" },
  modalOverlay: { flex: 1, backgroundColor: "rgba(15, 23, 42, 0.6)", justifyContent: "center", padding: 24 },
  modalCard: { backgroundColor: "#FFFFFF", borderRadius: 24, padding: 20, width: "100%", maxWidth: 420, alignSelf: "center" },
  modalTitle: { fontSize: 18, fontWeight: "800", color: colors.textPrimary, marginBottom: 14, textAlign: "center" },
  previewImage: { width: 220, height: 220, borderRadius: 110, alignSelf: "center", backgroundColor: "#F0EFFB" },
  progressWrap: { marginTop: 16 },
  progressTrack: { height: 8, borderRadius: 4, backgroundColor: "#E7E5F6", overflow: "hidden" },
  progressFill: { height: 8, backgroundColor: colors.primary },
  progressText: { fontSize: 12, color: colors.textSecondary, textAlign: "center", marginTop: 6 },
  modalRow: { flexDirection: "row", gap: 10, marginTop: 10 },
});
