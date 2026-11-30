import React, { useRef, useState } from "react";
import { View, Text, StyleSheet, TouchableOpacity, Pressable, Animated, Easing } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Circle } from "react-native-svg";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import AppIcon, { IconName } from "./AppIcon";
import { colors, radius, shadows } from "../../theme";

export type TabKey = "Home" | "Guide" | "SOS" | "MyComplaints" | "Activity" | "Profile";

interface CustomBottomNavProps {
  activeTab: TabKey;
  navigation: any;
}

interface TabItem {
  key: TabKey;
  label: string;
  iconActive: IconName;
  iconInactive: IconName;
  screen: string;
  isCenter?: boolean;
}

const TABS: TabItem[] = [
  { key: "Home", label: "Home", iconActive: "home", iconInactive: "home-outline", screen: "Home" },
  { key: "Guide", label: "Explore", iconActive: "compass", iconInactive: "compass-outline", screen: "Guide" },
  { key: "SOS", label: "AI", iconActive: "sparkles", iconInactive: "sparkles-outline", screen: "VoiceAssistant", isCenter: true },
  { key: "Activity", label: "Activity", iconActive: "document-text", iconInactive: "document-text-outline", screen: "Dashboard" },
  { key: "Profile", label: "Profile", iconActive: "person", iconInactive: "person-outline", screen: "Profile" },
];

