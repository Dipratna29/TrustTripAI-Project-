/**
 * Shared building blocks for the account screens (Login, Register, Forgot Password,
 * Edit Profile, Change Password, Verify Phone): consistent layout, banners, phone input,
 * password checklist and one-time-code input in the TrustTrip light design language.
 */
import React, { ReactNode, useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import CosmicBackground from "../common/CosmicBackground";
import AppIcon from "../common/AppIcon";
import CountryPickerModal, { COUNTRIES, Country } from "../CountryPickerModal";
import { colors, radius } from "../../theme";
import { PASSWORD_RULES } from "../../utils/validation";

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

interface AuthLayoutProps {
  title: string;
  subtitle?: string;
  onBack?: () => void;
  showBrand?: boolean;
  children: ReactNode;
  footer?: ReactNode;
}

export function AuthLayout({ title, subtitle, onBack, showBrand = false, children, footer }: AuthLayoutProps) {
  return (
    <CosmicBackground variant="light">
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.inner}>
            {onBack ? (
              <TouchableOpacity
                style={styles.backButton}
                onPress={onBack}
                accessibilityRole="button"
                accessibilityLabel="Go back"
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <AppIcon name="arrow-back" size={20} color={colors.textPrimary} />
              </TouchableOpacity>
            ) : null}

            {showBrand ? (
              <View style={styles.brand}>
                <View style={styles.brandIcon}>
                  <AppIcon name="shield-checkmark" size={32} color={colors.primary} />
                </View>
                <Text style={styles.brandTitle} accessibilityRole="header">
                  Trust<Text style={{ color: colors.primary }}>Trip</Text>
                </Text>
                <Text style={styles.brandSubtitle}>Travel Safe, Travel Smart.</Text>
              </View>
            ) : null}

            <View style={styles.card}>
              <Text style={styles.title} accessibilityRole="header">{title}</Text>
              {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
              {children}
            </View>
            {footer ? <View style={styles.footer}>{footer}</View> : null}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </CosmicBackground>
  );
}

// ---------------------------------------------------------------------------
// Banner (inline success / error / info notification)
// ---------------------------------------------------------------------------

export function FormBanner({ type, message }: { type: "error" | "success" | "info"; message?: string | null }) {
  if (!message) return null;
  const palette = {
    error: { bg: "#FEF2F2", border: "#FECACA", fg: "#B91C1C", icon: "alert-circle" },
    success: { bg: "#EFEDFF", border: "#D9D4FF", fg: "#5145CD", icon: "checkmark-circle" },
    info: { bg: "#EFF6FF", border: "#BFDBFE", fg: "#1D4ED8", icon: "information-circle" },
  }[type];
  return (
    <View
      style={[styles.banner, { backgroundColor: palette.bg, borderColor: palette.border }]}
      accessibilityLiveRegion="polite"
      accessibilityRole={type === "error" ? "alert" : "text"}
    >
      <AppIcon name={palette.icon} size={18} color={palette.fg} />
      <Text style={[styles.bannerText, { color: palette.fg }]}>{message}</Text>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Phone number with country code
// ---------------------------------------------------------------------------

export function countryForDial(dial: string): Country {
  return COUNTRIES.find((c) => c.dial_code === dial) || COUNTRIES[0];
}

interface PhoneFieldProps {
  label?: string;
  country: Country;
  onCountryChange: (c: Country) => void;
  value: string;
  onChangeText: (v: string) => void;
  onBlur?: () => void;
  error?: string;
  helper?: string;
  editable?: boolean;
}

export function PhoneField({
  label = "Mobile Number",
  country,
  onCountryChange,
  value,
  onChangeText,
  onBlur,
  error,
  helper,
  editable = true,
}: PhoneFieldProps) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.fieldWrap}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.phoneRow}>
        <TouchableOpacity
          style={[styles.dialButton, Boolean(error) && styles.inputError]}
          onPress={() => editable && setPickerOpen(true)}
          disabled={!editable}
          accessibilityRole="button"
          accessibilityLabel={`Country code ${country.name} ${country.dial_code}. Tap to change`}
        >
          <Text style={styles.flag}>{country.flag}</Text>
          <Text style={styles.dialText}>{country.dial_code}</Text>
          <AppIcon name="chevron-down" size={14} color={colors.textMuted} />
        </TouchableOpacity>
        <View style={[styles.phoneInputWrap, focused && styles.inputFocused, Boolean(error) && styles.inputError]}>
          <TextInput
            style={styles.phoneInput}
            value={value}
            onChangeText={onChangeText}
            onFocus={() => setFocused(true)}
            onBlur={() => {
              setFocused(false);
              onBlur?.();
            }}
            placeholder="98765 43210"
            placeholderTextColor={colors.textMuted}
            keyboardType="phone-pad"
            textContentType="telephoneNumber"
            autoComplete="tel"
            maxLength={18}
            editable={editable}
            accessibilityLabel={label}
          />
        </View>
      </View>
      {error ? <FieldMessage text={error} /> : helper ? <Text style={styles.helper}>{helper}</Text> : null}
      <CountryPickerModal
        visible={pickerOpen}
        selectedCountry={country}
        onClose={() => setPickerOpen(false)}
        onSelect={(c) => {
          onCountryChange(c);
          setPickerOpen(false);
        }}
      />
    </View>
  );
}

