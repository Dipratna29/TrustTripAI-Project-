import React, { useCallback, useEffect, useRef, useState } from "react";
import { Animated, Easing, Linking, ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useNavigation, useRoute } from "@react-navigation/native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { LinearGradient } from "expo-linear-gradient";
import * as Speech from "expo-speech";
import * as Haptics from "expo-haptics";
import AppIcon from "../components/common/AppIcon";
import { useAuth } from "../context/AuthContext";
import { useLocationContext } from "../context/LocationContext";
import { sendChatMessage } from "../services/aiService";
import type { TripRequest } from "../services/tripService";
import { colors } from "../theme";

/**
 * Hands-free TrustTrip AI: listens (on-device speech recognition), asks the assistant in voice mode
 * and reads the answer aloud. Opened by holding the AI button in the bottom bar for 5 seconds.
 */
let speech: any = null;
try {
  speech = require("expo-speech-recognition");
} catch {
  speech = null;
}

type Phase = "idle" | "listening" | "thinking" | "speaking" | "error";
type Lang = "en" | "hi" | "mr";

const LANGS: { key: Lang; label: string; locale: string }[] = [
  { key: "en", label: "English", locale: "en-IN" },
  { key: "hi", label: "हिंदी", locale: "hi-IN" },
  { key: "mr", label: "मराठी", locale: "mr-IN" },
];

const EMERGENCY = /\b(help|sos|emergency|bachao|bachaao|madad|police|ambulance|accident|attack|attacked|followed|harass|harassed|robbed|thief|chor|danger|khatra|fire)\b|बचाओ|मदद|पोलीस|पुलिस|वाचवा|अपघात|दुर्घटना/i;

const HEAR_ERRORS: Record<string, string> = {
  "not-allowed": "Microphone permission is off. Allow it in Settings to talk to TrustTrip AI.",
  "service-not-allowed": "Speech recognition isn't available. Enable the Google app's voice typing.",
  "language-not-supported": "This language isn't supported for voice on your phone. Try English.",
  "no-speech": "I didn't hear anything. Tap the mic and speak.",
  "speech-timeout": "I didn't hear anything. Tap the mic and speak.",
  network: "Voice needs an internet connection.",
  "audio-capture": "Couldn't use the microphone.",
  busy: "The microphone is busy. Try again in a moment.",
};

