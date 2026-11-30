import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Modal, Platform, ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useNavigation, useRoute } from "@react-navigation/native";
import CosmicBackground from "../../components/common/CosmicBackground";
import ScreenHeader from "../../components/common/ScreenHeader";
import AppTextInput from "../../components/common/AppTextInput";
import Button from "../../components/common/Buttons";
import AppIcon from "../../components/common/AppIcon";
import { useLocationContext } from "../../context/LocationContext";
import { BUDGETS, INTERESTS, MODES, planTrip, TripRequest } from "../../services/tripService";
import { apiFieldErrors } from "../../utils/validation";
import { getFriendlyErrorMessage } from "../../utils/apiError";
import { colors } from "../../theme";

const STEPS = [
  "Finding the best road route...",
  "Picking places to visit on the way...",
  "Checking every place on the map...",
  "Writing your day-by-day plan...",
  "Adding safety tips and a packing list...",
];

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export default function PlanTripScreen() {
  const navigation = useNavigation<any>();
  const route = useRoute<any>();
  const prefill: TripRequest | undefined = route.params?.prefill;
  const { activeLocation } = useLocationContext();

  const [destination, setDestination] = useState(prefill?.destination || "");
  const [useHere, setUseHere] = useState(!prefill?.origin && !!activeLocation);
  const [origin, setOrigin] = useState(prefill?.origin || "");
  const [days, setDays] = useState(Math.min(14, Math.max(1, prefill?.days || 2)));
  const [startDate, setStartDate] = useState(prefill?.start_date || "");
  const [interests, setInterests] = useState<string[]>((prefill?.interests || []).filter((i) => INTERESTS.includes(i)));
  const [mode, setMode] = useState(MODES.includes(prefill?.travel_mode || "") ? (prefill!.travel_mode as string) : "car");
  const [budget, setBudget] = useState(BUDGETS.includes(prefill?.budget || "") ? (prefill!.budget as string) : "moderate");
  const [notes, setNotes] = useState("");
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState(0);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => () => {
    if (timer.current) clearInterval(timer.current);
  }, []);

  const toggle = (i: string) => setInterests((cur) => (cur.includes(i) ? cur.filter((x) => x !== i) : cur.length >= 6 ? cur : [...cur, i]));

  const submit = async () => {
    const next: Record<string, string | undefined> = {};
    if (destination.trim().length < 2) next.destination = "Where do you want to go?";
    if (!useHere && origin.trim().length < 2) next.origin = "Enter where you start from.";
    if (startDate && !/^\d{4}-\d{2}-\d{2}$/.test(startDate.trim())) next.start_date = "Use YYYY-MM-DD, e.g. 2026-12-20.";
    setErrors(next);
    if (Object.values(next).some(Boolean) || busy) return;
    setBusy(true);
    setError(null);
    setStep(0);
    timer.current = setInterval(() => setStep((s) => Math.min(STEPS.length - 1, s + 1)), 5000);
    try {
      const trip = await planTrip(
        {
          destination: destination.trim(),
          origin: useHere ? "" : origin.trim(),
          days,
          start_date: startDate.trim() || null,
          interests,
          travel_mode: mode,
          budget,
          notes: notes.trim() || undefined,
        },
        useHere && activeLocation
          ? { latitude: activeLocation.latitude, longitude: activeLocation.longitude, name: activeLocation.name }
          : null
      );
      navigation.replace("TripDetail", { id: trip.id });
    } catch (err: any) {
      const fields = apiFieldErrors(err);
      if (Object.keys(fields).length) setErrors(fields);
      setError(getFriendlyErrorMessage(err, "Couldn't plan the trip. Please try again."));
    } finally {
      if (timer.current) clearInterval(timer.current);
      setBusy(false);
    }
  };

  return (
    <CosmicBackground>
      <ScreenHeader title="Plan a trip" subtitle="TrustTrip AI builds the route and plan" showBack onBack={() => navigation.goBack()} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          {error ? <Text style={styles.error}>{error}</Text> : null}

          <AppTextInput
            label="Where to?"
            leftIcon="location-outline"
            placeholder="e.g. Goa, Mahabaleshwar, Hampi"
            value={destination}
            onChangeText={(v) => { setDestination(v); setErrors((e) => ({ ...e, destination: undefined })); }}
            error={errors.destination}
            maxLength={120}
            editable={!busy}
          />

          <Text style={styles.label}>Starting from</Text>
          <View style={styles.row}>
            <Chip active={useHere} disabled={!activeLocation || busy} onPress={() => setUseHere(true)}
              text={activeLocation ? `My location · ${activeLocation.name}` : "My location (turn on location)"} />
            <Chip active={!useHere} disabled={busy} onPress={() => setUseHere(false)} text="Another place" />
          </View>
          {!useHere ? (
            <AppTextInput
              placeholder="e.g. Kolhapur"
              leftIcon="navigate-outline"
              value={origin}
              onChangeText={(v) => { setOrigin(v); setErrors((e) => ({ ...e, origin: undefined })); }}
              error={errors.origin}
              maxLength={120}
              editable={!busy}
            />
          ) : null}

          <View style={styles.twoCol}>
            <View style={{ flex: 1 }}>
              <Text style={styles.label}>Days</Text>
              <View style={styles.stepper}>
                <TouchableOpacity style={styles.stepBtn} onPress={() => setDays((d) => Math.max(1, d - 1))} disabled={busy || days <= 1}
                  accessibilityLabel="Fewer days"><AppIcon name="remove" size={18} color={colors.textPrimary} /></TouchableOpacity>
                <Text style={styles.stepValue}>{days}</Text>
                <TouchableOpacity style={styles.stepBtn} onPress={() => setDays((d) => Math.min(14, d + 1))} disabled={busy || days >= 14}
                  accessibilityLabel="More days"><AppIcon name="add" size={18} color={colors.textPrimary} /></TouchableOpacity>
              </View>
            </View>
            <View style={{ flex: 1.3 }}>
              <AppTextInput
                label="Start date (optional)"
                placeholder="YYYY-MM-DD"
                value={startDate}
                onChangeText={(v) => { setStartDate(v); setErrors((e) => ({ ...e, start_date: undefined })); }}
                error={errors.start_date}
                keyboardType="numbers-and-punctuation"
                maxLength={10}
                editable={!busy}
              />
            </View>
          </View>

          <Text style={styles.label}>What do you enjoy? <Text style={styles.hint}>(up to 6)</Text></Text>
          <View style={styles.wrap}>
            {INTERESTS.map((i) => (
              <Chip key={i} active={interests.includes(i)} disabled={busy} onPress={() => toggle(i)} text={cap(i)} />
            ))}
          </View>

          <Text style={styles.label}>Travelling by</Text>
          <View style={styles.wrap}>
            {MODES.map((m) => <Chip key={m} active={mode === m} disabled={busy} onPress={() => setMode(m)} text={cap(m)} />)}
          </View>

          <Text style={styles.label}>Budget</Text>
          <View style={styles.wrap}>
            {BUDGETS.map((b) => <Chip key={b} active={budget === b} disabled={busy} onPress={() => setBudget(b)} text={cap(b)} />)}
          </View>

          <AppTextInput
            label="Anything else? (optional)"
            placeholder="e.g. travelling with kids, vegetarian food, avoid night driving"
            value={notes}
            onChangeText={setNotes}
            maxLength={300}
            multiline
            editable={!busy}
          />

          <Button title="Plan my trip" size="lg" onPress={submit} loading={busy} disabled={busy} />
          <Text style={styles.footnote}>Places suggested by the AI are checked on the map; only places that really lie on your route or near the destination are shown.</Text>
        </ScrollView>
      </KeyboardAvoidingView>

      <Modal visible={busy} transparent animationType="fade">
        <View style={styles.overlay}>
          <View style={styles.overlayCard}>
            <ActivityIndicator size="large" color={colors.primary} />
            <Text style={styles.overlayTitle}>Planning your trip</Text>
            <Text style={styles.overlayStep}>{STEPS[step]}</Text>
            <Text style={styles.overlayHint}>This usually takes 15-40 seconds.</Text>
          </View>
        </View>
      </Modal>
    </CosmicBackground>
  );
}

