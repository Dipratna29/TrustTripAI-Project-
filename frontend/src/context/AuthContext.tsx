import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
  ReactNode,
} from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import api from "../config/api";
import {
  initializePushNotifications,
  clearStoredPushToken,
} from "../services/pushNotificationService";
import { getFriendlyErrorMessage } from "../utils/apiError";
import { apiFieldErrors, FieldErrors } from "../utils/validation";
import { getAuthToken, setAuthToken, setUnauthorizedHandler } from "../services/authToken";

export interface UserProfile {
  id: number | string;
  user_id?: number;
  username: string;
  name?: string;
  email?: string | null;
  mob?: string;
  country_code?: string;
  phone_number?: string;
  full_phone_number?: string;
  phone_verified?: boolean;
  phone_verified_at?: string | null;
  country?: string;
  nationality?: string;
  status?: string;
  address?: string;
  emergency_contact?: string;
  profile_photo_url?: string | null;
  created_at?: string;
  updated_at?: string;
  last_login_at?: string;
  password_changed_at?: string;
  [key: string]: any;
}

export interface RegistrationPayload {
  username: string;
  name: string;
  email: string;
  country_code: string;
  phone_number: string;
  password: string;
  confirm_password: string;
  nationality?: string;
}

export interface AuthResult {
  success: boolean;
  message?: string;
  errors?: FieldErrors;
  code?: string;
}

export interface AuthContextType {
  user: UserProfile | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  authError: string | null;
  login: (username: string, password: string) => Promise<AuthResult>;
  register: (payload: RegistrationPayload) => Promise<AuthResult>;
  logout: () => Promise<void>;
  logoutAllDevices: () => Promise<AuthResult>;
  refreshProfile: () => Promise<UserProfile | null>;
  updateUser: (patch: Partial<UserProfile>) => Promise<void>;
  setSessionUser: (user: UserProfile) => Promise<void>;
  clearAuthError: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

// Non-secret profile cache read by other screens (the session token is in SecureStore)
const STORAGE_USER_KEY = "user";
const BLOCKED = ["SUSPENDED", "INACTIVE", "DEACTIVATED", "DELETED"];

const normalizeUser = (raw: any): UserProfile => ({
  ...raw,
  id: raw?.id ?? raw?.user_id,
});

export const AuthProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const userRef = useRef<UserProfile | null>(null);
  userRef.current = user;

  const persistUser = async (u: UserProfile | null) => {
    if (u) await AsyncStorage.setItem(STORAGE_USER_KEY, JSON.stringify(u));
    else await AsyncStorage.removeItem(STORAGE_USER_KEY);
  };

  const clearLocalSession = useCallback(async (message?: string | null) => {
    await Promise.all([
      setAuthToken(null),
      persistUser(null),
      clearStoredPushToken().catch(() => {}),
    ]).catch(() => {});
    setUser(null);
    setAuthError(message ?? null);
  }, []);

  const startSession = useCallback(async (token: string, rawUser: any) => {
    const sessionUser = normalizeUser(rawUser);
    await setAuthToken(token);
    await persistUser(sessionUser);
    setUser(sessionUser);
    setAuthError(null);
    initializePushNotifications().catch((err: any) => console.log("[AuthContext] Push register notice:", err));
  }, []);

  /** Restore the session on launch: validate the stored token with the server. */
  const restoreSession = useCallback(async () => {
    try {
      const token = await getAuthToken();
      if (!token) {
        const legacy = await AsyncStorage.getItem(STORAGE_USER_KEY);
        if (legacy) {
          await persistUser(null);
          setAuthError("For your security, please sign in again.");
        }
        return;
      }
      const cached = await AsyncStorage.getItem(STORAGE_USER_KEY);
      if (cached) {
        try {
          setUser(normalizeUser(JSON.parse(cached)));
        } catch {
          /* ignore corrupt cache */
        }
      }
      try {
        const res = await api.get("/auth/session", { timeout: 15000 });
        const live = normalizeUser(res.data.user);
        await persistUser(live);
        setUser(live);
      } catch (err: any) {
        const status = err?.response?.status;
        if (status === 401) {
          await clearLocalSession("Your session has expired. Please sign in again.");
        } else if (status === 403) {
          await clearLocalSession(err?.response?.data?.message || "Your account is not active. Please contact support.");
        } else if (!cached) {
          // Offline and nothing cached to show: ask the user to sign in when back online
          await clearLocalSession(null);
        }
        // Otherwise offline/server waking up: keep the cached session; the API re-checks every request
      }
    } finally {
      setIsLoading(false);
    }
  }, [clearLocalSession]);