/** Plain sentences for the speech engine (no markdown, emoji or tags). */
function toSpeech(text: string): string {
  return text
    .replace(/<trip_request>[\s\S]*?<\/trip_request>/g, "")
    .replace(/[\uD83C-\uDBFF][\uDC00-\uDFFF]/g, "")
    .replace(/[*_#`>|]/g, "")
    .replace(/^\s*[-•]\s+/gm, "")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const newConversationId = () => `voice-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

export default function VoiceAssistantScreen() {
  const navigation = useNavigation<any>();
  const route = useRoute<any>();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const { activeLocation } = useLocationContext();

  const [phase, setPhase] = useState<Phase>("idle");
  const [lang, setLang] = useState<Lang>("en");
  const [heard, setHeard] = useState("");
  const [answer, setAnswer] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [emergency, setEmergency] = useState(false);
  const [trip, setTrip] = useState<TripRequest | null>(null);

  const conversationId = useRef(newConversationId());
  const subs = useRef<{ remove: () => void }[]>([]);
  const finalText = useRef("");
  const langRef = useRef<Lang>("en");
  langRef.current = lang;
  const mounted = useRef(true);
  const pulse = useRef(new Animated.Value(0)).current;

  const available = !!speech?.ExpoSpeechRecognitionModule;

  // Orb animation while listening / speaking
  useEffect(() => {
    if (phase === "listening" || phase === "speaking" || phase === "thinking") {
      const loop = Animated.loop(
        Animated.sequence([
          Animated.timing(pulse, { toValue: 1, duration: phase === "thinking" ? 500 : 800, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
          Animated.timing(pulse, { toValue: 0, duration: phase === "thinking" ? 500 : 800, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
        ])
      );
      loop.start();
      return () => loop.stop();
    }
    pulse.setValue(0);
    return undefined;
  }, [phase, pulse]);

  const cleanupListeners = () => {
    subs.current.forEach((s) => s.remove());
    subs.current = [];
  };

  const stopEverything = useCallback(() => {
    cleanupListeners();
    try {
      speech?.ExpoSpeechRecognitionModule?.abort();
    } catch {
      // not listening
    }
    Speech.stop();
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      stopEverything();
    };
  }, [stopEverything]);

  const speak = (text: string) => {
    const spoken = toSpeech(text);
    if (!spoken) {
      setPhase("idle");
      return;
    }
    setPhase("speaking");
    Speech.speak(spoken, {
      language: LANGS.find((l) => l.key === langRef.current)?.locale || "en-IN",
      rate: 1.0,
      onDone: () => {
        if (mounted.current) setPhase("idle");
      },
      onStopped: () => {
        if (mounted.current) setPhase("idle");
      },
      onError: () => {
        if (mounted.current) setPhase("idle");
      },
    });
  };

  const ask = async (text: string) => {
    setPhase("thinking");
    setAnswer("");
    setTrip(null);
    const res = await sendChatMessage({
      message: text,
      conversation_id: conversationId.current,
      location: activeLocation ? { latitude: activeLocation.latitude, longitude: activeLocation.longitude } : null,
      user_name: user?.name,
      voice: true,
      voice_language: langRef.current,
    });
    if (!mounted.current) return;
    if (!res.success) {
      setPhase("error");
      setMessage(res.message || "TrustTrip AI is unavailable right now.");
      return;
    }
    setAnswer(res.message);
    setTrip(res.trip_request || null);
    speak(res.message);
  };

  const listen = async () => {
    Speech.stop();
    setMessage(null);
    if (!available) {
      setPhase("error");
      setMessage("Voice needs the installed TrustTrip app. Please update the app.");
      return;
    }
    const mod = speech.ExpoSpeechRecognitionModule;
    try {
      const perm = await mod.requestPermissionsAsync();
      if (!perm.granted) {
        setPhase("error");
        setMessage(HEAR_ERRORS["not-allowed"]);
        return;
      }
      cleanupListeners();
      finalText.current = "";
      setHeard("");
      setEmergency(false);
      subs.current = [
        speech.addSpeechRecognitionListener("start", () => {
          setPhase("listening");
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
        }),
        speech.addSpeechRecognitionListener("result", (ev: any) => {
          const text = ev?.results?.[0]?.transcript || "";
          if (!text) return;
          setHeard(text);
          if (EMERGENCY.test(text)) setEmergency(true);
          if (ev?.isFinal) finalText.current = text;
        }),
        speech.addSpeechRecognitionListener("error", (ev: any) => {
          if (ev?.error === "aborted") return;
          cleanupListeners();
          setPhase("error");
          setMessage(HEAR_ERRORS[ev?.error] || ev?.message || "Couldn't understand. Please try again.");
        }),
        speech.addSpeechRecognitionListener("end", () => {
          cleanupListeners();
          const text = finalText.current.trim();
          if (!mounted.current) return;
          if (text) ask(text);
          else setPhase((p) => (p === "error" ? p : "idle"));
        }),
      ];
      mod.start({
        lang: LANGS.find((l) => l.key === langRef.current)?.locale || "en-IN",
        interimResults: true,
        continuous: false,
        addsPunctuation: true,
      });
    } catch (err: any) {
      cleanupListeners();
      setPhase("error");
      setMessage(err?.message || "Couldn't start the microphone.");
    }
  };

  const stopListening = () => {
    try {
      speech?.ExpoSpeechRecognitionModule?.stop();
    } catch {
      // ignore
    }
  };

  // Opened by the 5-second hold: start listening right away
  useEffect(() => {
    if (route.params?.autoStart) listen();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onMic = () => {
    if (phase === "listening") stopListening();
    else if (phase === "speaking") Speech.stop();
    else if (phase !== "thinking") listen();
  };

  const status =
    phase === "listening" ? "Listening..." :
    phase === "thinking" ? "Thinking..." :
    phase === "speaking" ? "Speaking... tap to stop" :
    phase === "error" ? "Tap the mic to try again" : "Tap the mic and ask anything";

  const scale = pulse.interpolate({ inputRange: [0, 1], outputRange: [1, phase === "thinking" ? 1.06 : 1.18] });
  const glow = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.25, 0.6] });

  return (
    <LinearGradient colors={["#F6F6FC", "#EDEBFF", "#E4ECFF"]} style={[styles.root, { paddingTop: insets.top + 8, paddingBottom: insets.bottom + 16 }]}>
      <View style={styles.top}>
        <TouchableOpacity onPress={() => navigation.goBack()} style={styles.close} accessibilityLabel="Close voice assistant">
          <AppIcon name="close" size={22} color={colors.textPrimary} />
        </TouchableOpacity>
        <Text style={styles.brand}>TrustTrip AI</Text>
        <TouchableOpacity onPress={() => { stopEverything(); navigation.navigate("ChatBot"); }} style={styles.close} accessibilityLabel="Open text chat">
          <AppIcon name="chatbubble-ellipses-outline" size={20} color={colors.primary} />
        </TouchableOpacity>
      </View>

      <View style={styles.langs}>
        {LANGS.map((l) => (
          <TouchableOpacity key={l.key} onPress={() => setLang(l.key)} disabled={phase === "listening" || phase === "thinking"}
            style={[styles.lang, lang === l.key && styles.langActive]} accessibilityRole="button" accessibilityState={{ selected: lang === l.key }}>
            <Text style={[styles.langText, lang === l.key && styles.langTextActive]}>{l.label}</Text>
          </TouchableOpacity>
        ))}
      </View>

      {emergency ? (
        <View style={styles.emergency}>
          <Text style={styles.emergencyTitle}>Are you in danger?</Text>
          <View style={styles.emergencyRow}>
            <TouchableOpacity style={styles.sosBtn} onPress={() => { stopEverything(); navigation.navigate("SOS"); }} accessibilityRole="button">
              <AppIcon name="alert-circle" size={18} color="#FFFFFF" />
              <Text style={styles.sosText}>Open SOS</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.callBtn} onPress={() => Linking.openURL("tel:112")} accessibilityRole="button">
              <AppIcon name="call" size={18} color="#DC2626" />
              <Text style={styles.callText}>Call 112</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : null}

      <ScrollView style={styles.middle} contentContainerStyle={styles.middleContent}>
        {heard ? <Text style={styles.heard}>“{heard}”</Text> : null}
        {answer ? <Text style={styles.answer}>{toSpeech(answer)}</Text> : null}
        {message ? <Text style={styles.message}>{message}</Text> : null}
        {!heard && !answer && !message ? (
          <Text style={styles.hint}>Try: “Plan a 2-day trip to Goa”, “How do I send an SOS?”, “Is it safe to travel at night in Mumbai?”</Text>
        ) : null}
        {trip ? (
          <TouchableOpacity style={styles.tripBtn} onPress={() => { stopEverything(); navigation.navigate("PlanTrip", { prefill: trip }); }}>
            <AppIcon name="map" size={16} color="#FFFFFF" />
            <Text style={styles.tripText}>Create Your Trip: {trip.destination}</Text>
          </TouchableOpacity>
        ) : null}
      </ScrollView>

      <View style={styles.bottom}>
        <Text style={styles.status}>{status}</Text>
        <TouchableOpacity onPress={onMic} activeOpacity={0.85} disabled={phase === "thinking"}
          accessibilityRole="button" accessibilityLabel={phase === "listening" ? "Stop listening" : "Speak to TrustTrip AI"}>
          <Animated.View style={[styles.glow, { opacity: glow, transform: [{ scale }] }]} />
          <LinearGradient
            colors={phase === "listening" ? ["#5B8DEF", "#6957F5"] : phase === "speaking" ? ["#8E80FF", "#5145CD"] : ["#6957F5", "#5B8DEF"]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.orb}
          >
            <AppIcon name={phase === "speaking" ? "volume-high" : phase === "thinking" ? "sparkles" : "mic"} size={38} color="#FFFFFF" />
          </LinearGradient>
        </TouchableOpacity>
        <Text style={styles.footnote}>Your voice is turned into text on your phone and sent to TrustTrip AI. Emergency? Use SOS or call 112.</Text>
      </View>
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, paddingHorizontal: 20 },
  top: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  close: { width: 44, height: 44, borderRadius: 22, backgroundColor: "rgba(255,255,255,0.85)", borderWidth: 1, borderColor: "rgba(255,255,255,0.65)", alignItems: "center", justifyContent: "center" },
  brand: { color: colors.textPrimary, fontSize: 18, fontWeight: "800" },
  langs: { flexDirection: "row", justifyContent: "center", gap: 8, marginTop: 16 },
  lang: { paddingHorizontal: 16, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: "rgba(255,255,255,0.8)", backgroundColor: "rgba(255,255,255,0.6)" },
  langActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  langText: { color: colors.textSecondary, fontWeight: "700", fontSize: 13 },
  langTextActive: { color: "#FFFFFF" },
  emergency: { marginTop: 16, backgroundColor: "rgba(255, 240, 242, 0.95)", borderColor: "#FCA5A5", borderWidth: 1, borderRadius: 22, padding: 14 },
  emergencyTitle: { color: "#B91C1C", fontWeight: "800", fontSize: 15, marginBottom: 10, textAlign: "center" },
  emergencyRow: { flexDirection: "row", gap: 10 },
  sosBtn: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, backgroundColor: "#DC2626", borderRadius: 999, paddingVertical: 12 },
  sosText: { color: "#FFFFFF", fontWeight: "800" },
  callBtn: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, backgroundColor: "#FFFFFF", borderRadius: 999, paddingVertical: 12, borderWidth: 1, borderColor: "#FCA5A5" },
  callText: { color: "#DC2626", fontWeight: "800" },
  middle: { flex: 1, marginTop: 12 },
  middleContent: { flexGrow: 1, justifyContent: "center", paddingVertical: 16 },
  heard: { color: colors.textSecondary, fontSize: 18, fontStyle: "italic", textAlign: "center", marginBottom: 18 },
  answer: { color: colors.textPrimary, fontSize: 19, lineHeight: 28, textAlign: "center", fontWeight: "600" },
  message: { color: colors.danger, fontSize: 15, textAlign: "center", marginTop: 12 },
  hint: { color: colors.textMuted, fontSize: 15, lineHeight: 22, textAlign: "center" },
  tripBtn: { flexDirection: "row", alignSelf: "center", alignItems: "center", gap: 8, backgroundColor: colors.primary, paddingHorizontal: 18, paddingVertical: 12, borderRadius: 999, marginTop: 20 },
  tripText: { color: "#FFFFFF", fontWeight: "800" },
  bottom: { alignItems: "center" },
  status: { color: colors.textSecondary, fontSize: 14, fontWeight: "700", marginBottom: 18 },
  glow: { position: "absolute", width: 118, height: 118, borderRadius: 59, backgroundColor: "#8E80FF", top: -12, left: -12 },
  orb: { width: 94, height: 94, borderRadius: 47, alignItems: "center", justifyContent: "center", borderWidth: 3, borderColor: "rgba(255,255,255,0.9)" },
  footnote: { color: colors.textMuted, fontSize: 11, textAlign: "center", marginTop: 18, paddingHorizontal: 12 },
});
