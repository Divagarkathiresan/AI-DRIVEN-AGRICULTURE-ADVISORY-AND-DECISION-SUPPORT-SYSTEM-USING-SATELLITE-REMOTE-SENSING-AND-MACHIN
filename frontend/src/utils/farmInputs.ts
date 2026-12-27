import type { FarmLocation } from "../types/domain";

export function parseCoordinate(value: string, limit: number) {
  const trimmed = value.trim();
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return null;
  const number = Number(trimmed);
  return Number.isFinite(number) && Math.abs(number) <= limit ? number : null;
}

export function parseFarmLocation(latitude: string, longitude: string): FarmLocation | null {
  const lat = parseCoordinate(latitude, 90);
  const lon = parseCoordinate(longitude, 180);
  if (lat === null || lon === null || (lat === 0 && lon === 0)) return null;
  return { latitude: lat, longitude: lon };
}

export function farmSubmissionKey(previous: { fingerprint: string; key: string } | null, fingerprint: string) {
  if (previous?.fingerprint === fingerprint) return previous;
  return { fingerprint, key: `farm-${Date.now().toString(36)}-${Math.floor(Math.random() * 36 ** 8).toString(36).padStart(8, "0")}-${Math.floor(Math.random() * 36 ** 8).toString(36).padStart(8, "0")}` };
}

export function formatFarmArea(value?: number | null) {
  return typeof value === "number" && Number.isFinite(value)
    ? value.toLocaleString(undefined, { maximumFractionDigits: 3 })
    : "Unavailable";
}
