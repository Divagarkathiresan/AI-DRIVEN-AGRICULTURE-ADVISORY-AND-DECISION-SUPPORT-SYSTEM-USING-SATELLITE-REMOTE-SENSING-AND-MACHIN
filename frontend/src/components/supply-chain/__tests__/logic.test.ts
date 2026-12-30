/// <reference types="node" />

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const load = createRequire(import.meta.url);
const { equipmentActions, orderActions, orderTotalMinor, parseAmount, priceSuggestionKey, validateEquipmentWindow } =
  load("../logic.ts") as typeof import("../logic");
const { equipmentDateTime, formatEquipmentWindow, indiaDateString } =
  load("../../../utils/farmDates.ts") as typeof import("../../../utils/farmDates");

test("an equipment window must have a future end after its start", () => {
  const start = new Date("2026-12-27T09:00:00+05:30");
  const end = new Date("2026-12-27T10:00:00+05:30");
  assert.equal(validateEquipmentWindow(start, end, end.getTime() - 1), null);
  assert.match(validateEquipmentWindow(start, end, end.getTime()) ?? "", /future/);
  assert.match(validateEquipmentWindow(end, start, start.getTime()) ?? "", /after/);
  assert.match(validateEquipmentWindow(new Date("invalid"), end, 0) ?? "", /after/);
});

test("equipment dates use the India calendar at local midnight", () => {
  assert.equal(indiaDateString(new Date("2026-01-03T18:29:59Z")), "2026-01-03");
  assert.equal(indiaDateString(new Date("2026-01-03T18:30:00Z")), "2026-01-04");
});

test("one India rental day displays as one date even when it spans two UTC dates", () => {
  const start_at = equipmentDateTime("2026-01-04", "00:00");
  const end_at = equipmentDateTime("2026-01-04", "23:59", "59");
  assert.equal(new Date(start_at).toISOString(), "2026-01-03T18:30:00.000Z");
  assert.equal(new Date(end_at).toISOString(), "2026-01-04T18:29:59.000Z");
  const times = { start_at: new Date(start_at).toISOString(), end_at: new Date(end_at).toISOString() };
  assert.equal(formatEquipmentWindow({ ...times, rental_unit: "day" }), "4 Jan 2026");
  assert.match(formatEquipmentWindow({ ...times, rental_unit: "hour" }), /4 Jan 2026 · 12:00 am – 11:59 pm \(India time\)/i);
});

test("equipment actions depend on ownership and status", () => {
  const actions = (...args: Parameters<typeof equipmentActions>) => equipmentActions(...args).map((item) => item.action);
  assert.deepEqual(actions("requested", true), ["approve", "decline", "revoke"]);
  assert.deepEqual(actions("requested", false), ["cancel"]);
  assert.deepEqual(actions("available", false), ["request"]);
  assert.deepEqual(actions("lent", true), ["return"]);
  assert.deepEqual(actions("lent", false), []);
  assert.deepEqual(actions("expired", true), []);
  assert.deepEqual(actions("revoked", true), []);
});

test("order actions match buyer and farmer status transitions", () => {
  const statuses = (...args: Parameters<typeof orderActions>) => orderActions(...args).map((item) => item.status);
  assert.deepEqual(statuses("Pending", true), ["Accepted", "Rejected"]);
  assert.deepEqual(statuses("Accepted", true), ["Processing", "Cancelled"]);
  assert.deepEqual(statuses("Processing", true), ["Completed", "Cancelled"]);
  assert.deepEqual(statuses("Pending", false), ["Cancelled"]);
  assert.deepEqual(statuses("Accepted", false), []);
  for (const status of ["Completed", "Cancelled", "Rejected"] as const) {
    assert.deepEqual(statuses(status, true), []);
    assert.deepEqual(statuses(status, false), []);
  }
});

test("order quantity and price follow the backend limits and rounding", () => {
  assert.equal(parseAmount(" 0.125 ", 3), 0.125);
  assert.equal(parseAmount("1000000", 3), 1_000_000);
  for (const value of ["", "-1", "1e3", "1.0001", "1000000.001"]) {
    assert.ok(Number.isNaN(parseAmount(value, 3)));
  }
  assert.ok(Number.isNaN(parseAmount("1.001", 2)));
  assert.equal(orderTotalMinor(0.005, 1), 1);
  assert.equal(orderTotalMinor(0.004, 1), 0);
  assert.equal(orderTotalMinor(1_000_000, 1_000_000), 100_000_000_000_000);
});

test("price suggestions only apply to the exact inputs sent", () => {
  const inputs = {
    farm_id: "farm-a", crop_name: "tomato", variety: "local", quality: "Good",
    quantity: 5, unit: "kilogram", location: "Coimbatore",
  };
  const current = priceSuggestionKey(inputs);
  assert.equal(priceSuggestionKey({ ...inputs }), current);
  for (const changed of [
    { farm_id: "farm-b" }, { crop_name: "potato" }, { variety: "cherry" }, { quality: "Better" },
    { quantity: 6 }, { unit: "quintal" }, { location: "Erode" },
  ]) {
    assert.notEqual(priceSuggestionKey({ ...inputs, ...changed }), current);
  }
});
