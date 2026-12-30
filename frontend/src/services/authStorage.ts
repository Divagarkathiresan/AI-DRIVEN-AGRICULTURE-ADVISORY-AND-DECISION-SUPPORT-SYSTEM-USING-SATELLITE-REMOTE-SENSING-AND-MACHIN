import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

import type { AuthSession } from "@/types/domain";
import { parseAuthSession } from "@/utils/authSession";

const AUTH_KEY = "smart-agriculture-auth";
export const protectedStorage = Platform.OS === "web"
  ? { read: AsyncStorage.getItem, write: AsyncStorage.setItem, remove: AsyncStorage.removeItem }
  : { read: SecureStore.getItemAsync, write: SecureStore.setItemAsync, remove: SecureStore.deleteItemAsync };

let pendingWrite = Promise.resolve();

function writeAuth(operation: () => Promise<void>) {
  const write = pendingWrite.then(operation);
  pendingWrite = write.catch(() => undefined);
  return write;
}

export function saveAuthSession(auth: AuthSession) {
  return writeAuth(async () => {
    const value = JSON.stringify(auth);
    if (!parseAuthSession(value)) throw new Error("This session is invalid or has expired. Please log in again.");
    await protectedStorage.write(AUTH_KEY, value);
    if (Platform.OS !== "web") await AsyncStorage.removeItem(AUTH_KEY);
  });
}

export async function loadAuthSession(): Promise<{ session: AuthSession | null; needsLogin: boolean }> {
  const stored = await protectedStorage.read(AUTH_KEY);
  const legacy = Platform.OS !== "web" ? await AsyncStorage.getItem(AUTH_KEY) : null;
  const saved = stored ?? legacy;
  if (saved === null) return { session: null, needsLogin: false };

  const session = parseAuthSession(saved);
  if (session) {
    if (stored === null) await protectedStorage.write(AUTH_KEY, JSON.stringify(session));
    if (legacy !== null) await AsyncStorage.removeItem(AUTH_KEY);
  } else {
    await clearAuthSession();
  }
  return { session, needsLogin: !session };
}

export function clearAuthSession() {
  return writeAuth(async () => {
    if (Platform.OS !== "web") await AsyncStorage.removeItem(AUTH_KEY);
    await protectedStorage.remove(AUTH_KEY);
  });
}
