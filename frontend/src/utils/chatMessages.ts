import type { ChatMessage, ChatMessagePage } from "../services/api/chat.ts";

export function mergeChatMessages(current: ChatMessage[], incoming: ChatMessage[]) {
  const messages = new Map(current.map((message) => [message.id, message]));
  for (const message of incoming) messages.set(message.id, message);
  return [...messages.values()].sort((left, right) =>
    Date.parse(left.created_at) - Date.parse(right.created_at) || left.id.localeCompare(right.id));
}

export function refreshChatPage(current: ChatMessagePage | undefined, incoming: ChatMessagePage) {
  if (!current?.messages.length || !incoming.messages.length) return incoming;
  const offset = current.messages.length - incoming.messages.length;
  if (offset >= 0 && incoming.messages.every((message, index) => message.id === current.messages[offset + index].id)) {
    // The usual poll returns the same newest IDs. Keep refreshed photo URLs and let Query share unchanged rows.
    return offset === 0 ? incoming : {
      ...incoming, messages: [...current.messages.slice(0, offset), ...incoming.messages], has_more: current.has_more,
    };
  }
  const incomingIds = new Set(incoming.messages.map((message) => message.id));
  if (!current.messages.some((message) => incomingIds.has(message.id))) return incoming;
  const messages = mergeChatMessages(current.messages, incoming.messages);
  return { ...incoming, messages, has_more: incomingIds.has(messages[0].id) ? incoming.has_more : current.has_more };
}

export function chatLocationUrl(latitude: number, longitude: number) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)
      || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${latitude},${longitude}`)}`;
}
