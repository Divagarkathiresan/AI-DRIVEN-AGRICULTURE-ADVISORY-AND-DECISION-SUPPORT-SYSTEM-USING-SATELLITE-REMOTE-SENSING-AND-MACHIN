import type { EquipmentAction, EquipmentStatus, OrderStatus, PriceSuggestionRequest } from "../../services/api/supplyChain.ts";

export const formatPrice = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format;
export const formatQuantity = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 }).format;
const dateFormatter = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric" });
const timeFormatter = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit" });

export const formatDate = (date: Date) => dateFormatter.format(date);
export const formatTime = (date: Date) => timeFormatter.format(date);

export function formatDateTime(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? `${formatDate(date)} · ${formatTime(date)}` : "Date unavailable";
}

export function parseAmount(value: string, places: number) {
  const trimmed = value.trim();
  if (!new RegExp(`^\\d+(\\.\\d{1,${places}})?$`).test(trimmed)) return NaN;
  const amount = Number(trimmed);
  return amount <= 1_000_000 ? amount : NaN;
}

export function validateEquipmentWindow(start: Date, end: Date, now = Date.now()) {
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) {
    return "Choose an end time that is after the start time.";
  }
  return end.getTime() <= now ? "Choose an equipment window that ends in the future." : null;
}

export function equipmentActions(status: EquipmentStatus, owner: boolean): { action: EquipmentAction; label: string }[] {
  if (owner) {
    if (status === "available") return [{ action: "revoke", label: "Revoke" }];
    if (status === "requested") return [
      { action: "approve", label: "Approve request" },
      { action: "decline", label: "Decline request" },
      { action: "revoke", label: "Revoke" },
    ];
    if (status === "lent") return [{ action: "return", label: "Mark as returned" }];
  } else {
    if (status === "available") return [{ action: "request", label: "Request equipment" }];
    if (status === "requested") return [{ action: "cancel", label: "Cancel request" }];
  }
  return [];
}

export const orderStatusLabels: Record<OrderStatus, string> = {
  Pending: "Awaiting acceptance",
  Accepted: "Accepted",
  Processing: "Processing",
  Completed: "Completed",
  Rejected: "Rejected",
  Cancelled: "Cancelled",
};

const farmerActions: Partial<Record<OrderStatus, { label: string; status: OrderStatus }[]>> = {
  Pending: [{ label: "Accept", status: "Accepted" }, { label: "Reject", status: "Rejected" }],
  Accepted: [{ label: "Start processing", status: "Processing" }, { label: "Cancel order", status: "Cancelled" }],
  Processing: [{ label: "Complete order", status: "Completed" }, { label: "Cancel order", status: "Cancelled" }],
};

export function orderActions(status: OrderStatus, farmer: boolean): { label: string; status: OrderStatus }[] {
  if (farmer) return farmerActions[status] ?? [];
  return status === "Pending" ? [{ label: "Cancel order", status: "Cancelled" }] : [];
}

export function orderTotalMinor(quantity: number, price: number) {
  const units = Math.round(quantity * 1000);
  const minorPrice = Math.round(price * 100);
  return minorPrice * Math.floor(units / 1000) + Math.floor((minorPrice * (units % 1000) + 500) / 1000);
}

export function priceSuggestionKey({ farm_id, crop_name, variety, quality, quantity, unit, location }: PriceSuggestionRequest) {
  return JSON.stringify([farm_id, crop_name, variety, quality, quantity, unit, location]);
}

const sellingUnitOptions = [
  { value: "gram", label: "Gram (g)" },
  { value: "kilogram", label: "Kilogram (kg)" },
  { value: "quintal", label: "Quintal (100 kg)" },
  { value: "tonne", label: "Tonne (1,000 kg)" },
] as const;

const sellingUnitAliases: Record<string, string> = {
  g: "gram", grams: "gram",
  kg: "kilogram", kgs: "kilogram", kilograms: "kilogram",
  q: "quintal", quintals: "quintal",
  t: "tonne", ton: "tonne", tons: "tonne", tonnes: "tonne",
};

export function listingUnitOptions(unit: string) {
  if (!unit) return sellingUnitOptions;
  const normalized = unit.toLowerCase();
  const canonical = Object.hasOwn(sellingUnitAliases, normalized) ? sellingUnitAliases[normalized] : normalized;
  if (sellingUnitOptions.some((option) => option.value === canonical)) {
    return sellingUnitOptions.map((option) => option.value === canonical ? { ...option, value: unit } : option);
  }
  return [...sellingUnitOptions, { value: unit, label: unit }];
}

export function isListingVersionConflict(status: number | undefined, message: string) {
  return status === 409 && message === "Listing changed. Reload it before editing.";
}

