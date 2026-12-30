import type { AuthSession } from "../types/domain";

export const sessionExpiredMessage = "Your session has expired. Please log in again.";

function tokenTimes(token: string) {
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
    const { exp, iat } = JSON.parse(bytes);
    if (typeof exp !== "number" || !Number.isFinite(exp * 1000) || exp <= 0) return null;
    return {
      expiresAt: exp * 1000,
      duration: typeof iat === "number" && iat > 0 && iat < exp ? (exp - iat) * 1000 : null,
    };
  } catch {
    return null;
  }
}

export function remainingSessionMs(session: AuthSession, now = Date.now()): number | null {
  const duration = tokenTimes(session.accessToken)?.duration;
  if (duration == null || session.receivedAt === undefined || now < session.receivedAt) return null;
  return duration - (now - session.receivedAt);
}

export function canRevokeSession(session: AuthSession, now = Date.now()) {
  const expiry = tokenTimes(session.accessToken)?.expiresAt;
  return session.isAuthenticated && expiry !== undefined && (remainingSessionMs(session, now) ?? (expiry - now)) > 0;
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
      || (session.receivedAt !== undefined && !Number.isFinite(session.receivedAt))
      || !tokenTimes(session.accessToken)) return null;

    const remaining = remainingSessionMs(session as AuthSession, now);
    if (remaining !== null && remaining <= 0) return null;

    return {
      isAuthenticated: true,
      role: session.role,
      phone: session.phone,
      userId: session.userId,
      name: session.name,
      accessToken: session.accessToken,
      ...(session.receivedAt !== undefined && { receivedAt: session.receivedAt }),
    };
  } catch {
    return null;
  }
}
