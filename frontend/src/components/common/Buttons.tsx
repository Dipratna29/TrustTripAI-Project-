import React, { ReactNode, useRef } from "react";
import { ActivityIndicator, Animated, Pressable, StyleProp, StyleSheet, Text, TextStyle, View, ViewStyle } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { Ionicons } from "./AppIcon";
import { colors, gradients, radius, shadows, typography } from "../../theme";

export interface ButtonProps {
  title: string;
  onPress: () => void;
  variant?: "primary" | "secondary" | "danger" | "outline" | "ghost" | "cream";
  size?: "sm" | "md" | "lg";
  loading?: boolean;
  disabled?: boolean;
  icon?: ReactNode | keyof typeof Ionicons.glyphMap;
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
  accessibilityLabel?: string;
}

const PADDING = {
  sm: { paddingVertical: 10, paddingHorizontal: 16, minHeight: 40 },
  md: { paddingVertical: 14, paddingHorizontal: 22, minHeight: 48 },
  lg: { paddingVertical: 16, paddingHorizontal: 26, minHeight: 54 },
};

/**
 * Pill buttons: purple-to-blue gradient with a soft glow (primary), lavender (secondary),
 * outline, ghost, red gradient (danger) and amber (cream). Press = slight shrink.
 */
export default function Button({
  title,
  onPress,
  variant = "primary",
  size = "md",
  loading = false,
  disabled = false,
  icon,
  style,
  textStyle,
  accessibilityLabel,
}: ButtonProps) {
  const scale = useRef(new Animated.Value(1)).current;
  const inactive = disabled || loading;
  const gradient = variant === "primary" ? gradients.primary : variant === "danger" ? gradients.danger : null;

  const textColor = disabled
    ? colors.textMuted
    : variant === "primary" || variant === "danger"
    ? colors.white
    : variant === "cream"
    ? "#5A3A00"
    : variant === "ghost"
    ? colors.textSecondary
    : colors.primary;

  const surface: ViewStyle = disabled
    ? { backgroundColor: "#ECEBF6", borderColor: "transparent" }
    : variant === "secondary"
    ? { backgroundColor: colors.lavender, borderColor: "rgba(105, 87, 245, 0.14)" }
    : variant === "outline"
    ? { backgroundColor: "rgba(255,255,255,0.6)", borderColor: colors.primary }
    : variant === "cream"
    ? { backgroundColor: "#FFE7B8", borderColor: "transparent" }
    : { backgroundColor: "transparent", borderColor: "transparent" };

  const renderIcon = () => {
    if (!icon) return null;
    if (typeof icon === "string") {
      const iconSize = size === "lg" ? 20 : size === "sm" ? 14 : 16;
      return (
        <View style={styles.iconWrap}>
          <Ionicons name={icon as any} size={iconSize} color={textColor} />
        </View>
      );
    }
    return React.isValidElement(icon) ? <View style={styles.iconWrap}>{icon}</View> : null;
  };

  const content = loading ? (
    <ActivityIndicator color={textColor} size="small" />
  ) : (
    <View style={styles.contentRow}>
      {renderIcon()}
      <Text
        style={[
          typography.button,
          styles.label,
          { color: textColor },
          size === "lg" && { fontSize: 16 },
          size === "sm" && { fontSize: 13 },
          textStyle,
        ]}
        numberOfLines={1}
      >
        {title}
      </Text>
    </View>
  );

  const press = (to: number) => Animated.spring(scale, { toValue: to, useNativeDriver: true, speed: 40, bounciness: 5 }).start();

  return (
    <Animated.View
      style={[
        { transform: [{ scale }] },
        !disabled && variant === "primary" && shadows.glowPrimary,
        !disabled && variant === "danger" && shadows.glowDanger,
        styles.shadowHost,
        style,
      ]}
    >
      <Pressable
        onPress={onPress}
        onPressIn={() => press(0.97)}
        onPressOut={() => press(1)}
        disabled={inactive}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel || title}
        accessibilityState={{ disabled: inactive, busy: loading }}
        style={({ pressed }) => [styles.button, { opacity: pressed ? 0.94 : 1 }]}
      >
        {gradient && !disabled ? (
          <LinearGradient colors={gradient as any} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={[styles.fill, PADDING[size]]}>
            {content}
          </LinearGradient>
        ) : (
          <View style={[styles.fill, PADDING[size], surface, styles.bordered]}>{content}</View>
        )}
      </Pressable>
    </Animated.View>
  );
}

export function PrimaryButton(props: ButtonProps) {
  return <Button {...props} variant="primary" />;
}

export function SecondaryButton(props: ButtonProps) {
  return <Button {...props} variant="secondary" />;
}

export function DangerButton(props: ButtonProps) {
  return <Button {...props} variant="danger" />;
}

const styles = StyleSheet.create({
  shadowHost: { borderRadius: radius.button },
  button: { borderRadius: radius.button, overflow: "hidden" },
  fill: { borderRadius: radius.button, alignItems: "center", justifyContent: "center" },
  bordered: { borderWidth: 1.2 },
  contentRow: { flexDirection: "row", alignItems: "center", justifyContent: "center" },
  label: { letterSpacing: 0.2 },
  iconWrap: { marginRight: 8 },
});
