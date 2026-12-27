import type { IrrigationReport } from "../types/domain";

const DAY_MS = 86_400_000;

export function indiaDateString(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(date);
  const part = (type: string) => parts.find((item) => item.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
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
  const plantingDay = calendarDay(plantingDate?.slice(0, 10));
  const currentDay = calendarDay(date);
  return plantingDay === null || currentDay === null || currentDay < plantingDay ? null : currentDay - plantingDay + 1;
}
