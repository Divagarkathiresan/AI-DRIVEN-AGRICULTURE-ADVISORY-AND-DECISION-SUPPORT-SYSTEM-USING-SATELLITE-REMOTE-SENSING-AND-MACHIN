/// <reference types="node" />

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const load = createRequire(import.meta.url);
const { createOrderAttemptStore, isDefiniteOrderRefusal } = load("../orderAttempts.ts") as typeof import("../orderAttempts");

const order = {
  listing_id: "listing-1", request_id: "order-original-1", quantity: 3, expected_price: 25, expected_unit: "kg",
  expected_crop_name: "Tomato", expected_variety: "Roma", expected_quality: "Good", delivery_address: "10 Example Lane",
};

test("a restored order resends its original request ID, address, and reviewed product", async () => {
  let data: string | null = null;
  const storage = {
    read: async () => data,
    write: async (value: string) => { data = value; },
    remove: async () => { data = null; },
  };
  const original = createOrderAttemptStore(storage);
  await original.saveOrderAttempt("buyer-1", order);
  const restarted = createOrderAttemptStore(storage);
  assert.deepEqual(await restarted.loadOrderAttempts("buyer-1"), [order]);
  const attempted = await restarted.saveOrderAttempt("buyer-1", { ...order, request_id: "new-id", expected_crop_name: "Potato" });
  assert.deepEqual(attempted.attempt, order);
  assert.deepEqual(await restarted.removeOrderAttempt("buyer-1", order.request_id), []);
  assert.equal(data, null);

  await restarted.saveOrderAttempt("buyer-1", order);
  assert.deepEqual(await restarted.loadOrderAttempts("buyer-2"), []);
  assert.equal(data, null);
  await restarted.saveOrderAttempt("buyer-1", order);
  await restarted.clearOrderAttempts();
  assert.deepEqual(await restarted.loadOrderAttempts("buyer-1"), []);
});

test("the attempt must persist successfully before it can be sent", async () => {
  let data: string | null = null;
  let failWrite = true;
  const store = createOrderAttemptStore({
    read: async () => data,
    write: async (value) => {
      if (failWrite) throw new Error("Storage unavailable");
      data = value;
    },
    remove: async () => { data = null; },
  });
  await assert.rejects(store.saveOrderAttempt("buyer-1", order), /Storage unavailable/);
  failWrite = false;
  assert.deepEqual((await store.saveOrderAttempt("buyer-1", order)).attempt, order);
});

test("only definite order refusals should discard a saved attempt", () => {
  for (const status of [400, 403, 404, 409, 422]) assert.equal(isDefiniteOrderRefusal(status), true);
  for (const status of [undefined, 401, 408, 425, 429, 500, 503, 504]) assert.equal(isDefiniteOrderRefusal(status), false);
});
