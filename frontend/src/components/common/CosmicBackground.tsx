import React, { ReactNode } from "react";
import { StatusBar, StyleProp, StyleSheet, View, ViewStyle } from "react-native";
import { SafeAreaView, Edge } from "react-native-safe-area-context";
import Svg, { Defs, RadialGradient, Stop, Ellipse } from "react-native-svg";
import { colors } from "../../theme";

interface ScreenCanvasProps {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  /** Kept for backwards compatibility; every screen uses the light lavender canvas. */
  variant?: "dark" | "light";
  /** Soft purple / blue light orbs behind the content (default on). */
  showAtmosphericGlow?: boolean;
  /** Safe-area edges to pad. Bottom is left to CustomBottomNav / footers by default. */
  edges?: Edge[];
}

/** One soft glowing orb: a radial gradient that fades to fully transparent (no hard edge). */
function Orb({ id, color, size, style }: { id: string; color: string; size: number; style: StyleProp<ViewStyle> }) {
  return (
    <View pointerEvents="none" style={[{ position: "absolute", width: size, height: size }, style]}>
      <Svg width={size} height={size}>
        <Defs>
          <RadialGradient id={id} cx="50%" cy="50%" r="50%">
            <Stop offset="0%" stopColor={color} stopOpacity={0.55} />
            <Stop offset="55%" stopColor={color} stopOpacity={0.18} />
            <Stop offset="100%" stopColor={color} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Ellipse cx={size / 2} cy={size / 2} rx={size / 2} ry={size / 2} fill={`url(#${id})`} />
      </Svg>
    </View>
  );
}

/**
 * TrustTrip screen canvas: light lavender background with soft purple and blue light orbs
 * (ambient lighting for the glass cards). The orbs are static on purpose: a never-ending
 * animation behind text fields makes Android cancel the keyboard's opening animation.
 * Pads the safe area so content clears the status bar and notches.
 */
export default function CosmicBackground({
  children,
  style,
  showAtmosphericGlow = true,
  edges = ["top", "left", "right"],
}: ScreenCanvasProps) {
  return (
    <SafeAreaView edges={edges} style={[styles.safeArea, style]}>
      <StatusBar barStyle="dark-content" backgroundColor={colors.background} translucent={false} />
      {showAtmosphericGlow ? (
        <View style={[StyleSheet.absoluteFill, styles.orbLayer]} pointerEvents="none">
          <Orb id="orbPurple" color="#9B8CFF" size={420} style={{ top: -170, right: -150 }} />
          <Orb id="orbBlue" color="#8FB2FF" size={380} style={{ top: 260, left: -190 }} />
          <Orb id="orbLilac" color="#C7B8FF" size={340} style={{ top: 620, right: -160 }} />
        </View>
      ) : null}
      <View style={styles.container}>{children}</View>
    </SafeAreaView>
  );
}

export const ScreenCanvas = CosmicBackground;

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.background,
  },
  orbLayer: {
    overflow: "hidden",
  },
  container: {
    flex: 1,
  },
});
