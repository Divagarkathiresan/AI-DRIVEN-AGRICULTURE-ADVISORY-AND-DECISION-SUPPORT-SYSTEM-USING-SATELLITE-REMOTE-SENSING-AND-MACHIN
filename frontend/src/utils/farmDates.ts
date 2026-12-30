import type { IrrigationReport } from "../types/domain";
import type { EquipmentListing } from "../services/api/supplyChain";

const DAY_MS = 86_400_000;
const INDIA_OFFSET_MS = 330 * 60_000;

const indiaWallClock = (date: Date) => new Date(date.getTime() + INDIA_OFFSET_MS);

export function indiaDateString(date = new Date()) {
  return indiaWallClock(date).toISOString().slice(0, 10);
}

export function indiaPlantingDate(value?: string | null) {
  if (!value) return null;
  if (calendarDay(value) !== null) return value;
  if (calendarDay(value.slice(0, 10)) === null || !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(value)) return null;
  const timestamp = new Date(/[zZ]$|[+-]\d{2}:?\d{2}$/.test(value) ? value : `${value}Z`);
  return Number.isFinite(timestamp.getTime()) ? indiaDateString(timestamp) : null;
}

export function latestWeatherReport(reports: IrrigationReport[] | undefined, today = indiaDateString()) {
  return reports?.findLast((report) => report.report_date <= today && calendarDay(report.report_date) !== null
    && report.weather && Object.values(report.weather).some(Number.isFinite));
}

export function calendarDay(value?: string | null): number | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return null;
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== `${value}T00:00:00.000Z`) return null;
  return date.getTime() / DAY_MS;
}

export function formatCalendarDate(value?: string | null, options?: Intl.DateTimeFormatOptions) {
  const day = calendarDay(value);
  return day === null ? "Unavailable" : new Date(day * DAY_MS).toLocaleDateString(undefined, { ...options, timeZone: "UTC" });
}

export function validateReportRange(start: string, end = start, today = indiaDateString()) {
  const first = calendarDay(start);
  const last = calendarDay(end);
  const current = calendarDay(today);
  if (first === null || last === null || current === null) return "Enter valid dates in YYYY-MM-DD format.";
  if (first > last) return "The end date must be on or after the start date.";
  if (last - first >= 31) return "The report range can contain at most 31 days.";
  if (last - current > 15) return "Report dates can be at most 15 days ahead.";
  return null;
}

export function cropDayOnDate(plantingDate?: string | null, date = indiaDateString()) {
  const plantingDay = calendarDay(indiaPlantingDate(plantingDate));
  const currentDay = calendarDay(date);
  return plantingDay === null || currentDay === null || currentDay < plantingDay ? null : currentDay - plantingDay + 1;
}

const indiaDateFormatter = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const indiaTimeFormatter = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "UTC" });

export function equipmentDateTime(date: string, time: string, seconds = "00") {
  return `${date}T${time}:${seconds}+05:30`;
}

export const formatEquipmentDate = (date: Date) => indiaDateFormatter.format(indiaWallClock(date));
export const formatEquipmentTime = (date: Date) => indiaTimeFormatter.format(indiaWallClock(date));

export function formatEquipmentWindow(item: Pick<EquipmentListing, "start_at" | "end_at" | "rental_unit">) {
  if (!item.start_at || !item.end_at) return "Schedule not set";
  const start = new Date(item.start_at);
  const end = new Date(item.end_at);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) return "Schedule not set";
  const firstDay = formatEquipmentDate(start);
  const lastDay = formatEquipmentDate(end);
  const sameDay = indiaDateString(start) === indiaDateString(end);
  if (item.rental_unit === "day") return sameDay ? firstDay : `${firstDay} – ${lastDay}`;
  const endLabel = sameDay ? formatEquipmentTime(end) : `${lastDay} · ${formatEquipmentTime(end)}`;
  return `${firstDay} · ${formatEquipmentTime(start)} – ${endLabel} (India time)`;
}