  useEffect(() => {
    restoreSession();
  }, [restoreSession]);

  // A revoked/expired token returned 401 from any API call: end the session
  useEffect(() => {
    setUnauthorizedHandler((message?: string) => {
      if (!userRef.current) return;
      clearLocalSession(message || "Your session has expired. Please sign in again.");
    });
    return () => setUnauthorizedHandler(null);
  }, [clearLocalSession]);

  const login = useCallback(async (username: string, password: string): Promise<AuthResult> => {
    setAuthError(null);
    try {
      const res = await api.post("/login", { username: username.trim(), password }, { timeout: 45000 });
      const data = res.data;
      if (!data?.token || !data?.user) {
        return { success: false, message: "The server did not start a session. Please try again." };
      }
      if (BLOCKED.includes(String(data.user.status || "ACTIVE").toUpperCase())) {
        return { success: false, message: "Your account is not active. Please contact support." };
      }
      await startSession(data.token, data.user);
      return { success: true };
    } catch (err: any) {
      return {
        success: false,
        code: err?.response?.data?.error,
        message: getFriendlyErrorMessage(err, "Could not sign in. Please try again."),
      };
    }
  }, [startSession]);

  const register = useCallback(async (payload: RegistrationPayload): Promise<AuthResult> => {
    setAuthError(null);
    try {
      const res = await api.post("/register", {
        username: payload.username.trim(),
        name: payload.name.trim().replace(/\s+/g, " "),
        email: payload.email.trim().toLowerCase(),
        country_code: payload.country_code,
        phone_number: payload.phone_number.trim(),
        password: payload.password,
        confirm_password: payload.confirm_password,
        nationality: (payload.nationality || "").trim() || undefined,
      }, { timeout: 45000 });
      const data = res.data;
      if (data?.token && data?.user) {
        await startSession(data.token, data.user);
        return { success: true, message: data.message };
      }
      return { success: false, message: data?.message || "Registration failed. Please try again." };
    } catch (err: any) {
      return {
        success: false,
        errors: apiFieldErrors(err),
        code: err?.response?.data?.error,
        message: getFriendlyErrorMessage(err, "Unable to create your account. Please try again."),
      };
    }
  }, [startSession]);

  const logout = useCallback(async () => {
    // Unregister this phone's push token while the session is still valid
    await clearStoredPushToken().catch(() => {});
    try {
      // Revoke the session on the server so the token is useless even if copied
      await api.post("/auth/logout", {}, { timeout: 8000 });
    } catch {
      // Offline or already expired: the local session is still cleared below
    }
    await clearLocalSession(null);
  }, [clearLocalSession]);

  const logoutAllDevices = useCallback(async (): Promise<AuthResult> => {
    await clearStoredPushToken().catch(() => {});
    try {
      await api.post("/auth/logout-all", {}, { timeout: 15000 });
    } catch (err: any) {
      if (err?.response?.status !== 401) {
        return { success: false, message: getFriendlyErrorMessage(err, "Could not sign out other devices. Please try again.") };
      }
    }
    await clearLocalSession(null);
    return { success: true };
  }, [clearLocalSession]);

  const refreshProfile = useCallback(async (): Promise<UserProfile | null> => {
    try {
      const res = await api.get("/profile/me");
      const live = normalizeUser(res.data.user ?? res.data);
      await persistUser(live);
      setUser(live);
      return live;
    } catch (err) {
      console.log("[AuthContext] Refresh profile error:", err);
      throw err;
    }
  }, []);

  const updateUser = useCallback(async (patch: Partial<UserProfile>) => {
    const prev = userRef.current;
    if (!prev) return;
    const merged = { ...prev, ...patch };
    await persistUser(merged);
    setUser(merged);
  }, []);

  const setSessionUser = useCallback(async (u: UserProfile) => {
    const live = normalizeUser(u);
    await persistUser(live);
    setUser(live);
  }, []);

  const clearAuthError = useCallback(() => setAuthError(null), []);

  const value = useMemo<AuthContextType>(
    () => ({
      user,
      isAuthenticated: !!user,
      isLoading,
      authError,
      login,
      register,
      logout,
      logoutAllDevices,
      refreshProfile,
      updateUser,
      setSessionUser,
      clearAuthError,
    }),
    [user, isLoading, authError, login, register, logout, logoutAllDevices, refreshProfile, updateUser, setSessionUser, clearAuthError]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
};

export default AuthContext;