export default function CustomBottomNav({ activeTab, navigation }: CustomBottomNavProps) {
  const handleTabPress = (tab: TabItem) => {
    if (activeTab === tab.key && tab.screen === "Home") return;
    navigation.navigate(tab.screen);
  };

  const insets = useSafeAreaInsets();

  return (
    <View style={[styles.outerContainer, { paddingBottom: Math.max(insets.bottom, 8) + 4 }]}>
      <View style={styles.navBar}>
        {TABS.map((tab) => {
          const isActive =
            activeTab === tab.key ||
            (tab.key === "Activity" && activeTab === "MyComplaints") ||
            (tab.key === "MyComplaints" && activeTab === "Activity");

          if (tab.isCenter) {
            return <HoldToTalkButton key={tab.key} onActivate={() => navigation.navigate("VoiceAssistant", { autoStart: true })} />;
          }

          return (
            <TouchableOpacity
              key={tab.key}
              activeOpacity={0.7}
              onPress={() => handleTabPress(tab)}
              style={styles.tabItem}
            >
              <View style={styles.iconContainer}>
                {isActive && <View style={styles.activeDot} />}
                <AppIcon
                  name={isActive ? tab.iconActive : tab.iconInactive}
                  size={20}
                  color={isActive ? colors.primary : "#A9A6C9"}
                />
              </View>
              <Text
                style={[
                  styles.tabLabel,
                  { color: isActive ? colors.primary : "#8E8BB0" },
                  isActive && { fontWeight: "700" },
                ]}
              >
                {tab.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
}

const HOLD_MS = 5000;
const SIZE = 64;
const STROKE = 4;
const R = (SIZE - STROKE) / 2;
const CIRC = 2 * Math.PI * R;
const AnimatedCircle = Animated.createAnimatedComponent(Circle);

/** Hold for 5 seconds to open the voice assistant; a ring fills while holding. A short tap shows how. */
function HoldToTalkButton({ onActivate }: { onActivate: () => void }) {
  const progress = useRef(new Animated.Value(0)).current;
  const anim = useRef<Animated.CompositeAnimation | null>(null);
  const pressedAt = useRef(0);
  const [holding, setHolding] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(5);
  const [hint, setHint] = useState(false);
  const hintTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const onPressIn = () => {
    pressedAt.current = Date.now();
    setHolding(true);
    setHint(false);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    const id = progress.addListener(({ value }) => setSecondsLeft(Math.max(1, Math.ceil(5 - value * 5))));
    anim.current = Animated.timing(progress, { toValue: 1, duration: HOLD_MS, easing: Easing.linear, useNativeDriver: false });
    anim.current.start(({ finished }) => {
      progress.removeListener(id);
      if (finished) {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        setHolding(false);
        progress.setValue(0);
        onActivate();
      }
    });
  };

  const onPressOut = () => {
    if (!holding) return;
    anim.current?.stop();
    setHolding(false);
    Animated.timing(progress, { toValue: 0, duration: 180, useNativeDriver: false }).start();
    if (Date.now() - pressedAt.current < 4900) {
      setHint(true);
      if (hintTimer.current) clearTimeout(hintTimer.current);
      hintTimer.current = setTimeout(() => setHint(false), 2600);
    }
  };

  const dashoffset = progress.interpolate({ inputRange: [0, 1], outputRange: [CIRC, 0] });

  return (
    <View style={styles.centerWrap}>
      {hint ? (
        <View style={styles.hintBubble} pointerEvents="none">
          <Text style={styles.hintText}>Hold for 5 seconds to talk to TrustTrip AI</Text>
        </View>
      ) : null}
      <Pressable
        onPressIn={onPressIn}
        onPressOut={onPressOut}
        style={styles.centerButtonOuter}
        accessibilityRole="button"
        accessibilityLabel="TrustTrip AI voice assistant. Hold for 5 seconds to talk."
        accessibilityActions={[{ name: "activate", label: "Talk to TrustTrip AI" }]}
        onAccessibilityAction={(e) => e.nativeEvent.actionName === "activate" && onActivate()}
      >
        <Svg width={SIZE} height={SIZE} style={StyleSheet.absoluteFill}>
          <Circle cx={SIZE / 2} cy={SIZE / 2} r={R} stroke="rgba(255,255,255,0.95)" strokeWidth={STROKE} fill="none" />
          <AnimatedCircle
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={R}
            stroke="#55C99A"
            strokeWidth={STROKE}
            fill="none"
            strokeDasharray={`${CIRC} ${CIRC}`}
            strokeDashoffset={dashoffset}
            strokeLinecap="round"
            transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}
          />
        </Svg>
        <LinearGradient
          colors={holding ? ["#5145CD", "#4F7BE0"] : ["#6957F5", "#5B8DEF"]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.centerButtonInner}
        >
          {holding ? (
            <Text style={styles.countdown}>{secondsLeft}</Text>
          ) : (
            <AppIcon name="sparkles" size={22} color={colors.white} />
          )}
          <Text style={styles.centerLabel}>{holding ? "HOLD" : "AI"}</Text>
        </LinearGradient>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  centerWrap: { alignItems: "center", justifyContent: "center" },
  hintBubble: {
    position: "absolute",
    bottom: 66,
    width: 210,
    backgroundColor: "#17172B",
    borderRadius: 14,
    paddingVertical: 8,
    paddingHorizontal: 10,
  },
  hintText: { color: "#FFFFFF", fontSize: 12, fontWeight: "700", textAlign: "center" },
  countdown: { color: "#FFFFFF", fontSize: 20, fontWeight: "900", lineHeight: 22 },
  outerContainer: {
    paddingHorizontal: 16,
    paddingTop: 4,
    backgroundColor: "transparent",
  },
  navBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-around",
    backgroundColor: "rgba(255, 255, 255, 0.94)",
    borderRadius: 30,
    paddingVertical: 9,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderColor: colors.glassBorder,
    shadowColor: "#4B3FC9",
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.14,
    shadowRadius: 24,
    elevation: 10,
  },
  tabItem: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 2,
    paddingHorizontal: 8,
    minWidth: 54,
  },
  iconContainer: {
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
    height: 24,
  },
  activeDot: {
    position: "absolute",
    top: -6,
    width: 18,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.primary,
  },
  tabLabel: {
    fontSize: 10,
    fontWeight: "600",
    marginTop: 2,
  },
  centerButtonOuter: {
    top: -14,
    width: SIZE,
    height: SIZE,
    borderRadius: SIZE / 2,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: colors.primary,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.4,
    shadowRadius: 14,
    elevation: 10,
  },
  centerButtonInner: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: "center",
    justifyContent: "center",
  },
  centerLabel: {
    color: colors.white,
    fontSize: 8,
    fontWeight: "900",
    letterSpacing: 0.5,
    marginTop: -2,
  },
});
