/// <reference types="node" />

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";

const load = createRequire(import.meta.url);
const { en } = load("../zod-locales.ts") as typeof import("../zod-locales");

test("the bundled English locale preserves default and custom form errors", async () => {
  const schema = z.object({
    role: z.enum(["farmer", "buyer"]),
    name: z.string().trim().min(2, "Enter your full name").max(100),
    phone: z.string().regex(/^[0-9]{10}$/, "Enter a valid 10 digit phone number"),
  });
  const options = { fields: {}, shouldUseNativeValidation: false };
  const invalid = { role: "manager", name: "x".repeat(101), phone: "123" } as unknown as z.input<typeof schema>;
  const resolve = zodResolver(schema);
  const defaultErrors = await resolve(invalid, undefined, options);
  z.config(en());
  const result = await resolve(invalid, undefined, options);
  assert.deepEqual(result, defaultErrors);
  assert.equal(result.errors.role?.message, 'Invalid option: expected one of "farmer"|"buyer"');
  assert.equal(result.errors.name?.message, "Too big: expected string to have <=100 characters");
  assert.equal(result.errors.phone?.message, "Enter a valid 10 digit phone number");
  const valid = await resolve({ role: "farmer", name: "  A Farmer  ", phone: "1234567890" }, undefined, options);
  assert.deepEqual(valid, { errors: {}, values: { role: "farmer", name: "A Farmer", phone: "1234567890" } });
});
