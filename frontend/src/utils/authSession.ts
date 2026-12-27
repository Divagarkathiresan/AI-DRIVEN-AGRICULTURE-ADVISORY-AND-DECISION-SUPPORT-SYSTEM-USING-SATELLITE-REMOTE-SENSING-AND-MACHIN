import type { AuthSession } from "../types/domain";

export function tokenExpiry(token: string): number | null {
  const parts = token.split(".");
  const encoded = parts[1];
  if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part)) || encoded.length % 4 === 1) return null;

  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let bytes = "";
  let buffer = 0;
  let bits = 0;
  for (const character of encoded) {
    buffer = (buffer << 6) | alphabet.indexOf(character);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes += String.fromCharCode((buffer >> bits) & 255);
    }
  }
  try {
    const { exp } = JSON.parse(bytes);
    return typeof exp === "number" && Number.isFinite(exp * 1000) && exp > 0 ? exp * 1000 : null;
  } catch {
    return null;
  }
}

export function parseAuthSession(value: string, now = Date.now()): AuthSession | null {
  try {
    const session = JSON.parse(value) as Partial<AuthSession> | null;
    if (session?.isAuthenticated !== true
      || (session.role !== "farmer" && session.role !== "buyer")
      || typeof session.phone !== "string" || !session.phone.trim()
      || typeof session.userId !== "string" || !session.userId.trim()
      || (session.name !== undefined && typeof session.name !== "string")
      || typeof session.accessToken !== "string"
      || (tokenExpiry(session.accessToken) ?? 0) <= now) return null;

    return {
      isAuthenticated: true,
      role: session.role,
      phone: session.phone,
      userId: session.userId,
      name: session.name,
      accessToken: session.accessToken,
    };
  } catch {
    return null;
  }
}
