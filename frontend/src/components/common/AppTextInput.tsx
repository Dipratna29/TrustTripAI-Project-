import React, { useState } from "react";
import {
  View,
  Text,
  TextInput,
  StyleSheet,
  TouchableOpacity,
  TextInputProps,
  StyleProp,
  ViewStyle,
  TextStyle,
} from "react-native";
import AppIcon from "./AppIcon";
import { colors, typography, radius } from "../../theme";

export interface AppTextInputProps extends TextInputProps {
  label?: string;
  error?: string;
  helper?: string;
  leftIcon?: string;
  isPassword?: boolean;
  containerStyle?: StyleProp<ViewStyle>;
  inputStyle?: StyleProp<TextStyle>;
}

const AppTextInput = React.forwardRef<TextInput, AppTextInputProps>(function AppTextInput({
  label,
  error,
  helper,
  leftIcon,
  isPassword = false,
  containerStyle,
  inputStyle,
  secureTextEntry,
  onFocus,
  onBlur,
  ...props
}, ref) {
  const [isFocused, setIsFocused] = useState(false);
  const [passwordVisible, setPasswordVisible] = useState(false);

  const showSecure = isPassword && !passwordVisible;

  return (
    <View style={[styles.wrapper, containerStyle]}>
      {label && <Text style={styles.label}>{label}</Text>}

      <View
        style={[
          styles.inputContainer,
          isFocused && styles.inputFocused,
          Boolean(error) && styles.inputError,
        ]}
      >
        {leftIcon && (
          <View style={styles.leftIconWrap}>
            <AppIcon
              name={leftIcon}
              size={18}
              color={error ? colors.danger : isFocused ? colors.primary : colors.textMuted}
            />
          </View>
        )}

        <TextInput
          ref={ref}
          placeholderTextColor={colors.textMuted}
          secureTextEntry={showSecure || (!isPassword && secureTextEntry)}
          onFocus={(e) => {
            setIsFocused(true);
            onFocus?.(e);
          }}
          onBlur={(e) => {
            setIsFocused(false);
            onBlur?.(e);
          }}
          style={[styles.input, inputStyle]}
          accessibilityLabel={props.accessibilityLabel ?? label}
          {...props}
        />

        {isPassword && (
          <TouchableOpacity
            onPress={() => setPasswordVisible((v) => !v)}
            style={styles.eyeBtn}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            accessibilityLabel={passwordVisible ? "Hide password" : "Show password"}
          >
            <AppIcon
              name={passwordVisible ? "eye-off" : "eye"}
              size={18}
              color={colors.textMuted}
            />
          </TouchableOpacity>
        )}
      </View>

      {error ? (
        <View style={styles.messageRow}>
          <AppIcon name="alert-circle" size={13} color={colors.danger} />
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : helper ? (
        <Text style={styles.helperText}>{helper}</Text>
      ) : null}
    </View>
  );
});

export default AppTextInput;

const styles = StyleSheet.create({
  wrapper: {
    marginBottom: 16,
  },
  label: {
    ...typography.label,
    fontSize: 13,
    fontWeight: "600",
    color: colors.textSecondary,
    marginBottom: 8,
    marginLeft: 4,
  },
  inputContainer: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(255, 255, 255, 0.82)",
    borderWidth: 1.2,
    borderColor: "#E4E1F7",
    borderRadius: radius.input,
    minHeight: 52,
    paddingHorizontal: 16,
  },
  // Border/background only: changing elevation while a field gains focus makes Android drop the keyboard
  inputFocused: {
    borderColor: colors.primary,
    borderWidth: 1.6,
    backgroundColor: "#FFFFFF",
  },
  inputError: {
    borderColor: colors.danger,
    backgroundColor: "rgba(255, 245, 246, 0.95)",
  },
  leftIconWrap: {
    marginRight: 10,
    justifyContent: "center",
    alignItems: "center",
  },
  input: {
    flex: 1,
    ...typography.body,
    fontSize: 15,
    color: colors.textPrimary,
    paddingVertical: 0,
  },
  eyeBtn: {
    padding: 6,
    marginLeft: 6,
  },
  messageRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginTop: 5,
  },
  errorText: {
    ...typography.caption,
    color: colors.danger,
    fontSize: 12,
  },
  helperText: {
    ...typography.caption,
    color: colors.textMuted,
    fontSize: 12,
    marginTop: 4,
  },
});
