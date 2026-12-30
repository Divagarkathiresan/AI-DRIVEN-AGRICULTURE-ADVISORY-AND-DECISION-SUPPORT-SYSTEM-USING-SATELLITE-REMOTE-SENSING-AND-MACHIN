/// <reference types="node" />

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const load = createRequire(import.meta.url);
const { recommendationMatches, recommendationSchema } = load("../cropRecommendation.ts") as typeof import("../cropRecommendation");
const { hasSentOtpFor, secondsUntilOtpRetry } = load("../otpFlow.ts") as typeof import("../otpFlow");

test("recommendations are actionable only for the same valid, normalized inputs", () => {
  const inputs = recommendationSchema.parse({ N: 90, P: 42, K: 43, temperature: 20.8, humidity: 82, ph: 6.5, rainfall: 202 });
  assert.equal(recommendationMatches(inputs, { ...inputs, N: " 90.0 " }), true);
  assert.equal(recommendationMatches(inputs, { ...inputs, N: "10" }), false);
  assert.equal(recommendationMatches(inputs, { ...inputs, N: "" }), false);
  assert.equal(recommendationMatches(inputs, { ...inputs, humidity: "101" }), false);
});

test("an OTP rate limit is not evidence of a sent code for this flow", () => {
  const request = { phone: "+910000000000", role: "farmer" } as const;
  const now = 12_000;
  assert.equal(hasSentOtpFor({ resendAt: now + 30_000 }, request, now), false);
  const challenge = { resendAt: now + 30_000, sentFor: request, sentUntil: now + 60_000 };
  assert.equal(hasSentOtpFor(challenge, request, now), true);
  assert.equal(hasSentOtpFor(challenge, { ...request, role: "buyer" }, now), false);
  assert.equal(hasSentOtpFor(challenge, { ...request, name: "A Farmer" }, now), false);
  assert.equal(hasSentOtpFor(challenge, request, challenge.sentUntil), false);
  assert.equal(secondsUntilOtpRetry(challenge.resendAt, now + 999), 30);
  assert.equal(secondsUntilOtpRetry(challenge.resendAt, now + 1_000), 29);
  assert.equal(secondsUntilOtpRetry(challenge.resendAt, challenge.resendAt + 1), 0);
});
