/**
 * Select Location: search any city, area, landmark, street, address or postcode
 * (OpenStreetMap via the TrustTrip API), preview it on the map, and confirm it.
 * Nothing is saved until the user taps "Confirm location".
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Keyboard,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import CosmicBackground from "../components/common/CosmicBackground";
import AppIcon from "../components/common/AppIcon";
import Button from "../components/common/Buttons";
import LeafletMap from "../components/map/LeafletMap";
import { FormBanner } from "../components/auth/AuthUI";
import { useLocationContext } from "../context/LocationContext";
import { LocationSearchResult, searchLocations } from "../services/locationService";
import { getFriendlyErrorMessage } from "../utils/apiError";
import { colors } from "../theme";

const RECENTS_KEY = "@trusttrip_recent_locations";
const MAX_RECENTS = 6;
const DEBOUNCE_MS = 400;

const subtitleOf = (p: LocationSearchResult) =>
  [p.area, p.city !== p.name ? p.city : null, p.state, p.country].filter(Boolean).join(", ") || p.address;

export default function SelectLocationScreen({ navigation }: any) {
  const { activeLocation, isManual, isDetecting, setManualLocation, clearManualLocation, gpsCoordinates } =
    useLocationContext();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<LocationSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchedFor, setSearchedFor] = useState("");
  const [recents, setRecents] = useState<LocationSearchResult[]>([]);
  const [selected, setSelected] = useState<LocationSearchResult | null>(null);
  const [confirming, setConfirming] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    AsyncStorage.getItem(RECENTS_KEY)
      .then((raw) => setRecents(raw ? JSON.parse(raw) : []))
      .catch(() => setRecents([]));
    return () => {
      abortRef.current?.abort();
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const runSearch = useCallback(
    async (text: string) => {
      abortRef.current?.abort();
      const q = text.trim();
      if (q.length < 2) {
        setResults([]);
        setSearching(false);
        setSearchError(null);
        setSearchedFor("");
        return;
      }
      const controller = new AbortController();
      abortRef.current = controller;
      setSearching(true);
      setSearchError(null);
      try {
        const bias = gpsCoordinates || activeLocation;
        const list = await searchLocations(q, bias ? { latitude: bias.latitude, longitude: bias.longitude } : null, controller.signal);
        if (controller.signal.aborted) return;
        setResults(list);
        setSearchedFor(q);
      } catch (err: any) {
        if (controller.signal.aborted || err?.name === "CanceledError" || err?.code === "ERR_CANCELED") return;
        setResults([]);
        setSearchError(getFriendlyErrorMessage(err, "Location search is unavailable right now. Please try again."));
      } finally {
        if (!controller.signal.aborted) setSearching(false);
      }
    },
    [gpsCoordinates, activeLocation]
  );

  const onChangeQuery = (text: string) => {
    setQuery(text);
    setSelected(null);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => runSearch(text), DEBOUNCE_MS);
  };

  const clearQuery = () => {
    setQuery("");
    setResults([]);
    setSearchError(null);
    setSearchedFor("");
    abortRef.current?.abort();
    setSearching(false);
  };

  // Switch to GPS mode and detect (asks for permission if needed; failures open the shared
  // "couldn't detect your location" dialog with retry / settings / manual options)
  const useMyLocation = async () => {
    await clearManualLocation();
    navigation.goBack();
  };

  const confirm = async () => {
    if (!selected || confirming) return;
    setConfirming(true);
    try {
      await setManualLocation({
        latitude: selected.latitude,
        longitude: selected.longitude,
        name: selected.name,
        address: selected.address,
        area: selected.area,
        city: selected.city,
        state: selected.state,
        country: selected.country,
        countryCode: selected.countryCode,
        postcode: selected.postcode,
      });
      const next = [selected, ...recents.filter((r) => r.id !== selected.id)].slice(0, MAX_RECENTS);
      setRecents(next);
      AsyncStorage.setItem(RECENTS_KEY, JSON.stringify(next)).catch(() => {});
      navigation.goBack();
    } finally {
      setConfirming(false);
    }
  };

  const renderItem = ({ item }: { item: LocationSearchResult }) => (
    <TouchableOpacity
      style={styles.resultRow}
      onPress={() => {
        Keyboard.dismiss();
        setSelected(item);
      }}
      accessibilityRole="button"
      accessibilityLabel={`${item.name}, ${subtitleOf(item)}`}
    >
      <View style={styles.resultIcon}>
        <AppIcon name="location-outline" size={18} color={colors.primary} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.resultName} numberOfLines={1}>{item.name}</Text>
        <Text style={styles.resultSub} numberOfLines={2}>{subtitleOf(item)}</Text>
      </View>
      {item.type ? <Text style={styles.typeTag}>{item.type.replace(/_/g, " ")}</Text> : null}
    </TouchableOpacity>
  );

  // ---------------------------------------------------------------- preview + confirm
  if (selected) {
    return (
      <CosmicBackground variant="light">
        <View style={styles.header}>
          <TouchableOpacity style={styles.backBtn} onPress={() => setSelected(null)} accessibilityLabel="Back to results">
            <AppIcon name="arrow-back" size={20} color={colors.textPrimary} />
          </TouchableOpacity>
          <Text style={styles.headerTitle}>Confirm location</Text>
        </View>
        <View style={styles.mapWrap}>
          <LeafletMap
            style={{ flex: 1 }}
            center={{ latitude: selected.latitude, longitude: selected.longitude }}
            zoom={15}
            markers={[{ id: selected.id, latitude: selected.latitude, longitude: selected.longitude, title: selected.name, color: colors.primary }]}
            selectedId={selected.id}
          />
        </View>
        <View style={styles.previewCard}>
          <Text style={styles.previewName}>{selected.name}</Text>
          <Text style={styles.previewAddress}>{selected.address}</Text>
          <View style={styles.metaRow}>
            {[["City", selected.city], ["State", selected.state], ["Country", selected.country], ["Postcode", selected.postcode]]
              .filter(([, v]) => v)
              .map(([k, v]) => (
                <View key={k as string} style={styles.metaChip}>
                  <Text style={styles.metaKey}>{k}</Text>
                  <Text style={styles.metaVal}>{v}</Text>
                </View>
              ))}
          </View>
          <Text style={styles.coords}>
            {selected.latitude.toFixed(5)}, {selected.longitude.toFixed(5)}
          </Text>
          <Button title="Confirm Location" size="lg" icon="checkmark-circle" onPress={confirm} loading={confirming} disabled={confirming} />
          <Button title="Choose a different place" variant="ghost" onPress={() => setSelected(null)} disabled={confirming} style={{ marginTop: 6 }} />
        </View>
      </CosmicBackground>
    );
  }

  // ---------------------------------------------------------------- search
  const showRecents = query.trim().length < 2;
  const data = showRecents ? recents : results;

  return (
    <CosmicBackground variant="light">
      <View style={styles.header}>
        <TouchableOpacity style={styles.backBtn} onPress={() => navigation.goBack()} accessibilityLabel="Go back">
          <AppIcon name="arrow-back" size={20} color={colors.textPrimary} />
        </TouchableOpacity>
        <Text style={styles.headerTitle} accessibilityRole="header">Select location</Text>
      </View>

      <View style={styles.searchBox}>
        <AppIcon name="search-outline" size={18} color={colors.textMuted} />
        <TextInput
          style={styles.searchInput}
          value={query}
          onChangeText={onChangeQuery}
          placeholder="City, area, landmark, street or postcode"
          placeholderTextColor={colors.textMuted}
          autoFocus
          autoCorrect={false}
          returnKeyType="search"
          onSubmitEditing={() => runSearch(query)}
          accessibilityLabel="Search for a place"
          maxLength={200}
        />
        {searching ? <ActivityIndicator size="small" color={colors.primary} /> : null}
        {query ? (
          <TouchableOpacity onPress={clearQuery} accessibilityLabel="Clear search" hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
            <AppIcon name="close-circle" size={18} color={colors.textMuted} />
          </TouchableOpacity>
        ) : null}
      </View>

      <TouchableOpacity style={styles.gpsRow} onPress={useMyLocation} disabled={isDetecting} accessibilityRole="button">
        <View style={[styles.resultIcon, { backgroundColor: "rgba(105, 87, 245,0.12)" }]}>
          {isDetecting ? <ActivityIndicator size="small" color={colors.primary} /> : <AppIcon name="navigate" size={18} color={colors.primary} />}
        </View>
        <View style={{ flex: 1 }}>
          <Text style={styles.resultName}>Use my current location</Text>
          <Text style={styles.resultSub}>Detect with GPS{!isManual && activeLocation ? ` · now: ${activeLocation.name}` : ""}</Text>
        </View>
      </TouchableOpacity>

      <View style={styles.listWrap}>
        <FormBanner type="error" message={searchError} />
        {showRecents ? (
          <Text style={styles.sectionLabel}>{recents.length ? "Recent locations" : "Start typing to search for a place"}</Text>
        ) : !searching && !searchError && searchedFor && results.length === 0 ? (
          <View style={styles.empty}>
            <AppIcon name="search-outline" size={28} color={colors.textMuted} />
            <Text style={styles.emptyTitle}>No places found for “{searchedFor}”</Text>
            <Text style={styles.emptyText}>Check the spelling, or try a nearby city, landmark or postcode.</Text>
          </View>
        ) : null}
        {searchError ? (
          <Button title="Try again" variant="outline" size="sm" onPress={() => runSearch(query)} style={{ alignSelf: "center", marginTop: 4 }} />
        ) : null}
        <FlatList
          data={data}
          keyExtractor={(item) => item.id}
          renderItem={renderItem}
          keyboardShouldPersistTaps="handled"
          ItemSeparatorComponent={() => <View style={styles.sep} />}
          contentContainerStyle={{ paddingBottom: 40 }}
        />
        {!showRecents && results.length > 0 ? (
          <Text style={styles.attribution}>Search results © OpenStreetMap contributors</Text>
        ) : null}
      </View>
    </CosmicBackground>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 20, paddingTop: 8, paddingBottom: 12 },
  backBtn: { width: 40, height: 40, borderRadius: 20, backgroundColor: "rgba(255, 255, 255, 0.96)", borderWidth: 1, borderColor: colors.border, alignItems: "center", justifyContent: "center" },
  headerTitle: { fontSize: 20, fontWeight: "800", color: colors.textPrimary },
  searchBox: { flexDirection: "row", alignItems: "center", gap: 10, marginHorizontal: 20, height: 50, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: "rgba(255, 255, 255, 0.96)", paddingHorizontal: 14 },
  searchInput: { flex: 1, fontSize: 15, color: colors.textPrimary, paddingVertical: 0 },
  gpsRow: { flexDirection: "row", alignItems: "center", gap: 12, marginHorizontal: 20, marginTop: 12, padding: 12, borderRadius: 14, backgroundColor: "rgba(255, 255, 255, 0.96)", borderWidth: 1, borderColor: colors.border },
  listWrap: { flex: 1, marginHorizontal: 20, marginTop: 12 },
  sectionLabel: { fontSize: 12, fontWeight: "700", color: colors.textSecondary, textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 8 },
  resultRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12 },
  resultIcon: { width: 36, height: 36, borderRadius: 12, backgroundColor: "#F0EFFB", alignItems: "center", justifyContent: "center" },
  resultName: { fontSize: 15, fontWeight: "700", color: colors.textPrimary },
  resultSub: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
  typeTag: { fontSize: 10, color: colors.textMuted, textTransform: "capitalize", maxWidth: 80, textAlign: "right" },
  sep: { height: 1, backgroundColor: "#EEF2F6" },
  empty: { alignItems: "center", paddingVertical: 28, gap: 6 },
  emptyTitle: { fontSize: 15, fontWeight: "700", color: colors.textPrimary, textAlign: "center" },
  emptyText: { fontSize: 13, color: colors.textSecondary, textAlign: "center" },
  attribution: { fontSize: 10, color: colors.textMuted, textAlign: "center", marginTop: 4 },
  mapWrap: { flex: 1, marginHorizontal: 20, borderRadius: 18, overflow: "hidden", borderWidth: 1, borderColor: colors.border, minHeight: 220 },
  previewCard: { backgroundColor: "rgba(255, 255, 255, 0.96)", margin: 20, borderRadius: 20, padding: 18, borderWidth: 1, borderColor: colors.border },
  previewName: { fontSize: 18, fontWeight: "800", color: colors.textPrimary },
  previewAddress: { fontSize: 13, color: colors.textSecondary, marginTop: 4, lineHeight: 18 },
  metaRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 12 },
  metaChip: { backgroundColor: "#F6F6FC", borderRadius: 10, paddingHorizontal: 10, paddingVertical: 6, borderWidth: 1, borderColor: "#EEF2F6" },
  metaKey: { fontSize: 10, color: colors.textMuted },
  metaVal: { fontSize: 13, fontWeight: "600", color: colors.textPrimary },
  coords: { fontSize: 11, color: colors.textMuted, marginTop: 10, marginBottom: 14 },
});
