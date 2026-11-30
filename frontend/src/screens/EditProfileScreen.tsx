import React, { useMemo, useState } from "react";
import { Alert, StyleSheet, Text, View } from "react-native";
import api from "../config/api";
import { useAuth } from "../context/AuthContext";
import AppTextInput from "../components/common/AppTextInput";
import Button from "../components/common/Buttons";
import { AuthLayout, FormBanner, PhoneField, countryForDial } from "../components/auth/AuthUI";
import { COUNTRIES, Country } from "../components/CountryPickerModal";
import { getFriendlyErrorMessage } from "../utils/apiError";
import {
  apiFieldErrors,
  FieldErrors,
  hasErrors,
  nationalDigits,
  splitE164,
  validateAddress,
  validateEmail,
  validateEmergencyContact,
  validateFullName,
  validateNationality,
  validatePhone,
} from "../utils/validation";
import { colors } from "../theme";

export default function EditProfileScreen({ navigation }: any) {
  const { user, setSessionUser } = useAuth();
  const initialPhone = useMemo(
    () => splitE164(user?.full_phone_number || user?.mob, COUNTRIES.map((c) => c.dial_code)),
    [user?.full_phone_number, user?.mob]
  );
  const initial = useMemo(
    () => ({
      name: user?.name || "",
      email: user?.email || "",
      phone: initialPhone.number,
      dial: initialPhone.code,
      nationality: user?.nationality || user?.country || "",
      address: user?.address || "",
      emergency_contact: user?.emergency_contact || "",
    }),
    [user, initialPhone]
  );

  const [name, setName] = useState(initial.name);
  const [email, setEmail] = useState(initial.email);
  const [country, setCountry] = useState<Country>(countryForDial(initial.dial));
  const [phone, setPhone] = useState(initial.phone);
  const [nationality, setNationality] = useState(initial.nationality);
  const [address, setAddress] = useState(initial.address);
  const [emergency, setEmergency] = useState(initial.emergency_contact);
  const [currentPassword, setCurrentPassword] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const emailChanged = email.trim().toLowerCase() !== initial.email.toLowerCase();
  const phoneChanged =
    country.dial_code !== initial.dial || nationalDigits(phone) !== nationalDigits(initial.phone);
  const needsPassword = emailChanged || phoneChanged;
  const dirty =
    name !== initial.name || emailChanged || phoneChanged || nationality !== initial.nationality ||
    address !== initial.address || emergency !== initial.emergency_contact;

  // Only changed fields are validated and sent (legacy accounts may hold values like "N/A")
  const validateAll = (): FieldErrors => ({
    name: name !== initial.name ? validateFullName(name) : undefined,
    email: emailChanged ? validateEmail(email, Boolean(initial.email)) : undefined,
    phone: phoneChanged ? validatePhone(country.dial_code, phone, true) : undefined,
    nationality: nationality !== initial.nationality ? validateNationality(nationality) : undefined,
    address: address !== initial.address ? validateAddress(address) : undefined,
    emergency_contact: emergency !== initial.emergency_contact ? validateEmergencyContact(emergency) : undefined,
    current_password: needsPassword && !currentPassword ? "Enter your current password to change your email or mobile number." : undefined,
  });

  const clear = (field: string) => {
    if (errors[field]) setErrors((e) => ({ ...e, [field]: undefined }));
    setFormError(null);
  };

  const cancel = () => {
    if (!dirty || saving) {
      navigation.goBack();
      return;
    }
    Alert.alert("Discard changes?", "Your unsaved changes will be lost.", [
      { text: "Keep editing", style: "cancel" },
      { text: "Discard", style: "destructive", onPress: () => navigation.goBack() },
    ]);
  };

  const save = async () => {
    if (saving) return;
    const next = validateAll();
    setErrors(next);
    if (hasErrors(next)) {
      setFormError("Please fix the highlighted fields.");
      return;
    }
    const body: Record<string, string> = {};
    if (name !== initial.name) body.name = name.trim();
    if (nationality !== initial.nationality) body.nationality = nationality.trim();
    if (address !== initial.address) body.address = address.trim();
    if (emergency !== initial.emergency_contact) body.emergency_contact = emergency.trim();
    if (emailChanged) body.email = email.trim().toLowerCase();
    if (phoneChanged) {
      body.country_code = country.dial_code;
      body.phone_number = phone.trim();
    }
    if (needsPassword) body.current_password = currentPassword;

    setSaving(true);
    setFormError(null);
    try {
      const res = await api.patch("/profile/me", body, { timeout: 30000 });
      await setSessionUser(res.data.user);
      navigation.navigate("Profile", {
        notice: phoneChanged ? "Profile updated. Verify your new mobile number to use SMS recovery." : "Profile updated.",
      });
    } catch (err: any) {
      const fields = apiFieldErrors(err);
      if (Object.keys(fields).length) setErrors((e) => ({ ...e, ...fields }));
      if (err?.response?.status === 401 && err?.response?.data?.error === "invalid_password") {
        setErrors((e) => ({ ...e, current_password: "Your current password is incorrect." }));
      }
      setFormError(getFriendlyErrorMessage(err, "Could not save your profile. Please check your connection and try again."));
      setCurrentPassword("");
    } finally {
      setSaving(false);
    }
  };

  if (!user) return null;

  return (
    <AuthLayout title="Edit profile" subtitle="Keep your details up to date." onBack={cancel}>
      <FormBanner type="error" message={formError} />

      <View style={styles.readonly}>
        <Text style={styles.readonlyLabel}>Username</Text>
        <Text style={styles.readonlyValue}>@{user.username}</Text>
        <Text style={styles.readonlyHint}>Usernames can't be changed.</Text>
      </View>

      <AppTextInput label="Full name" leftIcon="person-outline" value={name} maxLength={80}
        onChangeText={(v) => { setName(v); clear("name"); }} error={errors.name} autoCapitalize="words" editable={!saving} />
      <AppTextInput label={initial.email ? "Email address" : "Email address (optional)"} leftIcon="mail-outline" value={email}
        onChangeText={(v) => { setEmail(v.trim()); clear("email"); }} error={errors.email} keyboardType="email-address"
        autoCapitalize="none" autoCorrect={false} editable={!saving} maxLength={254} />
      <PhoneField country={country} onCountryChange={(c) => { setCountry(c); clear("phone"); }} value={phone}
        onChangeText={(v) => { setPhone(v); clear("phone"); }} error={errors.phone}
        helper={phoneChanged ? "A new number must be verified again by SMS." : undefined} editable={!saving} />
      <AppTextInput label="Nationality (optional)" leftIcon="globe-outline" value={nationality} maxLength={60}
        onChangeText={(v) => { setNationality(v); clear("nationality"); }} error={errors.nationality} editable={!saving} />
      <AppTextInput label="Address (optional)" leftIcon="location-outline" value={address} maxLength={300}
        onChangeText={(v) => { setAddress(v); clear("address"); }} error={errors.address} editable={!saving} />
      <AppTextInput label="Emergency contact (optional)" leftIcon="call-outline" value={emergency} maxLength={25}
        onChangeText={(v) => { setEmergency(v); clear("emergency_contact"); }} error={errors.emergency_contact}
        keyboardType="phone-pad" placeholder="+91 98765 43210" editable={!saving} />

      {needsPassword ? (
        <>
          <FormBanner type="info" message="Changing your email or mobile number needs your current password." />
          <AppTextInput label="Current password" leftIcon="lock-closed-outline" isPassword value={currentPassword}
            onChangeText={(v) => { setCurrentPassword(v); clear("current_password"); }} error={errors.current_password}
            autoCapitalize="none" autoCorrect={false} autoComplete="password" editable={!saving} />
        </>
      ) : null}

      <Button title="Save Changes" size="lg" onPress={save} loading={saving} disabled={saving || !dirty} />
      <Button title="Cancel" variant="ghost" onPress={cancel} disabled={saving} style={{ marginTop: 8 }} />
    </AuthLayout>
  );
}

const styles = StyleSheet.create({
  readonly: { backgroundColor: "#F6F6FC", borderRadius: 12, borderWidth: 1, borderColor: colors.border, padding: 12, marginBottom: 16 },
  readonlyLabel: { fontSize: 12, color: colors.textMuted },
  readonlyValue: { fontSize: 15, fontWeight: "700", color: colors.textPrimary, marginTop: 2 },
  readonlyHint: { fontSize: 11, color: colors.textMuted, marginTop: 2 },
});
