import {
  apiFieldErrors,
  splitE164,
  toE164,
  validateConfirm,
  validateEmail,
  validateEmergencyContact,
  validateFullName,
  validatePassword,
  validatePhone,
  validateUsername,
} from "../validation";

describe("account validation (mirrors the API rules)", () => {
  it("usernames", () => {
    expect(validateUsername("asha_k")).toBeUndefined();
    expect(validateUsername("Ravi.Kumar9")).toBeUndefined();
    for (const bad of ["", "ab", "1asha", "asha k", "asha..k", "asha.", "admin", "a".repeat(31)]) {
      expect(validateUsername(bad)).toBeDefined();
    }
  });

  it("full names allow unicode letters", () => {
    expect(validateFullName("Asha Kulkarni-Rao")).toBeUndefined();
    expect(validateFullName("आशा कुलकर्णी")).toBeUndefined();
    expect(validateFullName("O'Brien")).toBeUndefined();
    for (const bad of ["", "A", "Asha123", "<script>"]) expect(validateFullName(bad)).toBeDefined();
  });

  it("emails", () => {
    expect(validateEmail("Asha@Example.com")).toBeUndefined();
    expect(validateEmail("", false)).toBeUndefined();
    for (const bad of ["", "asha", "asha@", "asha@example", "a b@example.com", "a..b@example.com"]) {
      expect(validateEmail(bad)).toBeDefined();
    }
  });

  it("phones with country codes", () => {
    expect(validatePhone("+91", "98765 43210")).toBeUndefined();
    expect(validatePhone("+1", "(415) 555-2671")).toBeUndefined();
    expect(validatePhone("+91", "12345")).toBeDefined();
    expect(validatePhone("+91", "5876543210")).toBeDefined();
    expect(validatePhone("+91", "98765abc10")).toBeDefined();
    expect(validatePhone("+91", "")).toBe("Mobile number is required.");
    expect(toE164("+91", "098765 43210")).toBe("+919876543210");
    expect(splitE164("+14155552671", ["+1", "+91", "+971"])).toEqual({ code: "+1", number: "4155552671" });
    expect(splitE164("+971501234567", ["+1", "+91", "+971"])).toEqual({ code: "+971", number: "501234567" });
  });

  it("strong passwords", () => {
    expect(validatePassword("Travel#2026")).toBeUndefined();
    for (const bad of ["", "Short#1", "alllowercase#1", "ALLUPPER#123", "NoNumber#here", "NoSpecial123", " Lead#Space1"]) {
      expect(validatePassword(bad)).toBeDefined();
    }
    expect(validatePassword("Asha_k#2026x", "asha_k")).toBe("Password must not contain your username.");
    expect(validateConfirm("Travel#2026", "Travel#2027")).toBe("Passwords do not match.");
    expect(validateConfirm("Travel#2026", "Travel#2026")).toBeUndefined();
  });

  it("emergency contact", () => {
    expect(validateEmergencyContact("112")).toBeUndefined();
    expect(validateEmergencyContact("+91 98765-43210")).toBeUndefined();
    expect(validateEmergencyContact("call me")).toBeDefined();
  });

  it("maps API field errors", () => {
    expect(apiFieldErrors({ response: { data: { errors: { email: "taken" } } } })).toEqual({ email: "taken" });
    expect(apiFieldErrors(new Error("x"))).toEqual({});
  });
});
