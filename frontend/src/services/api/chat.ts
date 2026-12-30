import { apiClient, UPLOAD_TIMEOUT_MS } from "./client";

export type ChatFarmer = { id: string; name: string };
export type ChatConversation = {
  id: string; kind: "direct" | "group"; name: string; member_count: number;
  members: { id: string; name: string }[]; last_message: string; last_message_at: string | null; unread_count: number;
};
export type ChatMessage = {
  id: string; sender_id: string; sender_name: string; text?: string | null;
  media?: { url: string; mime_type: string; file_name: string } | null;
  location?: { latitude: number; longitude: number; label?: string | null } | null;
  created_at: string;
};

export const fetchChatUnreadCount = async (): Promise<number> =>
  Number((await apiClient.get("/conversations/unread-count")).data?.count || 0);
export const fetchConversations = async (): Promise<ChatConversation[]> =>
  (await apiClient.get("/conversations")).data?.conversations || [];
export const fetchChatFarmers = async (): Promise<ChatFarmer[]> =>
  (await apiClient.get("/conversations/farmers")).data?.farmers || [];
export const createDirectConversation = async (participant_id: string): Promise<ChatConversation> =>
  (await apiClient.post("/conversations/direct", { participant_id })).data;
export const createGroupConversation = async (name: string, participant_ids: string[]): Promise<ChatConversation> =>
  (await apiClient.post("/conversations/group", { name, participant_ids })).data;
export const leaveGroupConversation = async (conversationId: string) =>
  apiClient.post(`/conversations/${conversationId}/leave`);

export type ChatMessagePage = { messages: ChatMessage[]; has_more: boolean; unread_count?: number; member_count?: number };
export type ChatMessagePayload = {
  client_id: string;
  text?: string;
  media?: { data: string; mime_type: string; file_name: string };
  location?: { latitude: number; longitude: number; label?: string };
};

export const fetchChatMessages = async (conversationId: string, { before, markRead, signal }: {
  before?: string; markRead: boolean; signal?: AbortSignal;
}) => (await apiClient.get<ChatMessagePage>(`/conversations/${conversationId}/messages`, {
  params: { before, mark_read: markRead }, signal,
})).data;

export const sendChatMessage = async (conversationId: string, payload: ChatMessagePayload) =>
  (await apiClient.post<ChatMessage>(`/conversations/${conversationId}/messages`, payload, payload.media ? { timeout: UPLOAD_TIMEOUT_MS } : undefined)).data;
