/**
 * Client-side validation for the account screens. Mirrors backend/services/validators.py and
 * backend/services/passwords.py so users see problems inline; the API remains the authority
 * (e.g. it checks phone numbers against libphonenumber and enforces uniqueness).
 */

export type FieldErrors = Record<string, string | undefined>;

const USERNAME_RE = /^[A-Za-z][A-Za-z0-9_.]{2,29}$/;
const EMAIL_RE = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,24}$/;
const RESERVED = new Set(["admin", "administrator", "root", "support", "trusttrip", "system", "null", "undefined", "me"]);

export function validateUsername(value: string): string | undefined {
  const v = value.trim();
  if (!v) return "Username is required.";
  if (!USERNAME_RE.test(v)) return "3-30 characters, start with a letter; letters, numbers, _ or . only.";
  if (v.includes("..") || v.endsWith(".")) return "Username cannot end with a dot or contain two dots in a row.";
  if (RESERVED.has(v.toLowerCase())) return "This username is reserved. Please choose another.";
  return undefined;
}

export function validateFullName(value: string): string | undefined {
  const v = value.trim().replace(/\s+/g, " ");
  if (!v) return "Full name is required.";
  if (v.length < 2 || v.length > 80) return "Full name must be 2-80 characters.";
  // \p{M}: combining marks, e.g. Devanagari vowel signs in "आशा"
  if (!/^[\p{L}\p{M} .'-]+$/u.test(v)) return "Use only letters, spaces, apostrophes, dots and hyphens.";
  if ((v.match(/\p{L}/gu) || []).length < 2) return "Please enter your real full name.";
  return undefined;
}

export function validateEmail(value: string, required = true): string | undefined {
  const v = value.trim().toLowerCase();
  if (!v) return required ? "Email address is required." : undefined;
  if (v.length > 254 || !EMAIL_RE.test(v) || v.includes("..")) return "Enter a valid email address, e.g. name@example.com.";
  return undefined;
}

/** National significant number lengths for common countries (others: 6-14 digits). */
const NATIONAL_LENGTH: Record<string, [number, number]> = {
  "+91": [10, 10], "+1": [10, 10], "+44": [10, 10], "+61": [9, 9], "+971": [9, 9], "+65": [8, 8],
  "+977": [10, 10], "+94": [9, 9], "+880": [10, 10], "+81": [10, 10], "+49": [10, 11], "+33": [9, 9],
};

export function nationalDigits(value: string): string {
  return value.replace(/[^\d]/g, "").replace(/^0+/, "");
}

export function validatePhone(countryCode: string, number: string, required = true): string | undefined {
  const raw = number.trim();
  if (!raw) return required ? "Mobile number is required." : undefined;
  if (!/^[\d\s\-().]+$/.test(raw)) return "Use digits only.";
  const digits = nationalDigits(raw);
  const [min, max] = NATIONAL_LENGTH[countryCode] || [6, 14];
  if (digits.length < min || digits.length > max) {
    return min === max ? `Enter a ${min}-digit mobile number.` : `Enter ${min}-${max} digits.`;
  }
  if (countryCode === "+91" && !/^[6-9]/.test(digits)) return "Indian mobile numbers start with 6, 7, 8 or 9.";
  return undefined;
}

export function toE164(countryCode: string, number: string): string {
  return `${countryCode}${nationalDigits(number)}`;
}

/** Split a stored E.164 number into a known dial code + national part (longest code first). */
export function splitE164(e164: string | null | undefined, knownCodes: string[]): { code: string; number: string } {
  const v = (e164 || "").trim();
  if (!v.startsWith("+")) return { code: "+91", number: v.replace(/[^\d]/g, "") };
  const code = [...knownCodes].sort((a, b) => b.length - a.length).find((c) => v.startsWith(c));
  return code ? { code, number: v.slice(code.length) } : { code: "+91", number: v.replace(/[^\d]/g, "") };
}

export interface PasswordRule {
  key: string;
  label: string;
  test: (pw: string) => boolean;
}

export const PASSWORD_RULES: PasswordRule[] = [
  { key: "length", label: "At least 8 characters", test: (pw) => pw.length >= 8 && pw.length <= 128 },
  { key: "lower", label: "A lowercase letter", test: (pw) => /[a-z]/.test(pw) },
  { key: "upper", label: "An uppercase letter", test: (pw) => /[A-Z]/.test(pw) },
  { key: "number", label: "A number", test: (pw) => /\d/.test(pw) },
  { key: "special", label: "A special character (! @ # $ …)", test: (pw) => /[^A-Za-z0-9]/.test(pw) },
];

export function validatePassword(pw: string, username = ""): string | undefined {
  if (!pw) return "Password is required.";
  if (pw.length > 128) return "Password must be at most 128 characters.";
  if (pw !== pw.trim()) return "Password must not start or end with a space.";
  const failed = PASSWORD_RULES.find((r) => !r.test(pw));
  if (failed) return `Password needs ${failed.label.toLowerCase()}.`;
  if (username.trim().length >= 3 && pw.toLowerCase().includes(username.trim().toLowerCase())) {
    return "Password must not contain your username.";
  }
  return undefined;
}

export function validateConfirm(pw: string, confirm: string): string | undefined {
  if (!confirm) return "Please confirm your password.";
  if (pw !== confirm) return "Passwords do not match.";
  return undefined;
}

export function validateEmergencyContact(value: string): string | undefined {
  const v = value.trim();
  if (!v) return undefined;
  if (!/^\+?[0-9][0-9 \-]{1,18}[0-9]$/.test(v)) return "Enter a phone number, e.g. +91 98765 43210 or 112.";
  return undefined;
}

export function validateNationality(value: string): string | undefined {
  const v = value.trim();
  if (!v) return undefined;
  if (v.length > 60 || !/^[\p{L} .'()-]+$/u.test(v)) return "Use letters and spaces only.";
  return undefined;
}

export function validateAddress(value: string): string | undefined {
  return value.trim().length > 300 ? "Address must be at most 300 characters." : undefined;
}

export function hasErrors(errors: FieldErrors): boolean {
  return Object.values(errors).some(Boolean);
}

/** Map an API error response ({message, errors}) onto form fields. */
export function apiFieldErrors(err: any): FieldErrors {
  const data = err?.response?.data;
  if (!data || typeof data !== "object" || !data.errors || typeof data.errors !== "object") return {};
  return { ...data.errors };
}
