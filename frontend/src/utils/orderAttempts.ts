import type { OrderRequest } from "../services/api/supplyChain.ts";

export function findOrderReplay(attempts: OrderRequest[], listingId: string, quantity: number, address: string) {
  return attempts.find((attempt) => attempt.listing_id === listingId
    && attempt.quantity === quantity && attempt.delivery_address === address);
}

export function parseOrderAttempts(value: string | null, ownerId: string): OrderRequest[] {
  if (!value || !ownerId) return [];
  try {
    const stored = JSON.parse(value);
    if (stored?.ownerId !== ownerId || !Array.isArray(stored.attempts)) return [];
    return stored.attempts.filter((attempt: OrderRequest | null) => attempt && typeof attempt.listing_id === "string"
      && typeof attempt.request_id === "string" && typeof attempt.delivery_address === "string"
      && typeof attempt.expected_unit === "string" && Number.isFinite(attempt.quantity) && Number.isFinite(attempt.expected_price)
      && [attempt.expected_crop_name, attempt.expected_variety, attempt.expected_quality]
        .every((field) => field === undefined || typeof field === "string"));
  } catch {
    return [];
  }
}

export function isDefiniteOrderRefusal(status?: number) {
  return status !== undefined && status >= 400 && status < 500 && ![401, 408, 425, 429].includes(status);
}

type OrderAttemptStorage = {
  read: () => Promise<string | null>;
  write: (value: string) => Promise<void>;
  remove: () => Promise<void>;
};

export function createOrderAttemptStore(storage: OrderAttemptStorage) {
  let pending = Promise.resolve();

  function enqueue<T>(operation: () => Promise<T>) {
    const result = pending.then(operation);
    pending = result.then(() => undefined, () => undefined);
    return result;
  }

  function loadOrderAttempts(ownerId: string) {
    return enqueue(async () => {
      const value = await storage.read();
      const attempts = parseOrderAttempts(value, ownerId);
      if (value && !attempts.length) await storage.remove();
      return attempts;
    });
  }

  function saveOrderAttempt(ownerId: string, proposed: OrderRequest) {
    return enqueue(async () => {
      const attempts = parseOrderAttempts(await storage.read(), ownerId);
      const saved = findOrderReplay(attempts, proposed.listing_id, proposed.quantity, proposed.delivery_address);
      if (saved) return { attempt: saved, attempts };
      const next = [...attempts, proposed];
      await storage.write(JSON.stringify({ ownerId, attempts: next }));
      return { attempt: proposed, attempts: next };
    });
  }

  function removeOrderAttempt(ownerId: string, requestId: string) {
    return enqueue(async () => {
      const attempts = parseOrderAttempts(await storage.read(), ownerId);
      const next = attempts.filter((attempt) => attempt.request_id !== requestId);
      if (next.length !== attempts.length) {
        if (next.length) await storage.write(JSON.stringify({ ownerId, attempts: next }));
        else await storage.remove();
      }
      return next;
    });
  }

  function clearOrderAttempts() {
    return enqueue(() => storage.remove());
  }
  return { loadOrderAttempts, saveOrderAttempt, removeOrderAttempt, clearOrderAttempts };
}
