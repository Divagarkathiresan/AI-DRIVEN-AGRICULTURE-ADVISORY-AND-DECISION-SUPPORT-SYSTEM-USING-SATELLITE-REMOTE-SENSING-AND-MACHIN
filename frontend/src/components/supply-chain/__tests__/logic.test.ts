/// <reference types="node" />

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const load = createRequire(import.meta.url);
const { equipmentActions, equipmentDateTime, localDateValue, orderActions, orderTotalMinor, parseAmount, priceSuggestionKey, validateEquipmentWindow } =
  load("../logic.ts") as typeof import("../logic");

test("an equipment window must have a future end after its start", () => {
  const start = new Date("2026-12-27T09:00:00+05:30");
  const end = new Date("2026-12-27T10:00:00+05:30");
  assert.equal(validateEquipmentWindow(start, end, end.getTime() - 1), null);
  assert.match(validateEquipmentWindow(start, end, end.getTime()) ?? "", /future/);
  assert.match(validateEquipmentWindow(end, start, start.getTime()) ?? "", /after/);
  assert.match(validateEquipmentWindow(new Date("invalid"), end, 0) ?? "", /after/);
});

test("equipment dates use the user's local calendar", () => {
  assert.equal(localDateValue(new Date(2026, 0, 2, 0, 5)), "2026-01-02");
});

test("equipment datetimes keep the local wall time and include a numeric offset", () => {
  const local = new Date(2026, 0, 2, 0, 5, 19);
  const payload = equipmentDateTime(local);
  assert.match(payload, /^2026-01-02T00:05:19[+-]\d{2}:\d{2}$/);
  assert.equal(Date.parse(payload), local.getTime());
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
