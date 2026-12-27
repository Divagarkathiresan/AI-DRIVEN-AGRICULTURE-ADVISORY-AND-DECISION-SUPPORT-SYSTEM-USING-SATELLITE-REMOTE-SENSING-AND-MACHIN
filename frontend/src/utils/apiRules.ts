const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{16,80}$/;

export function canRetryRequest(method = "", route = "", idempotencyKey?: unknown, body?: unknown) {
  if (method.toLowerCase() === "get") return !/^\/farm\/[^/]+\/irrigation\/bulk$/.test(route);
  if (method.toLowerCase() !== "post") return false;
  if (route === "/farm") return typeof idempotencyKey === "string" && IDEMPOTENCY_KEY.test(idempotencyKey);
  const field = route === "/supply-chain/orders"
    ? "request_id"
    : /^\/conversations\/[^/]+\/messages$/.test(route) ? "client_id" : null;
  if (!field) return false;
  try {
    const data = typeof body === "string" ? JSON.parse(body) : body;
    const id = data?.[field];
    return typeof id === "string" && IDEMPOTENCY_KEY.test(id);
  } catch {
    return false;
  }
}

export function retryAfterSeconds(value: unknown, now = Date.now()): number | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const header = String(value).trim();
  if (!header) return undefined;
  if (/^\d+$/.test(header)) {
    const seconds = Number(header);
    return Number.isSafeInteger(seconds) ? seconds : undefined;
  }
  if (!/^[A-Za-z]{3},/.test(header)) return undefined;
  const until = Date.parse(header);
  return Number.isFinite(until) ? Math.max(0, Math.ceil((until - now) / 1000)) : undefined;
}

export function resolveImageUrl(base: string, path?: string | null, allowHttp = false) {
  if (!path) return undefined;
  if (/^(data:|https:\/\/)/i.test(path) || (allowHttp && /^http:\/\//i.test(path))) return path;
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\") || /^\/output(?:\/|$)/i.test(path) || !base) return undefined;
  return `${base.replace(/\/+$/, "")}${path}`;
}
