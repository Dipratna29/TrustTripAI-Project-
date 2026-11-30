import React, { useEffect, useRef, useState } from "react";
import { Animated, StyleSheet, Text, TextInput, View } from "react-native";
import * as Haptics from "expo-haptics";
import { useAuth } from "../context/AuthContext";
import { useSignInTransition } from "../context/SignInTransitionContext";
import AppTextInput from "../components/common/AppTextInput";
import Button from "../components/common/Buttons";
import { AuthLayout, FormBanner, LinkButton } from "../components/auth/AuthUI";
import { colors } from "../theme";

export default function LoginScreen({ navigation, route }: any) {
  const { login, authError, clearAuthError } = useAuth();
  const journey = useSignInTransition();
  const shake = useRef(new Animated.Value(0)).current;
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<{ username?: string; password?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const passwordRef = useRef<TextInput>(null);
  const notice: string | undefined = route?.params?.notice;

  // Show why the user landed here (session expired, account suspended, ...)
  useEffect(() => {
    if (authError) setFormError(authError);
  }, [authError]);

  const submit = async () => {
    if (submitting) return;
    const next = {
      username: username.trim() ? undefined : "Enter your username or email.",
      password: password ? undefined : "Enter your password.",
    };
    setErrors(next);
    setFormError(null);
    clearAuthError();
    if (next.username || next.password) return;

    setSubmitting(true);
    // Journey animation plays for exactly as long as the real sign-in request
    journey.begin();
    const result = await login(username, password);
    if (result.success) {
      // AuthContext swaps in the signed-in screens underneath; the overlay shows the
      // welcome checkmark on top of them and then fades away
      journey.succeed();
      return;
    }
    await journey.fail();
    setFormError(result.message || "Could not sign in. Please try again.");
    setPassword("");
    setSubmitting(false);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
    shake.setValue(0);
    Animated.sequence(
      [10, -10, 7, -7, 3, 0].map((x) => Animated.timing(shake, { toValue: x, duration: 55, useNativeDriver: true }))
    ).start();
  };

  return (
    <AuthLayout
      showBrand
      title="Welcome back"
      subtitle="Sign in to your TrustTrip account"
      footer={
        <View style={styles.footerRow}>
          <Text style={styles.footerText}>New to TrustTrip? </Text>
          <LinkButton label="Create an account" onPress={() => navigation.navigate("Register")} disabled={submitting} />
        </View>
      }
    >
      <FormBanner type="success" message={notice && !formError ? notice : null} />
      <Animated.View style={{ transform: [{ translateX: shake }] }}>
        <FormBanner type="error" message={formError} />
      </Animated.View>

      <AppTextInput
        label="Username or email"
        leftIcon="person-outline"
        value={username}
        onChangeText={(v) => {
          setUsername(v);
          if (errors.username) setErrors((e) => ({ ...e, username: undefined }));
        }}
        error={errors.username}
        placeholder="e.g. asha_k"
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="username"
        textContentType="username"
        returnKeyType="next"
        onSubmitEditing={() => passwordRef.current?.focus()}
        editable={!submitting}
      />
      <AppTextInput
        ref={passwordRef as any}
        label="Password"
        leftIcon="lock-closed-outline"
        isPassword
        value={password}
        onChangeText={(v) => {
          setPassword(v);
          if (errors.password) setErrors((e) => ({ ...e, password: undefined }));
        }}
        error={errors.password}
        placeholder="Your password"
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="password"
        textContentType="password"
        returnKeyType="go"
        onSubmitEditing={submit}
        editable={!submitting}
      />

      <View style={styles.forgotRow}>
        <LinkButton label="Forgot password?" onPress={() => navigation.navigate("ForgotPassword")} disabled={submitting} />
      </View>

      <Button title="Sign In" size="lg" onPress={submit} loading={submitting} disabled={submitting} />
    </AuthLayout>
  );
}

const styles = StyleSheet.create({
  forgotRow: { alignItems: "flex-end", marginTop: -6, marginBottom: 18 },
  footerRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", justifyContent: "center" },
  footerText: { fontSize: 14, color: colors.textSecondary },
});
