/**
 * TrustTrip Design System — Colors (Lavender Glass)
 *
 * Light lavender canvas, frosted-glass white cards, purple-to-blue gradients for primary
 * actions. Every older token name is kept (screens keep working); values follow the new palette.
 *
 * Contrast: text tokens are chosen for WCAG AA on the #F6F6FC canvas and on glass cards
 * (textPrimary 15:1, textSecondary 5.2:1). textMuted (#85859E, 3.4:1) is for labels and hints
 * of 12 px bold / 14 px+ only. Danger stays coral red: SOS and alerts must read as emergencies.
 */

import { Platform } from "react-native";

// Android draws a card's elevation shadow underneath the whole card, so a see-through background
// shows it as a grey band. Android cards are therefore almost opaque; web/iOS keep real glass.
const ANDROID = Platform.OS === "android";
const glassA = (web: number, android: number) => `rgba(255, 255, 255, ${ANDROID ? android : web})`;

export const colors = {
  // Canvas
  background: "#F6F6FC",
  backgroundSecondary: "#EFEEFA",
  backgroundDeep: "#1B1840",
  backgroundDark: "#1B1840",
  backgroundNavy: "#1B1840",
  lightBackground: "#F6F6FC",
  darkCanvas: "#1B1840",

  // Glass surfaces
  surface: glassA(0.78, 0.96),
  surfaceDark: "#24204F",
  surfaceElevated: glassA(0.88, 0.98),
  surfaceHighlight: "#F0EFFB",
  surfaceGlass: glassA(0.72, 0.95),
  surfaceGlassElevated: glassA(0.9, 0.98),
  surfaceSolid: "#FFFFFF",
  cardWhite: "#FFFFFF",
  cardBorderLight: "rgba(255, 255, 255, 0.65)",
  glass: glassA(0.72, 0.95),
  glassStrong: glassA(0.9, 0.98),
  glassBorder: "rgba(255, 255, 255, 0.65)",

  // Brand: purple -> blue
  primary: "#6957F5",
  primaryDark: "#5145CD",
  primaryLight: "#8E80FF",
  primaryGlow: "rgba(105, 87, 245, 0.14)",
  primarySoft: "#E9E7FF",
  electricBlue: "#5B8DEF",
  brightBlue: "#5B8DEF",
  cyanGlow: "rgba(91, 141, 239, 0.18)",
  lavender: "#E9E7FF",
  lightBlue: "#EAF0FF",

  // Accents
  accent: "#6957F5",
  accentMint: "#55C99A",
  accentSubtle: "rgba(105, 87, 245, 0.10)",
  cream: "#F5A524",
  creamDark: "#D98A0B",
  creamSurface: "rgba(245, 165, 36, 0.12)",
  violet: "#8B5CF6",
  purple: "#6957F5",
  pink: "#E25FA6",
  blue: "#5B8DEF",
  lavenderGlow: "rgba(105, 87, 245, 0.16)",

  white: "#FFFFFF",
  black: "#000000",

  // Text
  textPrimary: "#17172B",
  textSecondary: "#5F5F7A",
  textMuted: "#85859E",
  textLight: "#F6F6FC",
  textAccent: "#6957F5",
  textInverse: "#FFFFFF",

  // Borders
  border: "#E7E5F6",
  borderSubtle: "#F0EFFB",
  borderGlass: "rgba(255, 255, 255, 0.65)",
  primaryBorder: "rgba(105, 87, 245, 0.30)",
  borderGlow: "rgba(105, 87, 245, 0.25)",
  borderDanger: "rgba(240, 68, 86, 0.35)",

  // Status
  success: "#55C99A",
  successDark: "#2E9E72",
  successSurface: "rgba(85, 201, 154, 0.14)",
  warning: "#F5A524",
  warningSurface: "rgba(245, 165, 36, 0.14)",
  danger: "#F04456",
  dangerGlow: "#E0293D",
  dangerSurface: "rgba(240, 68, 86, 0.10)",
  info: "#5B8DEF",
  infoSurface: "rgba(91, 141, 239, 0.12)",
} as const;

/** Gradients (for expo-linear-gradient `colors`) */
export const gradients = {
  primary: ["#6957F5", "#5B8DEF"] as const,
  primaryDeep: ["#5145CD", "#6957F5"] as const,
  danger: ["#F04456", "#E0293D"] as const,
  success: ["#55C99A", "#3FB487"] as const,
  canvas: ["#F6F6FC", "#F1F0FC", "#EEF2FF"] as const,
  lavenderCard: ["rgba(233, 231, 255, 0.95)", "rgba(234, 240, 255, 0.95)"] as const,
} as const;

export type ColorsType = typeof colors;
export default colors;
