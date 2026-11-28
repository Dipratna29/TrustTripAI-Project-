import React, { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import api from "../config/api";
import { useAuth } from "../context/AuthContext";
import Button from "../components/common/Buttons";
import { AuthLayout, FormBanner, LinkButton, OtpInput } from "../components/auth/AuthUI";
import { getFriendlyErrorMessage } from "../utils/apiError";
import { colors } from "../theme";

export default function VerifyPhoneScreen({ navigation }: any) {
  const { user, setSessionUser, refreshProfile } = useAuth();
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  const [info, setInfo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [codeError, setCodeError] = useState<string | undefined>();
  const [loading, setLoading] = useState(false);
  const [cooldown, setCooldown] = useState(0);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  const phone = user?.full_phone_number || user?.mob || "";

  const send = async () => {
    if (loading || cooldown > 0) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.post("/auth/phone/verify/request", {}, { timeout: 45000 });
      setInfo(res.data?.message || "Code sent.");
      setSent(true);
      setCode("");
      setCooldown(res.data?.resend_after || 60);
    } catch (err: any) {
      if (err?.response?.data?.retry_after) setCooldown(err.response.data.retry_after);
      if (err?.response?.data?.error === "already_verified") {
        await refreshProfile().catch(() => {});
        navigation.navigate("Profile", { notice: "Your mobile number is already verified." });
        return;
      }
      setError(getFriendlyErrorMessage(err, "Could not send the code. Please try again."));
    } finally {
      setLoading(false);
    }
  };

  const confirm = async () => {
    if (!/^\d{6}$/.test(code)) {
      setCodeError("Enter all 6 digits.");
      return;
    }
    if (loading) return;
    setLoading(true);
    setCodeError(undefined);
    try {
      const res = await api.post("/auth/phone/verify/confirm", { code }, { timeout: 30000 });
      if (user) await setSessionUser({ ...user, phone_verified: true, phone_verified_at: res.data?.phone_verified_at });
      navigation.navigate("Profile", { notice: "Your mobile number is verified." });
    } catch (err: any) {
      setCodeError(getFriendlyErrorMessage(err, "The code could not be verified."));
      setCode("");
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout
      title="Verify your mobile number"
      subtitle={`We'll text a 6-digit code to ${phone}. A verified number lets you recover your password by SMS.`}
      onBack={() => navigation.goBack()}
    >
      <FormBanner type="error" message={error} />
      <FormBanner type="info" message={sent ? info : null} />
      {!sent ? (
        <Button title="Send Code" size="lg" onPress={send} loading={loading} disabled={loading || !phone} />
      ) : (
        <>
          <OtpInput value={code} onChange={(v) => { setCode(v); setCodeError(undefined); }} error={codeError} editable={!loading} />
          <Button title="Verify" size="lg" onPress={confirm} loading={loading} disabled={loading || code.length !== 6} />
          <View style={styles.resendRow}>
            <Text style={styles.meta}>Didn't get it? </Text>
            <LinkButton label={cooldown > 0 ? `Resend in ${cooldown}s` : "Resend code"} onPress={send} disabled={loading || cooldown > 0} />
          </View>
        </>
      )}
    </AuthLayout>
  );
}

const styles = StyleSheet.create({
  resendRow: { flexDirection: "row", justifyContent: "center", alignItems: "center", marginTop: 16 },
  meta: { fontSize: 14, color: colors.textSecondary },
});
