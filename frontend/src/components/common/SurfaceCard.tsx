import React, { ReactNode, useRef } from "react";
import { Animated, Pressable, StyleProp, StyleSheet, View, ViewStyle } from "react-native";
import { colors, radius, shadows } from "../../theme";

export interface SurfaceCardProps {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  onPress?: () => void;
  variant?: "default" | "elevated" | "highlight" | "danger" | "interactive" | "cream";
  glow?: boolean;
  activeOpacity?: number;
  accessibilityLabel?: string;
}

/**
 * TrustTrip glass card: translucent white over the lavender canvas, hairline white border,
 * soft purple ambient shadow and 22 px corners. Tappable cards press down slightly.
 */
export default function SurfaceCard({
  children,
  style,
  onPress,
  variant = "default",
  glow = false,
  accessibilityLabel,
}: SurfaceCardProps) {
  const scale = useRef(new Animated.Value(1)).current;

  const tone: Record<string, ViewStyle> = {
    default: { backgroundColor: colors.glass, borderColor: colors.glassBorder },
    elevated: { backgroundColor: colors.glassStrong, borderColor: colors.glassBorder },
    interactive: { backgroundColor: colors.glassStrong, borderColor: colors.primaryBorder },
    highlight: { backgroundColor: "rgba(233, 231, 255, 0.85)", borderColor: colors.glassBorder },
    danger: { backgroundColor: "rgba(255, 240, 242, 0.92)", borderColor: colors.borderDanger },
    cream: { backgroundColor: "rgba(255, 246, 230, 0.92)", borderColor: "rgba(245, 165, 36, 0.3)" },
  };

  const cardStyles: StyleProp<ViewStyle> = [
    styles.card,
    tone[variant] || tone.default,
    variant === "elevated" || variant === "interactive" ? shadows.elevated : shadows.cardSoft,
    glow && shadows.glowPrimary,
    variant === "danger" && shadows.glowDanger,
    style,
  ];

  if (!onPress) return <View style={cardStyles}>{children}</View>;

  const animate = (to: number) =>
    Animated.spring(scale, { toValue: to, useNativeDriver: true, speed: 40, bounciness: 4 }).start();

  return (
    <Pressable
      onPress={onPress}
      onPressIn={() => animate(0.975)}
      onPressOut={() => animate(1)}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
    >
      <Animated.View style={[cardStyles, { transform: [{ scale }] }]}>{children}</Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: radius.card,
    borderWidth: 1,
    padding: 16,
    overflow: "hidden",
  },
});
