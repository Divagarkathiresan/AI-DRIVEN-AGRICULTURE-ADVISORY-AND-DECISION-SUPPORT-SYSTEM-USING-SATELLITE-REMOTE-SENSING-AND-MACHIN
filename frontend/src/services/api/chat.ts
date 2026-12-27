import { apiClient } from "./client";

export type ChatFarmer = { id: string; name: string };
export type ChatConversation = {
  id: string; kind: "direct" | "group"; name: string; member_count: number;
  members: { id: string; name: string }[]; last_message: string; last_message_at: string; unread_count: number;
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
export const fetchChatMessages = async (conversationId: string): Promise<ChatMessage[]> =>
  (await apiClient.get(`/conversations/${conversationId}/messages`)).data?.messages || [];
export const sendChatMessage = async (conversationId: string, payload: {
  text?: string; media?: { data: string; mime_type: string; file_name: string }; location?: { latitude: number; longitude: number; label?: string };
}): Promise<ChatMessage> => (await apiClient.post(`/conversations/${conversationId}/messages`, payload)).data;