export function FieldMessage({ text }: { text: string }) {
  return (
    <View style={styles.messageRow} accessibilityLiveRegion="polite">
      <AppIcon name="alert-circle" size={13} color={colors.danger} />
      <Text style={styles.errorText}>{text}</Text>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Password rules checklist
// ---------------------------------------------------------------------------

export function PasswordChecklist({ password }: { password: string }) {
  return (
    <View style={styles.checklist} accessibilityLabel="Password requirements">
      {PASSWORD_RULES.map((rule) => {
        const ok = rule.test(password);
        return (
          <View key={rule.key} style={styles.ruleRow}>
            <AppIcon name={ok ? "checkmark-circle" : "close-circle-outline"} size={14} color={ok ? colors.success : colors.textMuted} />
            <Text style={[styles.ruleText, ok && { color: colors.success }]}>{rule.label}</Text>
          </View>
        );
      })}
    </View>
  );
}

// ---------------------------------------------------------------------------
// One-time code input (6 boxes over a single hidden TextInput, works with SMS autofill)
// ---------------------------------------------------------------------------

export function OtpInput({ value, onChange, error, editable = true }: {
  value: string;
  onChange: (v: string) => void;
  error?: string;
  editable?: boolean;
}) {
  const ref = useRef<TextInput>(null);
  const digits = value.padEnd(6, " ").slice(0, 6).split("");
  return (
    <View style={styles.fieldWrap}>
      <Text style={styles.label}>6-digit code</Text>
      <Pressable onPress={() => ref.current?.focus()} style={styles.otpRow} accessibilityLabel="Enter the 6-digit code">
        {digits.map((d, i) => (
          <View
            key={i}
            style={[
              styles.otpBox,
              i === Math.min(value.length, 5) && styles.inputFocused,
              Boolean(error) && styles.inputError,
            ]}
          >
            <Text style={styles.otpDigit}>{d.trim()}</Text>
          </View>
        ))}
      </Pressable>
      <TextInput
        ref={ref}
        value={value}
        onChangeText={(t) => onChange(t.replace(/\D/g, "").slice(0, 6))}
        keyboardType="number-pad"
        textContentType="oneTimeCode"
        autoComplete="sms-otp"
        maxLength={6}
        autoFocus
        editable={editable}
        style={styles.hiddenInput}
        accessibilityLabel="6-digit code"
      />
      {error ? <FieldMessage text={error} /> : null}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Primary / secondary text buttons used on the account screens
// ---------------------------------------------------------------------------

export function LinkButton({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <TouchableOpacity onPress={onPress} disabled={disabled} accessibilityRole="button" hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
      <Text style={[styles.link, disabled && { color: colors.textMuted }]}>{label}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 1, paddingHorizontal: 20, paddingTop: 12, paddingBottom: 32 },
  inner: { width: "100%", maxWidth: 480, alignSelf: "center" },
  backButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "rgba(255, 255, 255, 0.96)",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: 12,
  },
  brand: { alignItems: "center", marginTop: 8, marginBottom: 20 },
  brandIcon: {
    width: 64,
    height: 64,
    borderRadius: 20,
    backgroundColor: "rgba(105, 87, 245, 0.12)",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 12,
  },
  brandTitle: { fontSize: 30, fontWeight: "800", color: colors.textPrimary, letterSpacing: -0.5 },
  brandSubtitle: { fontSize: 14, color: colors.textSecondary, marginTop: 4, fontWeight: "500" },
  card: {
    backgroundColor: colors.glassStrong,
    borderRadius: 28,
    padding: 22,
    borderWidth: 1,
    borderColor: colors.glassBorder,
    shadowColor: "#4B3FC9",
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.1,
    shadowRadius: 24,
    elevation: 4,
  },
  title: { fontSize: 24, fontWeight: "800", color: colors.textPrimary, letterSpacing: -0.3 },
  subtitle: { fontSize: 14, color: colors.textSecondary, marginTop: 6, marginBottom: 18, lineHeight: 20 },
  footer: { marginTop: 18, alignItems: "center" },
  banner: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 12,
    marginBottom: 16,
  },
  bannerText: { flex: 1, fontSize: 13, lineHeight: 18, fontWeight: "600" },
  fieldWrap: { marginBottom: 16 },
  label: { fontSize: 13, fontWeight: "600", color: colors.textSecondary, marginBottom: 6 },
  phoneRow: { flexDirection: "row", gap: 8 },
  dialButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    height: 50,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.input,
    backgroundColor: colors.surface,
  },
  flag: { fontSize: 18 },
  dialText: { fontSize: 15, fontWeight: "600", color: colors.textPrimary },
  phoneInputWrap: {
    flex: 1,
    height: 50,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.input,
    backgroundColor: colors.surface,
    justifyContent: "center",
    paddingHorizontal: 14,
  },
  phoneInput: { fontSize: 15, color: colors.textPrimary, paddingVertical: 0 },
  inputFocused: { borderColor: colors.primary },
  inputError: { borderColor: colors.borderDanger },
  helper: { fontSize: 12, color: colors.textMuted, marginTop: 4 },
  messageRow: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 5 },
  errorText: { fontSize: 12, color: colors.danger, flexShrink: 1 },
  checklist: { marginTop: -8, marginBottom: 16, gap: 4 },
  ruleRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  ruleText: { fontSize: 12, color: colors.textSecondary },
  otpRow: { flexDirection: "row", justifyContent: "space-between", gap: 8 },
  otpBox: {
    flex: 1,
    height: 54,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    alignItems: "center",
    justifyContent: "center",
  },
  otpDigit: { fontSize: 22, fontWeight: "700", color: colors.textPrimary },
  hiddenInput: { position: "absolute", opacity: 0, height: 1, width: 1 },
  link: { fontSize: 14, fontWeight: "700", color: colors.primary },
});
