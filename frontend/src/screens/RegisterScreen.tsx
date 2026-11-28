import React, { useRef, useState } from "react";
import { Alert, StyleSheet, Text, TextInput, View } from "react-native";
import { useAuth } from "../context/AuthContext";
import AppTextInput from "../components/common/AppTextInput";
import Button from "../components/common/Buttons";
import { AuthLayout, FormBanner, LinkButton, PasswordChecklist, PhoneField, countryForDial } from "../components/auth/AuthUI";
import { Country } from "../components/CountryPickerModal";
import {
  FieldErrors,
  hasErrors,
  validateConfirm,
  validateEmail,
  validateFullName,
  validatePassword,
  validatePhone,
  validateUsername,
} from "../utils/validation";
import { colors } from "../theme";

type Field = "name" | "username" | "email" | "phone" | "password" | "confirm_password";

export default function RegisterScreen({ navigation }: any) {
  const { register } = useAuth();
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [country, setCountry] = useState<Country>(countryForDial("+91"));
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [touched, setTouched] = useState<Partial<Record<Field, boolean>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const refs = {
    username: useRef<TextInput>(null),
    email: useRef<TextInput>(null),
    password: useRef<TextInput>(null),
    confirm: useRef<TextInput>(null),
  };

  const validateAll = (): FieldErrors => ({
    name: validateFullName(name),
    username: validateUsername(username),
    email: validateEmail(email),
    phone: validatePhone(country.dial_code, phone),
    password: validatePassword(password, username),
    confirm_password: validateConfirm(password, confirm),
  });

  const blur = (field: Field) => {
    setTouched((t) => ({ ...t, [field]: true }));
    setErrors((e) => ({ ...e, [field]: validateAll()[field] }));
  };

  const change = (field: Field, setter: (v: string) => void) => (value: string) => {
    setter(value);
    if (errors[field]) setErrors((e) => ({ ...e, [field]: undefined }));
    setFormError(null);
  };

  const submit = async () => {
    if (submitting) return;
    const next = validateAll();
    setErrors(next);
    setTouched({ name: true, username: true, email: true, phone: true, password: true, confirm_password: true });
    if (hasErrors(next)) {
      setFormError("Please fix the highlighted fields.");
      return;
    }
    setSubmitting(true);
    setFormError(null);
    const result = await register({
      name,
      username,
      email,
      country_code: country.dial_code,
      phone_number: phone,
      password,
      confirm_password: confirm,
    });
    if (result.success) {
      // AuthContext signs the user in; the navigator moves to Home
      Alert.alert(
        "Welcome to TrustTrip",
        "Your account has been created and you're signed in. Verify your mobile number from your profile so you can recover your password by SMS."
      );
      return;
    }
    setSubmitting(false);
    if (result.errors && Object.keys(result.errors).length) {
      setErrors((e) => ({ ...e, ...result.errors }));
    }
    setFormError(result.message || "Unable to create your account. Please try again.");
  };

  const show = (field: Field) => (touched[field] ? errors[field] : errors[field] && formError ? errors[field] : undefined);

  return (
    <AuthLayout
      title="Create your account"
      subtitle="Join TrustTrip and travel with confidence. All fields are required."
      onBack={() => navigation.goBack()}
      footer={
        <View style={styles.footerRow}>
          <Text style={styles.footerText}>Already have an account? </Text>
          <LinkButton label="Sign in" onPress={() => navigation.navigate("Login")} disabled={submitting} />
        </View>
      }
    >
      <FormBanner type="error" message={formError} />

      <AppTextInput
        label="Full name"
        leftIcon="person-outline"
        value={name}
        onChangeText={change("name", setName)}
        onBlur={() => blur("name")}
        error={show("name")}
        placeholder="e.g. Asha Kulkarni"
        autoCapitalize="words"
        autoComplete="name"
        textContentType="name"
        returnKeyType="next"
        onSubmitEditing={() => refs.username.current?.focus()}
        editable={!submitting}
        maxLength={80}
      />
      <AppTextInput
        ref={refs.username as any}
        label="Username"
        leftIcon="person-circle-outline"
        value={username}
        onChangeText={change("username", (v) => setUsername(v.replace(/\s/g, "")))}
        onBlur={() => blur("username")}
        error={show("username")}
        helper="3-30 characters: letters, numbers, _ or . (can't be changed later)"
        placeholder="e.g. asha_k"
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="username-new"
        returnKeyType="next"
        onSubmitEditing={() => refs.email.current?.focus()}
        editable={!submitting}
        maxLength={30}
      />
      <AppTextInput
        ref={refs.email as any}
        label="Email address"
        leftIcon="mail-outline"
        value={email}
        onChangeText={change("email", (v) => setEmail(v.trim()))}
        onBlur={() => blur("email")}
        error={show("email")}
        placeholder="name@example.com"
        keyboardType="email-address"
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="email"
        textContentType="emailAddress"
        returnKeyType="next"
        editable={!submitting}
        maxLength={254}
      />
      <PhoneField
        country={country}
        onCountryChange={(c) => {
          setCountry(c);
          if (errors.phone) setErrors((e) => ({ ...e, phone: undefined }));
        }}
        value={phone}
        onChangeText={change("phone", setPhone)}
        onBlur={() => blur("phone")}
        error={show("phone")}
        helper="Used for SMS password recovery"
        editable={!submitting}
      />
      <AppTextInput
        ref={refs.password as any}
        label="Password"
        leftIcon="lock-closed-outline"
        isPassword
        value={password}
        onChangeText={change("password", setPassword)}
        onBlur={() => blur("password")}
        error={show("password")}
        placeholder="Create a strong password"
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="password-new"
        textContentType="newPassword"
        returnKeyType="next"
        onSubmitEditing={() => refs.confirm.current?.focus()}
        editable={!submitting}
        maxLength={128}
      />
      <PasswordChecklist password={password} />
      <AppTextInput
        ref={refs.confirm as any}
        label="Confirm password"
        leftIcon="lock-closed-outline"
        isPassword
        value={confirm}
        onChangeText={change("confirm_password", setConfirm)}
        onBlur={() => blur("confirm_password")}
        error={show("confirm_password")}
        placeholder="Type the password again"
        autoCapitalize="none"
        autoCorrect={false}
        textContentType="newPassword"
        returnKeyType="done"
        onSubmitEditing={submit}
        editable={!submitting}
        maxLength={128}
      />

      <Button title="Create Account" size="lg" onPress={submit} loading={submitting} disabled={submitting} />
    </AuthLayout>
  );
}

const styles = StyleSheet.create({
  footerRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", justifyContent: "center" },
  footerText: { fontSize: 14, color: colors.textSecondary },
});
