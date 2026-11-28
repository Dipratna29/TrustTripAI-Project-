import React, { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import api from "../config/api";
import AppTextInput from "../components/common/AppTextInput";
import Button from "../components/common/Buttons";
import AppIcon from "../components/common/AppIcon";
import { AuthLayout, FormBanner, LinkButton, OtpInput, PasswordChecklist, PhoneField, countryForDial } from "../components/auth/AuthUI";
import { Country } from "../components/CountryPickerModal";
import { getFriendlyErrorMessage } from "../utils/apiError";
import { apiFieldErrors, toE164, validateConfirm, validatePassword, validatePhone } from "../utils/validation";
import { colors } from "../theme";

type Step = "phone" | "code" | "password" | "done";

const STEP_TEXT: Record<Step, { title: string; subtitle: string }> = {
  phone: {
    title: "Reset your password",
    subtitle: "Enter the mobile number on your account. We'll text you a 6-digit code.",
  },
  code: { title: "Enter the code", subtitle: "" },
  password: { title: "Choose a new password", subtitle: "You'll be signed out on every device after the change." },
  done: { title: "Password changed", subtitle: "Your password has been updated. Sign in with your new password." },
};

export default function ForgotPasswordScreen({ navigation }: any) {
  const [step, setStep] = useState<Step>("phone");
  const [country, setCountry] = useState<Country>(countryForDial("+91"));
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [resetToken, setResetToken] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [fieldError, setFieldError] = useState<Record<string, string | undefined>>({});
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (cooldown <= 0 && !expiresAt) return;
    const t = setInterval(() => {
      setCooldown((c) => Math.max(0, c - 1));
      setNow(Date.now());
    }, 1000);
    return () => clearInterval(t);
  }, [cooldown > 0, expiresAt]);

  const e164 = toE164(country.dial_code, phone);
  const secondsLeft = expiresAt ? Math.max(0, Math.round((expiresAt - now) / 1000)) : 0;

  const requestCode = async () => {
    const problem = validatePhone(country.dial_code, phone);
    setFieldError({ phone: problem });
    if (problem || loading || cooldown > 0) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.post("/auth/password-reset/request", { phone: e164 }, { timeout: 45000 });
      setInfo(res.data?.message || "If an account uses this number, a code has been sent.");
      setCooldown(res.data?.resend_after || 60);
      setExpiresAt(Date.now() + (res.data?.expires_in || 300) * 1000);
      setCode("");
      setStep("code");
    } catch (err: any) {
      const retry = err?.response?.data?.retry_after;
      if (retry) setCooldown(retry);
      setError(getFriendlyErrorMessage(err, "Could not send the code. Please try again."));
    } finally {
      setLoading(false);
    }
  };

  const verifyCode = async () => {
    if (!/^\d{6}$/.test(code)) {
      setFieldError({ code: "Enter all 6 digits." });
      return;
    }
    if (loading) return;
    setLoading(true);
    setError(null);
    setFieldError({});
    try {
      const res = await api.post("/auth/password-reset/verify", { phone: e164, code }, { timeout: 30000 });
      setResetToken(res.data.reset_token);
      setInfo(null);
      setStep("password");
    } catch (err: any) {
      setFieldError({ code: getFriendlyErrorMessage(err, "The code could not be verified.") });
      setCode("");
    } finally {
      setLoading(false);
    }
  };

  const savePassword = async () => {
    const next = { new_password: validatePassword(password), confirm_password: validateConfirm(password, confirm) };
    setFieldError(next);
    if (next.new_password || next.confirm_password || loading) return;
    setLoading(true);
    setError(null);
    try {
      await api.post(
        "/auth/password-reset/complete",
        { reset_token: resetToken, new_password: password, confirm_password: confirm },
        { timeout: 30000 }
      );
      setPassword("");
      setConfirm("");
      setResetToken("");
      setStep("done");
    } catch (err: any) {
      const fields = apiFieldErrors(err);
      if (Object.keys(fields).length) setFieldError(fields);
      const codeName = err?.response?.data?.error;
      setError(getFriendlyErrorMessage(err, "Could not change the password. Please try again."));
      if (codeName === "reset_expired" || codeName === "reset_used" || codeName === "reset_invalid") {
        setStep("phone");
      }
    } finally {
      setLoading(false);
    }
  };

  const text = STEP_TEXT[step];
  const subtitle =
    step === "code"
      ? `We sent a code to ${country.dial_code} ${phone.trim()} if it belongs to an account.`
      : text.subtitle;

  return (
    <AuthLayout title={text.title} subtitle={subtitle} onBack={() => (step === "code" ? setStep("phone") : navigation.goBack())}>
      <StepDots step={step} />
      <FormBanner type="error" message={error} />
      <FormBanner type="info" message={step === "code" ? info : null} />

      {step === "phone" && (
        <>
          <PhoneField
            label="Registered mobile number"
            country={country}
            onCountryChange={setCountry}
            value={phone}
            onChangeText={(v) => {
              setPhone(v);
              setFieldError({});
              setError(null);
            }}
            error={fieldError.phone}
            editable={!loading}
          />
          <Button
            title={cooldown > 0 ? `Send code again in ${cooldown}s` : "Send Code"}
            size="lg"
            onPress={requestCode}
            loading={loading}
            disabled={loading || cooldown > 0}
          />
        </>
      )}

      {step === "code" && (
        <>
          <OtpInput
            value={code}
            onChange={(v) => {
              setCode(v);
              setFieldError({});
            }}
            error={fieldError.code}
            editable={!loading}
          />
          <Text style={styles.meta}>
            {secondsLeft > 0
              ? `Code expires in ${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, "0")}`
              : "The code has expired. Request a new one."}
          </Text>
          <Button title="Verify Code" size="lg" onPress={verifyCode} loading={loading} disabled={loading || code.length !== 6} />
          <View style={styles.resendRow}>
            <Text style={styles.metaInline}>Didn't get it? </Text>
            <LinkButton
              label={cooldown > 0 ? `Resend in ${cooldown}s` : "Resend code"}
              onPress={requestCode}
              disabled={loading || cooldown > 0}
            />
          </View>
        </>
      )}

      {step === "password" && (
        <>
          <AppTextInput
            label="New password"
            leftIcon="lock-closed-outline"
            isPassword
            value={password}
            onChangeText={(v) => {
              setPassword(v);
              setFieldError((f) => ({ ...f, new_password: undefined }));
            }}
            error={fieldError.new_password}
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="password-new"
            textContentType="newPassword"
            editable={!loading}
            maxLength={128}
          />
          <PasswordChecklist password={password} />
          <AppTextInput
            label="Confirm new password"
            leftIcon="lock-closed-outline"
            isPassword
            value={confirm}
            onChangeText={(v) => {
              setConfirm(v);
              setFieldError((f) => ({ ...f, confirm_password: undefined }));
            }}
            error={fieldError.confirm_password}
            autoCapitalize="none"
            autoCorrect={false}
            textContentType="newPassword"
            returnKeyType="done"
            onSubmitEditing={savePassword}
            editable={!loading}
            maxLength={128}
          />
          <Button title="Save New Password" size="lg" onPress={savePassword} loading={loading} disabled={loading} />
        </>
      )}

      {step === "done" && (
        <>
          <View style={styles.doneIcon}>
            <AppIcon name="checkmark-circle" size={56} color={colors.success} />
          </View>
          <Button
            title="Back to Sign In"
            size="lg"
            onPress={() => navigation.navigate("Login", { notice: "Password changed. Sign in with your new password." })}
          />
        </>
      )}
    </AuthLayout>
  );
}

function StepDots({ step }: { step: Step }) {
  const order: Step[] = ["phone", "code", "password", "done"];
  const index = order.indexOf(step);
  return (
    <View style={styles.dots} accessibilityLabel={`Step ${Math.min(index + 1, 3)} of 3`}>
      {order.slice(0, 3).map((s, i) => (
        <View key={s} style={[styles.dot, i <= index && styles.dotActive]} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  meta: { fontSize: 13, color: colors.textSecondary, textAlign: "center", marginTop: -4, marginBottom: 16 },
  metaInline: { fontSize: 14, color: colors.textSecondary },
  resendRow: { flexDirection: "row", justifyContent: "center", alignItems: "center", marginTop: 16 },
  doneIcon: { alignItems: "center", marginVertical: 12 },
  dots: { flexDirection: "row", gap: 6, marginBottom: 16 },
  dot: { flex: 1, height: 4, borderRadius: 2, backgroundColor: colors.border },
  dotActive: { backgroundColor: colors.primary },
});
