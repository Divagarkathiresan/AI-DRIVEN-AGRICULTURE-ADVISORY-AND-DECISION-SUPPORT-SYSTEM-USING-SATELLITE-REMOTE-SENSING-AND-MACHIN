/// <reference types="node" />

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import type { ChatMessage } from "../../services/api/chat";

const load = createRequire(import.meta.url);
const { chatLocationUrl, mergeChatMessages, refreshChatPage } = load("../chatMessages.ts") as typeof import("../chatMessages");
const { isListingVersionConflict, listingUnitOptions } = load("../../components/supply-chain/logic.ts") as typeof import("../../components/supply-chain/logic");
const { findOrderReplay } = load("../orderAttempts.ts") as typeof import("../orderAttempts");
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

test("a newest chat page replaces a disconnected cache and uses its pagination flag", () => {
  const [a, b, c] = ["a", "b", "c"].map((id, index): ChatMessage => ({
    id, sender_id: "sender", sender_name: "Farmer", created_at: `2026-12-27T09:00:0${index}Z`,
  }));
  const cache = { messages: [a, b], has_more: false };
  const overlapping = { messages: [b, c], has_more: true };
  const disconnected = { messages: [c], has_more: true };
  assert.deepEqual(refreshChatPage(cache, overlapping), { messages: [a, b, c], has_more: false });
  assert.equal(refreshChatPage(cache, disconnected), disconnected);
  assert.deepEqual(refreshChatPage(cache, { messages: [], has_more: false }), { messages: [], has_more: false });
  assert.deepEqual(refreshChatPage({ messages: [b], has_more: true }, cache), cache);
});

test("merged chat pages keep the latest unread and group membership counts", () => {
  const [a, b] = ["a", "b"].map((id, index): ChatMessage => ({
    id, sender_id: "sender", sender_name: "Farmer", created_at: `2026-12-27T09:00:0${index}Z`,
  }));
  const old = { messages: [a, b], has_more: false, unread_count: 0, member_count: 2 };
  const incoming = { messages: [b], has_more: true, unread_count: 3, member_count: 1 };
  assert.deepEqual(refreshChatPage(old, incoming), { ...old, unread_count: 3, member_count: 1 });
});

test("chat polls preserve earlier pages and refresh signed URLs for the same newest IDs", async () => {
  const { replaceEqualDeep } = await import("@tanstack/react-query");
  const [older, newest] = ["older", "newest"].map((id, index): ChatMessage => ({
    id, sender_id: "sender", sender_name: "Farmer",
    created_at: `2026-12-27T09:00:0${index}Z`,
    media: { url: `/media/${id}?hour=1`, mime_type: "image/jpeg", file_name: "farm.jpg" },
  }));
  const cachedPage = { messages: [older, newest], has_more: false };
  const samePage = refreshChatPage(cachedPage, { messages: [{ ...newest }], has_more: true });
  assert.equal(replaceEqualDeep(cachedPage, samePage), cachedPage);

  const refreshed = { ...newest, media: { ...newest.media!, url: "/media/newest?hour=2" } };
  const updatedPage = refreshChatPage(cachedPage, { messages: [refreshed], has_more: true });
  assert.deepEqual(updatedPage, { messages: [older, refreshed], has_more: false });
  assert.equal(updatedPage.messages[0], older);
});

test("listing unit options preserve existing units and only a version conflict closes the editor", () => {
  assert.deepEqual(listingUnitOptions("kg").find(({ value }) => value === "kg"), { value: "kg", label: "Kilogram (kg)" });
  assert.ok(listingUnitOptions("KG").some(({ value }) => value === "KG"));
  assert.ok(listingUnitOptions("basket").some(({ value }) => value === "basket"));
  assert.ok(listingUnitOptions("").some(({ value }) => value === "kilogram"));
  assert.equal(isListingVersionConflict(409, "Listing changed. Reload it before editing."), true);
  assert.equal(isListingVersionConflict(409, "Finish open orders before changing the unit."), false);
});

test("an uncertain order is replayed with the original request ID, price, and unit", () => {
  const attempt = {
    listing_id: "listing-one",
    quantity: 1.25,
    delivery_address: "Farm Lane 5",
    request_id: "original-request-id",
    expected_price: 20,
    expected_unit: "kg",
  };
  const other = { ...attempt, listing_id: "listing-two", request_id: "other-request-id" };
  assert.equal(findOrderReplay([other, attempt], "listing-one", 1.25, "Farm Lane 5"), attempt);
  assert.equal(findOrderReplay([attempt], "listing-one", 2, "Farm Lane 5"), undefined);
  assert.equal(findOrderReplay([attempt], "listing-one", 1.25, "Farm Lane 6"), undefined);
  assert.equal(findOrderReplay([attempt], "listing-two", 1.25, "Farm Lane 5"), undefined);
});
