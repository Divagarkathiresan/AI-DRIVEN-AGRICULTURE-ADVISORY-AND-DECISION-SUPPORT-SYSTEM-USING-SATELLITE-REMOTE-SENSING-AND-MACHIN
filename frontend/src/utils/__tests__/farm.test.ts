/// <reference types="node" />
import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error Node's TypeScript loader requires the source extension.
import { getCropLifecycle, getExpectedStageForDay, getHarvestStatus } from "../../constants/cropLifecycle.ts";
// @ts-expect-error Node's TypeScript loader requires the source extension.
import { calendarDay, cropDayOnDate, formatCalendarDate, indiaDateString, indiaPlantingDate, latestWeatherReport, validateReportRange } from "../farmDates.ts";
// @ts-expect-error Node's TypeScript loader requires the source extension.
import { farmSubmissionKey, parseFarmLocation } from "../farmInputs.ts";

test("calendar dates reject overflow and use the same day in every time zone", () => {
  assert.equal(calendarDay("2026-02-29"), null);
  assert.equal(calendarDay("2024-02-29"), 19782);
  assert.equal(calendarDay("0000-01-01"), null);
  assert.equal(formatCalendarDate("2026-06-23", { day: "numeric" }), "23");
  assert.equal(indiaDateString(new Date("2026-12-27T18:31:00Z")), "2026-12-28");
  assert.equal(cropDayOnDate("2026-03-07T00:00:00", "2026-03-09"), 3);
  assert.equal(cropDayOnDate("2026-03-10", "2026-03-09"), null);
  assert.equal(cropDayOnDate(null, "2026-03-09"), null);
});

test("crop days use the planting instant's India date and keep plain dates unchanged", () => {
  assert.equal(indiaPlantingDate("2026-12-27"), "2026-12-27");
  assert.equal(indiaPlantingDate("2026-12-27T19:00:00Z"), "2026-12-28");
  assert.equal(indiaPlantingDate("2026-12-27T19:00:00"), "2026-12-28");
  assert.equal(indiaPlantingDate("2026-12-28T00:10:00+08:00"), "2026-12-27");
  assert.equal(indiaPlantingDate("2026-02-29T19:00:00Z"), null);
  assert.equal(cropDayOnDate("2026-12-27T19:00:00Z", "2026-12-27"), null);
  assert.equal(cropDayOnDate("2026-12-27T19:00:00Z", "2026-12-28"), 1);
});

test("report ranges allow 31 dates and up to 15 days ahead", () => {
  const today = "2026-12-27";
  assert.equal(validateReportRange("2026-12-01", "2026-12-31", today), null);
  assert.match(validateReportRange("2026-12-01", "2027-01-01", today)!, /31 days/);
  assert.equal(validateReportRange("2027-01-11", "2027-01-11", today), null);
  assert.match(validateReportRange("2027-01-12", undefined, today)!, /15 days/);
  assert.match(validateReportRange("2026-12-02", "2026-12-01", today)!, /on or after/);
  assert.match(validateReportRange("2026-11-31", undefined, today)!, /valid dates/);
});

test("harvest begins and ends on the crop's defined days", () => {
  assert.equal(getExpectedStageForDay("tomato", 1)?.name, "Establishment");
  assert.equal(getHarvestStatus("tomato", 105), null);
  assert.equal(getHarvestStatus("tomato", 106)?.cropDay, 106);
  assert.equal(getHarvestStatus("Potato", 110), null);
  assert.equal(getHarvestStatus("Potato", 111)?.cropDay, 111);
  assert.equal(getHarvestStatus("Pepper", 120)?.stage.end, 120);
  assert.equal(getHarvestStatus("Pepper", 121), null);
  assert.equal(getHarvestStatus("Pepper", null), null);
  assert.equal(getCropLifecycle("rice"), null);
  assert.equal(getCropLifecycle("constructor"), null);
});

test("farm coordinates require both fields and allow either axis to be zero", () => {
  assert.deepEqual(parseFarmLocation("0", "-77.5"), { latitude: 0, longitude: -77.5 });
  assert.deepEqual(parseFarmLocation("+15", "0"), { latitude: 15, longitude: 0 });
  for (const [lat, long] of [["", "0"], ["0", ""], ["0", "0"], ["91", "77"], ["15", "-181"], ["0x0", "7"]]) {
    assert.equal(parseFarmLocation(lat, long), null);
  }
});

test("a farm retry keeps its idempotency key until the submission changes", () => {
  const first = farmSubmissionKey(null, "first payload");
  const other = farmSubmissionKey(first, "edited payload");
  assert.match(first.key, /^[A-Za-z0-9_-]{16,80}$/);
  assert.equal(farmSubmissionKey(first, "first payload"), first);
  assert.notEqual(other.key, first.key);
  assert.notEqual(farmSubmissionKey(null, "first payload").key, first.key);
});

test("home weather chooses the last usable report on or before today in India", () => {
  const today = indiaDateString(new Date("2026-12-27T18:31:00Z"));
  const report = { farm_id: "farm", crop_name: "Tomato", weather: { temperature: 0 } };
  const past = { ...report, report_date: "2026-12-27" };
  const current = { ...report, report_date: "2026-12-28" };
  const missingWeather = { ...current, weather: { temperature: null } };
  const forecast = { ...report, report_date: "2026-12-29" };
  assert.equal(latestWeatherReport([past, current, forecast], today), current);
  assert.equal(latestWeatherReport([past, missingWeather, forecast], today), past);
  assert.equal(latestWeatherReport([forecast], today), undefined);
});
