/// <reference types="node" />
import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error Node's TypeScript loader requires the source extension.
import { canRetryRequest, resolveImageUrl, retryAfterSeconds } from "../apiRules.ts";
// @ts-expect-error Node's TypeScript loader requires the source extension.
import { canRevokeSession, parseAuthSession, remainingSessionMs } from "../authSession.ts";
// @ts-expect-error Node's TypeScript loader requires the source extension.
import { diseaseImageResize, MAX_DISEASE_IMAGE_BYTES } from "../diseaseImage.ts";

test("the API retries reads and explicitly keyed writes", () => {
  assert.equal(canRetryRequest("get", "/farms"), true);
  assert.equal(canRetryRequest("get", "/farm/id/irrigation/bulk"), false);
  assert.equal(canRetryRequest("get", "/farm/id/irrigation/reports"), true);
  assert.equal(canRetryRequest("post", "/farm", "farm-idempotency-key"), true);
  assert.equal(canRetryRequest("post", "/farm", ""), false);
  assert.equal(canRetryRequest("post", "/farm", "too-short"), false);
  assert.equal(canRetryRequest("post", "/supply-chain/orders", null, '{"request_id":"order-idempotency-key"}'), true);
  assert.equal(canRetryRequest("post", "/conversations/123/messages", null, { client_id: "message-idempotency-key" }), true);
  assert.equal(canRetryRequest("post", "/conversations/123/messages", null, "{bad-json"), false);
  assert.equal(canRetryRequest("post", "/supply-chain/orders", null, { request_id: " " }), false);
  for (const route of ["/predict", "/disease/predict", "/market/predict", "/carbon-credit", "/auth/send-otp", "/auth/verify-otp"]) {
    assert.equal(canRetryRequest("post", route, "farm-idempotency-key"), false);
  }
  assert.equal(canRetryRequest("patch", "/supply-chain/orders/123/status"), false);
});

test("Retry-After accepts durations and HTTP dates", () => {
  assert.equal(retryAfterSeconds("60"), 60);
  assert.equal(retryAfterSeconds(0), 0);
  const now = Date.parse("2026-12-27T08:00:00Z");
  assert.equal(retryAfterSeconds("Sun, 27 Dec 2026 08:01:00 GMT", now), 60);
  assert.equal(retryAfterSeconds("Sun, 27 Dec 2026 07:59:59 GMT", now), 0);
  assert.equal(retryAfterSeconds(""), undefined);
  assert.equal(retryAfterSeconds("-1"), undefined);
});

test("signed irrigation and media paths resolve against the backend", () => {
  const base = "https://agriculture.example/api/";
  assert.equal(resolveImageUrl(base, "/media/token"), "https://agriculture.example/api/media/token");
  assert.equal(resolveImageUrl(base, "/irrigation-images/token"), "https://agriculture.example/api/irrigation-images/token");
  assert.equal(resolveImageUrl(base, "data:image/png;base64,ABCD"), "data:image/png;base64,ABCD");
  assert.equal(resolveImageUrl(base, "https://images.example/test"), "https://images.example/test");
  assert.equal(resolveImageUrl(base, "/output/ndvi.png"), undefined);
  assert.equal(resolveImageUrl(base, "//other.example/test"), undefined);
  assert.equal(resolveImageUrl(base, "http://localhost/test"), undefined);
  assert.equal(resolveImageUrl(base, "http://localhost/test", true), "http://localhost/test");
});

test("stored sessions use the duration from receipt regardless of the device clock offset", () => {
  const token = `e30.${Buffer.from(JSON.stringify({ iat: 2_000_000_000, exp: 2_000_000_600 })).toString("base64url")}.abc`;
  const identity = { isAuthenticated: true, userId: "id", phone: "+910000000001", role: "farmer" as const, name: "User", accessToken: token };
  for (const receivedAt of [1_000_000_000_000, 3_000_000_000_000]) {
    const session = { ...identity, receivedAt };
    const stored = JSON.stringify(session);
    assert.equal(remainingSessionMs(session, receivedAt + 1000), 599_000);
    assert.deepEqual(parseAuthSession(stored, receivedAt + 599_999), session);
    assert.equal(parseAuthSession(stored, receivedAt + 600_000), null);
    assert.equal(remainingSessionMs(session, receivedAt - 1), null);
    assert.equal(canRevokeSession(session, receivedAt + 599_999), true);
    assert.equal(canRevokeSession(session, receivedAt + 600_000), false);
  }

  assert.deepEqual(parseAuthSession(JSON.stringify(identity), 3_000_000_000_000), identity);
  assert.equal(remainingSessionMs(identity, 3_000_000_000_000), null);
  assert.equal(canRevokeSession(identity, 3_000_000_000_000), false);
  assert.equal(canRevokeSession(identity, 2_000_000_000_000), true);
  assert.equal(parseAuthSession(JSON.stringify({ ...identity, role: "other" }), 0), null);
  assert.equal(parseAuthSession(JSON.stringify({ ...identity, receivedAt: "yesterday" }), 0), null);
  assert.equal(parseAuthSession(JSON.stringify({ ...identity, accessToken: "invalid" }), 0), null);
  assert.equal(parseAuthSession("null", 0), null);
});

test("large, oversized, and unsupported disease photos are prepared for upload", () => {
  assert.equal(diseaseImageResize(4000, 3000, MAX_DISEASE_IMAGE_BYTES, "image/jpeg"), null);
  assert.deepEqual(diseaseImageResize(4000, 3000, MAX_DISEASE_IMAGE_BYTES + 1, "image/png"), { width: 2048 });
  assert.deepEqual(diseaseImageResize(6400, 6400, 200, "image/webp"), { height: 2048 });
  assert.deepEqual(diseaseImageResize(800, 800, 200, "image/heic"), {});
});
