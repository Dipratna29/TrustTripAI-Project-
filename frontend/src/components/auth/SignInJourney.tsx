import React, { useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import Svg, { Circle, Defs, G, Path, RadialGradient, Rect, Stop } from "react-native-svg";
import AppIcon from "../common/AppIcon";

/**
 * Full-screen "travel journey" shown while a sign-in request is in flight.
 *
 *   phase "loading": logo reveal -> dotted flight route with a flying plane, bouncing location pin,
 *                    drifting clouds and landmark silhouettes -> rotating messages + bouncing dots.
 *                    Runs for exactly as long as the real request (no fixed duration).
 *   phase "success": glowing checkmark + "Welcome to TrustTrip!", then fades out (onFinished).
 *   phase "failure": fades out quickly so the login screen can show the error (onFinished).
 *
 * Everything is drawn live with react-native-svg and the native Animated driver; loops and timers
 * stop on unmount. With "Reduce motion" on, movement is replaced by simple fades.
 */

export type JourneyPhase = "loading" | "success" | "failure";

const PURPLE = "#7952F5";
const LAVENDER = "#E8E0FF";
const NAVY = "#111638";

const MESSAGES = [
  "Preparing your next adventure...",
  "Finding your journey...",
  "Connecting you to new destinations...",
  "Your journey starts here...",
];
const SLOW_SERVER_MS = 9000;

// Material Design icon paths (Apache 2.0)
const PLANE =
  "M21 16v-2l-8-5V3.5c0-.83-.67-1.5-1.5-1.5S10 2.67 10 3.5V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z";
const PIN =
  "M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5c-1.38 0-2.5-1.12-2.5-2.5s1.12-2.5 2.5-2.5 2.5 1.12 2.5 2.5-1.12 2.5-2.5 2.5z";

type Pt = { x: number; y: number };
const bezier = (t: number, a: Pt, c: Pt, b: Pt): Pt => ({
  x: (1 - t) * (1 - t) * a.x + 2 * (1 - t) * t * c.x + t * t * b.x,
  y: (1 - t) * (1 - t) * a.y + 2 * (1 - t) * t * c.y + t * t * b.y,
});
const tangentDeg = (t: number, a: Pt, c: Pt, b: Pt) => {
  const dx = 2 * (1 - t) * (c.x - a.x) + 2 * t * (b.x - c.x);
  const dy = 2 * (1 - t) * (c.y - a.y) + 2 * t * (b.y - c.y);
  return (Math.atan2(dy, dx) * 180) / Math.PI + 90; // plane glyph points up
};

function Cloud({ width, opacity }: { width: number; opacity: number }) {
  const h = width * 0.45;
  return (
    <Svg width={width} height={h} viewBox="0 0 100 45">
      <G fill="#FFFFFF" opacity={opacity}>
        <Circle cx="30" cy="28" r="15" />
        <Circle cx="52" cy="20" r="19" />
        <Circle cx="74" cy="29" r="13" />
        <Rect x="18" y="28" width="66" height="15" rx="7.5" />
      </G>
    </Svg>
  );
}

/** Soft silhouettes: Eiffel Tower, Taj Mahal, Big Ben, Gateway of India. */
function Landmarks({ width }: { width: number }) {
  const h = 120;
  return (
    <Svg width={width} height={h} viewBox="0 0 400 120" preserveAspectRatio="xMidYMax meet">
      <G fill="#D8CCFF" opacity={0.75}>
        {/* Eiffel Tower */}
        <Path d="M50 120 L62 70 L66 40 L68 8 L70 8 L72 40 L76 70 L88 120 L80 120 Q69 96 58 120 Z" />
        <Rect x="58" y="68" width="22" height="4" rx="1" />
        <Rect x="63" y="40" width="12" height="3" rx="1" />
        {/* Taj Mahal */}
        <Path d="M125 120 L125 78 L205 78 L205 120 Z" />
        <Path d="M140 78 Q140 46 165 40 Q190 46 190 78 Z" />
        <Rect x="163.5" y="28" width="3" height="13" />
        <Rect x="116" y="56" width="5" height="64" />
        <Rect x="209" y="56" width="5" height="64" />
        <Circle cx="118.5" cy="55" r="4" />
        <Circle cx="211.5" cy="55" r="4" />
        {/* Big Ben */}
        <Rect x="250" y="44" width="22" height="76" />
        <Path d="M248 46 L261 18 L274 46 Z" />
        <Rect x="259.5" y="6" width="3" height="14" />
        <Circle cx="261" cy="58" r="6" fill="#EFE9FF" />
        {/* Gateway of India */}
        <Path d="M300 120 L300 66 L372 66 L372 120 L350 120 L350 92 Q336 74 322 92 L322 120 Z" />
        <Rect x="296" y="58" width="80" height="9" rx="2" />
        <Rect x="300" y="48" width="10" height="11" />
        <Rect x="362" y="48" width="10" height="11" />
      </G>
    </Svg>
  );
}

export default function SignInJourney({ phase, onFinished }: { phase: JourneyPhase; onFinished: () => void }) {
  const { width: W, height: H } = useWindowDimensions();
  const [reduced, setReduced] = useState(false);
  const [message, setMessage] = useState(0);
  const [slow, setSlow] = useState(false);

  // Shared animated values
  const overlay = useRef(new Animated.Value(0)).current;
  const logo = useRef(new Animated.Value(0)).current;
  const journey = useRef(new Animated.Value(0)).current;
  const flight = useRef(new Animated.Value(0)).current;
  const bounce = useRef(new Animated.Value(0)).current;
  const orbit = useRef(new Animated.Value(0)).current;
  const cloud = useRef(new Animated.Value(0)).current;
  const msgFade = useRef(new Animated.Value(1)).current;
  const dots = useRef([0, 1, 2].map(() => new Animated.Value(0))).current;
  const success = useRef(new Animated.Value(0)).current;
  const glow = useRef(new Animated.Value(0)).current;
  const loops = useRef<Animated.CompositeAnimation[]>([]);
  const timers = useRef<ReturnType<typeof setTimeout | typeof setInterval>[]>([]);
  const finishedRef = useRef(onFinished);
  finishedRef.current = onFinished;

  // Route geometry (responsive)
  const routeW = Math.min(W, 520);
  const routeH = Math.min(220, H * 0.26);
  const A: Pt = { x: routeW * 0.08, y: routeH * 0.82 };
  const C: Pt = { x: routeW * 0.48, y: -routeH * 0.18 };
  const B: Pt = { x: routeW * 0.86, y: routeH * 0.5 };
  const routePath = `M${A.x} ${A.y} Q${C.x} ${C.y} ${B.x} ${B.y}`;
  const samples = useMemo(() => Array.from({ length: 25 }, (_, i) => i / 24), []);
  const planeX = flight.interpolate({ inputRange: samples, outputRange: samples.map((t) => bezier(t, A, C, B).x - 12) });
  const planeY = flight.interpolate({ inputRange: samples, outputRange: samples.map((t) => bezier(t, A, C, B).y - 12) });
  const planeRot = flight.interpolate({ inputRange: samples, outputRange: samples.map((t) => `${tangentDeg(t, A, C, B)}deg`) });

  const startLoop = (anim: Animated.CompositeAnimation) => {
    loops.current.push(anim);
    anim.start();
  };

  useEffect(() => {
    let cancelled = false;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((v) => !cancelled && setReduced(!!v))
      .catch(() => {});
    return () => {
      cancelled = true;
      loops.current.forEach((l) => l.stop());
      timers.current.forEach((t) => clearTimeout(t as any));
    };
  }, []);

  // Phase 1-3: entrance, journey and loading loops (restarted without motion if Reduce motion turns out to be on)
  useEffect(() => {
    loops.current.forEach((l) => l.stop());
    loops.current = [];
    Animated.timing(overlay, { toValue: 1, duration: 220, useNativeDriver: true }).start();
    if (reduced) {
      logo.setValue(1);
      journey.setValue(1);
    } else {
      Animated.sequence([
        Animated.spring(logo, { toValue: 1, useNativeDriver: true, speed: 10, bounciness: 8 }),
        Animated.timing(journey, { toValue: 1, duration: 600, easing: Easing.out(Easing.cubic), useNativeDriver: true }),
      ]).start();
      startLoop(Animated.loop(Animated.sequence([
        Animated.delay(900),
        Animated.timing(flight, { toValue: 1, duration: 2200, easing: Easing.inOut(Easing.cubic), useNativeDriver: true }),
        Animated.delay(250),
        Animated.timing(flight, { toValue: 0, duration: 0, useNativeDriver: true }),
      ])));
      startLoop(Animated.loop(Animated.sequence([
        Animated.timing(bounce, { toValue: 1, duration: 520, easing: Easing.out(Easing.quad), useNativeDriver: true }),
        Animated.timing(bounce, { toValue: 0, duration: 520, easing: Easing.bounce, useNativeDriver: true }),
      ])));
      startLoop(Animated.loop(Animated.timing(orbit, { toValue: 1, duration: 2400, easing: Easing.linear, useNativeDriver: true })));
      startLoop(Animated.loop(Animated.timing(cloud, { toValue: 1, duration: 16000, easing: Easing.linear, useNativeDriver: true })));
      dots.forEach((d, i) =>
        startLoop(Animated.loop(Animated.sequence([
          Animated.delay(i * 150),
          Animated.timing(d, { toValue: 1, duration: 300, easing: Easing.out(Easing.quad), useNativeDriver: true }),
          Animated.timing(d, { toValue: 0, duration: 300, easing: Easing.in(Easing.quad), useNativeDriver: true }),
          Animated.delay((2 - i) * 150 + 150),
        ])))
      );
    }
    const rotate = setInterval(() => {
      Animated.timing(msgFade, { toValue: 0, duration: 220, useNativeDriver: true }).start(() => {
        setMessage((m) => (m + 1) % MESSAGES.length);
        Animated.timing(msgFade, { toValue: 1, duration: 260, useNativeDriver: true }).start();
      });
    }, 2300);
    const slowTimer = setTimeout(() => setSlow(true), SLOW_SERVER_MS);
    timers.current.push(rotate, slowTimer);
    return () => {
      clearInterval(rotate);
      clearTimeout(slowTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reduced]);

  // Phase 4 / failure: finish and hand back
  useEffect(() => {
    if (phase === "success") {
      Animated.parallel([
        Animated.spring(success, { toValue: 1, useNativeDriver: true, speed: 12, bounciness: 10 }),
        Animated.loop(Animated.sequence([
          Animated.timing(glow, { toValue: 1, duration: 600, useNativeDriver: true }),
          Animated.timing(glow, { toValue: 0, duration: 600, useNativeDriver: true }),
        ]), { iterations: 2 }),
      ]).start();
      const t = setTimeout(() => {
        Animated.timing(overlay, { toValue: 0, duration: 380, easing: Easing.in(Easing.quad), useNativeDriver: true })
          .start(() => finishedRef.current());
      }, reduced ? 700 : 1250);
      timers.current.push(t);
    } else if (phase === "failure") {
      Animated.timing(overlay, { toValue: 0, duration: 260, useNativeDriver: true }).start(() => finishedRef.current());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  const logoScale = logo.interpolate({ inputRange: [0, 1], outputRange: [0.6, 1] });
  const journeyShift = journey.interpolate({ inputRange: [0, 1], outputRange: [16, 0] });
  const pinLift = bounce.interpolate({ inputRange: [0, 1], outputRange: [0, -10] });
  const orbitRot = orbit.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] });
  const cloudA = cloud.interpolate({ inputRange: [0, 1], outputRange: [-140, W + 40] });
  const cloudB = cloud.interpolate({ inputRange: [0, 1], outputRange: [W * 0.55, W * 0.55 - (W + 180)] });
  const successScale = success.interpolate({ inputRange: [0, 1], outputRange: [0.3, 1] });
  const glowScale = glow.interpolate({ inputRange: [0, 1], outputRange: [1, 1.35] });
  const glowOpacity = glow.interpolate({ inputRange: [0, 1], outputRange: [0.45, 0] });
  const showSuccess = phase === "success";

  return (
    <Animated.View
      style={[StyleSheet.absoluteFill, styles.root, { opacity: overlay }]}
      accessibilityViewIsModal
      accessibilityLiveRegion="polite"
      accessibilityLabel={showSuccess ? "Signed in. Welcome to TrustTrip." : "Signing you in"}
    >
      <LinearGradient colors={["#FFFFFF", "#F4EFFF", LAVENDER]} style={StyleSheet.absoluteFill} start={{ x: 0, y: 0 }} end={{ x: 0.3, y: 1 }} />

      {/* Drifting clouds */}
      <Animated.View style={[styles.cloud, { top: H * 0.1, transform: [{ translateX: reduced ? 20 : cloudA }] }]} pointerEvents="none">
        <Cloud width={120} opacity={0.9} />
      </Animated.View>
      <Animated.View style={[styles.cloud, { top: H * 0.5, transform: [{ translateX: reduced ? W * 0.6 : cloudB }] }]} pointerEvents="none">
        <Cloud width={90} opacity={0.75} />
      </Animated.View>

      {/* Phase 1: logo */}
      <Animated.View style={[styles.logoBlock, { marginTop: H * 0.12, opacity: logo, transform: [{ scale: logoScale }] }]}>
        <View style={styles.logoGlowWrap} pointerEvents="none">
          <Svg width={200} height={200}>
            <Defs>
              <RadialGradient id="logoGlow" cx="50%" cy="50%" r="50%">
                <Stop offset="0%" stopColor={PURPLE} stopOpacity={0.35} />
                <Stop offset="100%" stopColor={PURPLE} stopOpacity={0} />
              </RadialGradient>
            </Defs>
            <Circle cx="100" cy="100" r="100" fill="url(#logoGlow)" />
          </Svg>
        </View>
        <View style={styles.logoTile}>
          <AppIcon name="shield-checkmark" size={46} color={PURPLE} />
        </View>
        <Text style={styles.brand}>
          Trust<Text style={{ color: PURPLE }}>Trip</Text>
        </Text>
        <Text style={styles.tagline}>Travel Safe, Travel Smart.</Text>
      </Animated.View>

      {/* Phase 2: journey */}
      <Animated.View style={[styles.routeWrap, { width: routeW, height: routeH, opacity: journey, transform: [{ translateY: journeyShift }] }]}>
        <Svg width={routeW} height={routeH}>
          <Path d={routePath} stroke={PURPLE} strokeOpacity={0.45} strokeWidth={3} strokeDasharray="1 10" strokeLinecap="round" fill="none" />
          <Circle cx={A.x} cy={A.y} r={5} fill={PURPLE} opacity={0.5} />
        </Svg>
        {!showSuccess ? (
          <Animated.View style={[styles.plane, { transform: [{ translateX: planeX }, { translateY: planeY }, { rotate: planeRot }] }]}>
            <Svg width={24} height={24} viewBox="0 0 24 24">
              <Path d={PLANE} fill={PURPLE} />
            </Svg>
          </Animated.View>
        ) : null}
        <Animated.View style={[styles.pinWrap, { left: B.x - 22, top: B.y - 40, transform: [{ translateY: reduced ? 0 : pinLift }] }]}>
          <Animated.View style={[styles.orbit, { transform: [{ rotate: reduced ? "0deg" : orbitRot }] }]}>
            <View style={styles.orbitDot} />
          </Animated.View>
          <Svg width={44} height={44} viewBox="0 0 24 24">
            <Path d={PIN} fill={PURPLE} />
          </Svg>
        </Animated.View>
      </Animated.View>

      {/* Phase 3 / 4 */}
      <View style={styles.status}>
        {showSuccess ? (
          <Animated.View style={{ alignItems: "center", opacity: success, transform: [{ scale: successScale }] }}>
            <View style={styles.checkWrap}>
              <Animated.View style={[styles.checkGlow, { opacity: glowOpacity, transform: [{ scale: glowScale }] }]} />
              <LinearGradient colors={["#7952F5", "#5B8DEF"]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.check}>
                <AppIcon name="checkmark" size={36} color="#FFFFFF" />
              </LinearGradient>
            </View>
            <Text style={styles.welcome}>Welcome to TrustTrip!</Text>
          </Animated.View>
        ) : (
          <>
            <Animated.Text style={[styles.message, { opacity: msgFade }]} numberOfLines={2}>
              {MESSAGES[message]}
            </Animated.Text>
            <View style={styles.dots}>
              {dots.map((d, i) => (
                <Animated.View
                  key={i}
                  style={[styles.dot, { transform: [{ translateY: reduced ? 0 : d.interpolate({ inputRange: [0, 1], outputRange: [0, -9] }) }] }]}
                />
              ))}
            </View>
            {slow ? <Text style={styles.slow}>Waking up the server, this can take up to a minute...</Text> : null}
          </>
        )}
      </View>

      <View style={styles.landmarks} pointerEvents="none">
        <Landmarks width={Math.min(W, 560)} />
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: { zIndex: 1000, elevation: 1000, alignItems: "center", overflow: "hidden", backgroundColor: "#FFFFFF" },
  cloud: { position: "absolute", left: 0 },
  logoBlock: { alignItems: "center" },
  logoGlowWrap: { position: "absolute", top: -60 },
  logoTile: {
    width: 88,
    height: 88,
    borderRadius: 28,
    backgroundColor: "rgba(255,255,255,0.85)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.9)",
    alignItems: "center",
    justifyContent: "center",
    shadowColor: PURPLE,
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.25,
    shadowRadius: 20,
    elevation: 8,
  },
  brand: { fontSize: 38, fontWeight: "900", color: NAVY, letterSpacing: -0.8, marginTop: 18 },
  tagline: { fontSize: 15, color: "#5B5F80", marginTop: 4, fontWeight: "600" },
  routeWrap: { marginTop: 28 },
  plane: { position: "absolute", left: 0, top: 0, width: 24, height: 24 },
  pinWrap: { position: "absolute", width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  orbit: { position: "absolute", width: 64, height: 64, borderRadius: 32, borderWidth: 1, borderColor: "rgba(121,82,245,0.25)", top: -10, left: -10 },
  orbitDot: { position: "absolute", top: -4, left: 28, width: 8, height: 8, borderRadius: 4, backgroundColor: PURPLE },
  status: { alignItems: "center", marginTop: 18, paddingHorizontal: 28, minHeight: 150 },
  message: { fontSize: 17, fontWeight: "700", color: NAVY, textAlign: "center" },
  dots: { flexDirection: "row", gap: 8, marginTop: 16, height: 20, alignItems: "flex-end" },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: PURPLE },
  slow: { fontSize: 12, color: "#6B6F90", marginTop: 14, textAlign: "center" },
  checkWrap: { width: 84, height: 84, alignItems: "center", justifyContent: "center" },
  checkGlow: { position: "absolute", width: 84, height: 84, borderRadius: 42, backgroundColor: PURPLE },
  check: { width: 72, height: 72, borderRadius: 36, alignItems: "center", justifyContent: "center", borderWidth: 3, borderColor: "#FFFFFF" },
  welcome: { fontSize: 22, fontWeight: "900", color: NAVY, marginTop: 14, letterSpacing: -0.3 },
  landmarks: { position: "absolute", bottom: 0, left: 0, right: 0, alignItems: "center" },
});