function Chip({ text, active, onPress, disabled }: { text: string; active: boolean; onPress: () => void; disabled?: boolean }) {
  return (
    <TouchableOpacity onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityState={{ selected: active, disabled }}
      style={[styles.chip, active && styles.chipActive, disabled && !active && { opacity: 0.5 }]}>
      <Text style={[styles.chipText, active && styles.chipTextActive]} numberOfLines={1}>{text}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  scroll: { padding: 20, paddingBottom: 60 },
  error: { backgroundColor: "#FEF2F2", color: "#B91C1C", padding: 12, borderRadius: 12, marginBottom: 12, fontSize: 13 },
  label: { fontSize: 13, fontWeight: "700", color: colors.textPrimary, marginTop: 4, marginBottom: 8 },
  hint: { fontWeight: "400", color: colors.textMuted },
  row: { flexDirection: "row", gap: 8, marginBottom: 12, flexWrap: "wrap" },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 14 },
  twoCol: { flexDirection: "row", gap: 12, alignItems: "flex-start" },
  stepper: { flexDirection: "row", alignItems: "center", backgroundColor: "rgba(255, 255, 255, 0.96)", borderWidth: 1, borderColor: colors.border, borderRadius: 14, height: 50, justifyContent: "space-between", paddingHorizontal: 6 },
  stepBtn: { width: 38, height: 38, borderRadius: 10, backgroundColor: "#F0EFFB", alignItems: "center", justifyContent: "center" },
  stepValue: { fontSize: 18, fontWeight: "800", color: colors.textPrimary },
  chip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, backgroundColor: "rgba(255, 255, 255, 0.96)", borderWidth: 1, borderColor: colors.border, maxWidth: "100%" },
  chipActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { fontSize: 13, color: colors.textSecondary, fontWeight: "600" },
  chipTextActive: { color: "#FFFFFF" },
  footnote: { fontSize: 11, color: colors.textMuted, textAlign: "center", marginTop: 12 },
  overlay: { flex: 1, backgroundColor: "rgba(15,23,42,0.55)", alignItems: "center", justifyContent: "center", padding: 30 },
  overlayCard: { backgroundColor: "#FFFFFF", borderRadius: 20, padding: 24, alignItems: "center", width: "100%", maxWidth: 340 },
  overlayTitle: { fontSize: 17, fontWeight: "800", color: colors.textPrimary, marginTop: 14 },
  overlayStep: { fontSize: 14, color: colors.primary, fontWeight: "700", marginTop: 8, textAlign: "center" },
  overlayHint: { fontSize: 12, color: colors.textMuted, marginTop: 8 },
});
