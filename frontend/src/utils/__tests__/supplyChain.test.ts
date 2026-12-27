/// <reference types="node" />

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import type { ChatMessage } from "../../services/api/chat";

const load = createRequire(import.meta.url);
const { chatLocationUrl, mergeChatMessages } = load("../chatMessages.ts") as typeof import("../chatMessages");
const { decodedPhotoBytes } = load("../photoSize.ts") as typeof import("../photoSize");
const { newSubmissionId } = load("../submissionId.ts") as typeof import("../submissionId");

test("chat polling and earlier pages merge in chronological order without duplicates", () => {
  const entries = ["a", "b", "c", "d"].map((id, index): ChatMessage => ({
    id, sender_id: "sender", sender_name: "Farmer",
    created_at: `2026-12-27T09:00:0${index}Z`,
  }));
  const [a, b, c, d] = entries;
  const current = mergeChatMessages([b, c], [d]);
  const refreshed = { ...b, media: { url: "/media/refreshed", file_name: "farm.jpg", mime_type: "image/jpeg" } };
  assert.deepEqual(mergeChatMessages(current, [a, refreshed]), [a, refreshed, c, d]);
  assert.deepEqual(mergeChatMessages([{ ...b, created_at: a.created_at }], [a]).map(({ id }) => id), ["a", "b"]);
});

test("shared locations produce only HTTPS map links for valid coordinates", () => {
  const url = new URL(chatLocationUrl(11.01, 76.95) ?? "");
  assert.equal(url.protocol, "https:");
  assert.equal(url.hostname, "www.google.com");
  assert.equal(url.searchParams.get("query"), "11.01,76.95");
  assert.equal(chatLocationUrl(NaN, 76.95), null);
  assert.equal(chatLocationUrl(0, 200), null);
  assert.equal(chatLocationUrl(-91, 0), null);
});

test("photo size checks count decoded JPEG bytes including base64 padding", () => {
  assert.equal(decodedPhotoBytes("TQ=="), 1);
  assert.equal(decodedPhotoBytes("TWE="), 2);
  assert.equal(decodedPhotoBytes("TWFu"), 3);
  const limit = 2 * 1024 * 1024;
  assert.equal(decodedPhotoBytes(Buffer.alloc(limit).toString("base64")), limit);
  assert.equal(decodedPhotoBytes(Buffer.alloc(limit + 1).toString("base64")), limit + 1);
});

test("new client IDs are distinct and fit the shared backend request constraints", () => {
  const ids = (["order", "chat"] as const).flatMap((type) => Array.from({ length: 50 }, () => newSubmissionId(type)));
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every((id) => /^[A-Za-z0-9_-]{16,80}$/.test(id)));
});
