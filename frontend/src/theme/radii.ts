/**
 * TrustTrip Design System — Border Radii
 * Soft iOS-style curves: 22–28 px cards, pill buttons.
 */

export const radius = {
  none: 0,
  xs: 8,
  sm: 12,
  md: 16,
  lg: 18,
  xl: 22,
  xxl: 28,
  card: 22,
  button: 9999,
  input: 16,
  pill: 9999,
} as const;

export type RadiusType = typeof radius;
export default radius;
