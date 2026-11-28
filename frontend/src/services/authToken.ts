import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";

/**
 * Session token storage shared by the axios client and AuthContext.
 *
 * The token lives in expo-secure-store (Android Keystore-backed encrypted storage), never in
 * plain AsyncStorage. It is cached in memory so every request does not hit the keystore.
 * Tokens from app 1.1.0 (kept in AsyncStorage) are no longer valid on the server and are
 * deleted on first launch.
 */
const SECURE_TOKEN_KEY = "trusttrip_session_token";
const LEGACY_ASYNC_TOKEN_KEY = "auth_token";

let cachedToken: string | null | undefined;
let unauthorizedHandler: ((message?: string) => void) | null = null;

export async function getAuthToken(): Promise<string | null> {
  if (cachedToken !== undefined) return cachedToken;
  try {
    cachedToken = await SecureStore.getItemAsync(SECURE_TOKEN_KEY);
  } catch {
    cachedToken = null;
  }
  AsyncStorage.removeItem(LEGACY_ASYNC_TOKEN_KEY).catch(() => {});
  return cachedToken;
}

export async function setAuthToken(token: string | null): Promise<void> {
  cachedToken = token;
  try {
    if (token) await SecureStore.setItemAsync(SECURE_TOKEN_KEY, token);
    else await SecureStore.deleteItemAsync(SECURE_TOKEN_KEY);
  } catch (err) {
    // Keep the in-memory token for this run even if the keystore is unavailable
    console.log("[authToken] secure storage error:", err);
  }
}

/** AuthContext registers a callback so an expired/revoked token signs the user out. */
export function setUnauthorizedHandler(handler: ((message?: string) => void) | null) {
  unauthorizedHandler = handler;
}

export function notifyUnauthorized(message?: string) {
  unauthorizedHandler?.(message);
}
