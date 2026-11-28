import React, { useState } from "react";
import api from "../config/api";
import { useAuth } from "../context/AuthContext";
import AppTextInput from "../components/common/AppTextInput";
import Button from "../components/common/Buttons";
import { AuthLayout, FormBanner, PasswordChecklist } from "../components/auth/AuthUI";
import { getFriendlyErrorMessage } from "../utils/apiError";
import { apiFieldErrors, FieldErrors, hasErrors, validateConfirm, validatePassword } from "../utils/validation";

export default function ChangePasswordScreen({ navigation }: any) {
  const { user, refreshProfile } = useAuth();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const clear = (field: string) => {
    if (errors[field]) setErrors((e) => ({ ...e, [field]: undefined }));
    setFormError(null);
  };

  const save = async () => {
    if (saving) return;
    const found: FieldErrors = {
      current_password: current ? undefined : "Enter your current password.",
      new_password: validatePassword(next, user?.username || "") ||
        (next && next === current ? "Choose a password different from your current one." : undefined),
      confirm_password: validateConfirm(next, confirm),
    };
    setErrors(found);
    if (hasErrors(found)) return;
    setSaving(true);
    try {
      await api.post("/auth/password/change", { current_password: current, new_password: next, confirm_password: confirm }, { timeout: 30000 });
      refreshProfile().catch(() => {});
      navigation.navigate("Profile", { notice: "Password changed. Your other devices have been signed out." });
    } catch (err: any) {
      const fields = apiFieldErrors(err);
      if (Object.keys(fields).length) setErrors((e) => ({ ...e, ...fields }));
      setFormError(getFriendlyErrorMessage(err, "Could not change your password. Please try again."));
      setCurrent("");
    } finally {
      setSaving(false);
    }
  };

  return (
    <AuthLayout
      title="Change password"
      subtitle="After the change you stay signed in here and every other device is signed out."
      onBack={() => navigation.goBack()}
    >
      <FormBanner type="error" message={formError} />
      <AppTextInput label="Current password" leftIcon="lock-closed-outline" isPassword value={current}
        onChangeText={(v) => { setCurrent(v); clear("current_password"); }} error={errors.current_password}
        autoCapitalize="none" autoCorrect={false} autoComplete="password" editable={!saving} />
      <AppTextInput label="New password" leftIcon="lock-closed-outline" isPassword value={next}
        onChangeText={(v) => { setNext(v); clear("new_password"); }} error={errors.new_password}
        autoCapitalize="none" autoCorrect={false} autoComplete="password-new" textContentType="newPassword"
        editable={!saving} maxLength={128} />
      <PasswordChecklist password={next} />
      <AppTextInput label="Confirm new password" leftIcon="lock-closed-outline" isPassword value={confirm}
        onChangeText={(v) => { setConfirm(v); clear("confirm_password"); }} error={errors.confirm_password}
        autoCapitalize="none" autoCorrect={false} textContentType="newPassword" returnKeyType="done"
        onSubmitEditing={save} editable={!saving} maxLength={128} />
      <Button title="Change Password" size="lg" onPress={save} loading={saving} disabled={saving} />
      <Button title="Cancel" variant="ghost" onPress={() => navigation.goBack()} disabled={saving} style={{ marginTop: 8 }} />
    </AuthLayout>
  );
}
