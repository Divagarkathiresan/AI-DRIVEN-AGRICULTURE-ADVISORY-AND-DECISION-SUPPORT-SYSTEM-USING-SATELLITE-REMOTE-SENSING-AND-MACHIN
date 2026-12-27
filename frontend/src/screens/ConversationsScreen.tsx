import React, { useMemo, useState } from "react";
import { Image, Linking, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as ImagePicker from "expo-image-picker";
import * as Location from "expo-location";
import { Check, ImagePlus, MapPin, MessageCircle, Plus, Search, Send, Users, X } from "lucide-react-native";

import { AppScreen } from "@/components/screen";
import { DiscoverFarmers } from "@/components/discover-farmers";
import { AppButton } from "@/components/ui";
import { useToast } from "@/components/toast";
import { createDirectConversation, createGroupConversation, fetchChatFarmers, fetchChatMessages, fetchConversations, sendChatMessage, type ChatConversation } from "@/services/api/chat";
import { useAppStore } from "@/store/appStore";
import { palette } from "@/theme/agriculture";

const time = (value?: string) => value ? new Date(value).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
const initials = (name: string) => name.split(" ").slice(0, 2).map((word) => word[0]).join("").toUpperCase();

export function ConversationsScreen() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const userId = useAppStore((state) => state.auth.userId);
  const [selected, setSelected] = useState<ChatConversation | null>(null);
  const [showDiscover, setShowDiscover] = useState(false);
  const [composer, setComposer] = useState("");
  const [showNew, setShowNew] = useState(false);
  const [groupMode, setGroupMode] = useState(false);
  const [groupName, setGroupName] = useState("");
  const [selectedFarmerIds, setSelectedFarmerIds] = useState<string[]>([]);
  const conversations = useQuery({ queryKey: ["conversations"], queryFn: fetchConversations, refetchInterval: 8000 });
  const farmers = useQuery({ queryKey: ["chat-farmers"], queryFn: fetchChatFarmers, enabled: showNew });
  const messages = useQuery({ queryKey: ["chat-messages", selected?.id], queryFn: () => fetchChatMessages(selected!.id), enabled: !!selected, refetchInterval: selected ? 5000 : false });
  const invalidateChats = () => {
    queryClient.invalidateQueries({ queryKey: ["conversations"] });
    queryClient.invalidateQueries({ queryKey: ["chat-unread"] });
    if (selected) queryClient.invalidateQueries({ queryKey: ["chat-messages", selected.id] });
  };
  const createConversation = useMutation({
    mutationFn: async () => groupMode ? createGroupConversation(groupName, selectedFarmerIds) : createDirectConversation(selectedFarmerIds[0]),
    onSuccess: (conversation) => { setShowNew(false); setSelectedFarmerIds([]); setGroupName(""); setSelected(conversation); invalidateChats(); },
    onError: (error: Error) => toast.show(error.message, "error"),
  });
  const openDirectConversation = useMutation({
    mutationFn: createDirectConversation,
    onSuccess: (conversation) => {
      setShowDiscover(false);
      setSelected(conversation);
      queryClient.invalidateQueries({ queryKey: ["conversations"] });
    },
    onError: (error: Error) => toast.show(error.message, "error"),
  });
  const send = useMutation({
    mutationFn: (payload: Parameters<typeof sendChatMessage>[1]) => sendChatMessage(selected!.id, payload),
    onSuccess: () => { setComposer(""); invalidateChats(); },
    onError: (error: Error) => toast.show(error.message, "error"),
  });

  const openPicker = async () => {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) return toast.show("Allow photo access to share images.", "error");
    const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 0.7, base64: true });
    if (result.canceled) return;
    const asset = result.assets[0];
    if (!asset.base64) return toast.show("That image could not be prepared for sharing.", "error");
    send.mutate({ media: { data: asset.base64, mime_type: asset.mimeType === "image/png" ? "image/png" : asset.mimeType === "image/webp" ? "image/webp" : "image/jpeg", file_name: asset.fileName || "farm-photo.jpg" } });
  };
  const shareLocation = async () => {
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (permission.status !== "granted") return toast.show("Allow location access to share your location.", "error");
      const position = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      send.mutate({ location: { latitude: position.coords.latitude, longitude: position.coords.longitude, label: "My current farm location" } });
    } catch {
      toast.show("Unable to get your current location.", "error");
    }
  };
  const sortedMessages = useMemo(() => messages.data || [], [messages.data]);

  if (selected) {
    return <AppScreen scroll={false}>
      <View style={styles.chatHeader}>
        <Pressable onPress={() => setSelected(null)} style={styles.closeButton} accessibilityLabel="Back to conversations"><X size={21} color={palette.text} /></Pressable>
        <View style={styles.avatar}>{selected.kind === "group" ? <Users size={18} color="#fff" /> : <Text style={styles.avatarText}>{initials(selected.name)}</Text>}</View>
        <View style={styles.headerTitle}><Text numberOfLines={1} style={styles.chatTitle}>{selected.name}</Text><Text style={styles.memberText}>{selected.kind === "group" ? `${selected.member_count} farmers` : "Private conversation"}</Text></View>
      </View>
      <ScrollView contentContainerStyle={styles.messages} showsVerticalScrollIndicator={false}>
        {messages.isPending ? <Text style={styles.empty}>Loading messages…</Text> : sortedMessages.length === 0 ? <View style={styles.welcome}><MessageCircle size={34} color={palette.primary} /><Text style={styles.welcomeTitle}>Start the conversation</Text><Text style={styles.welcomeText}>Share practical advice, farm photos, and locations securely with fellow farmers.</Text></View> : null}
        {sortedMessages.map((message) => {
          const mine = message.sender_id === userId;
          return <View key={message.id} style={[styles.messageRow, mine ? styles.mineRow : styles.theirRow]}>
            <View style={[styles.bubble, mine ? styles.mineBubble : styles.theirBubble]}>
              {!mine && selected.kind === "group" ? <Text style={styles.senderName}>{message.sender_name}</Text> : null}
              {message.text ? <Text style={styles.messageText}>{message.text}</Text> : null}
              {message.media ? <Image source={{ uri: message.media.url }} style={styles.media} resizeMode="cover" /> : null}
              {message.location ? <Pressable style={styles.locationCard} onPress={() => Linking.openURL(`https://www.google.com/maps/search/?api=1&query=${message.location!.latitude},${message.location!.longitude}`)}><MapPin size={19} color={palette.primary} /><View><Text style={styles.locationTitle}>{message.location.label || "Shared location"}</Text><Text style={styles.locationMeta}>{message.location.latitude.toFixed(5)}, {message.location.longitude.toFixed(5)}</Text></View></Pressable> : null}
              <View style={styles.timeRow}><Text style={styles.time}>{time(message.created_at)}</Text>{mine ? <Check size={13} color="#1A73E8" /> : null}</View>
            </View>
          </View>;
        })}
      </ScrollView>
      <View style={styles.composer}><Pressable style={styles.attach} onPress={openPicker} disabled={send.isPending} accessibilityLabel="Share photo"><ImagePlus size={21} color={palette.primary} /></Pressable><Pressable style={styles.attach} onPress={shareLocation} disabled={send.isPending} accessibilityLabel="Share current location"><MapPin size={21} color={palette.primary} /></Pressable><TextInput style={styles.messageInput} value={composer} onChangeText={setComposer} placeholder="Message" multiline maxLength={4000} /><Pressable style={[styles.send, (!composer.trim() || send.isPending) && styles.disabled]} onPress={() => composer.trim() && send.mutate({ text: composer.trim() })} accessibilityLabel="Send message"><Send size={19} color="#fff" /></Pressable></View>
    </AppScreen>;
  }

  if (showDiscover) return <AppScreen withNav><AppButton title="Back to conversations" variant="secondary" onPress={() => setShowDiscover(false)} /><DiscoverFarmers onMessage={(id) => openDirectConversation.mutate(id)} opening={openDirectConversation.isPending} /></AppScreen>;

  return <AppScreen withNav>
    <View style={styles.listHeader}><View><Text style={styles.pageTitle}>Farmer conversations</Text><Text style={styles.pageSubtitle}>Connect, share, and grow together.</Text></View><Pressable style={styles.newButton} onPress={() => setShowNew(true)} accessibilityLabel="Start a new conversation"><Plus size={23} color="#fff" /></Pressable></View>
    <AppButton title="Discover farmers" variant="secondary" onPress={() => setShowDiscover(true)} />
    <View style={styles.searchBox}><Search size={18} color={palette.muted} /><Text style={styles.searchText}>Your conversations</Text></View>
    {conversations.isPending ? <Text style={styles.empty}>Loading conversations…</Text> : conversations.data?.length ? conversations.data.map((conversation) => <Pressable key={conversation.id} style={styles.conversation} onPress={() => setSelected(conversation)}><View style={styles.avatar}>{conversation.kind === "group" ? <Users size={18} color="#fff" /> : <Text style={styles.avatarText}>{initials(conversation.name)}</Text>}</View><View style={styles.conversationBody}><View style={styles.conversationTop}><Text style={[styles.conversationName, conversation.unread_count > 0 && styles.bold]} numberOfLines={1}>{conversation.name}</Text><Text style={styles.previewTime}>{time(conversation.last_message_at)}</Text></View><View style={styles.conversationTop}><Text numberOfLines={1} style={[styles.preview, conversation.unread_count > 0 && styles.bold]}>{conversation.last_message || "No messages yet"}</Text>{conversation.unread_count > 0 ? <View style={styles.count}><Text style={styles.countText}>{conversation.unread_count > 99 ? "99+" : conversation.unread_count}</Text></View> : null}</View></View></Pressable>) : <View style={styles.emptyState}><View style={styles.emptyIcon}><MessageCircle size={32} color={palette.primary} /></View><Text style={styles.emptyTitle}>No farmer conversations yet</Text><Text style={styles.emptyText}>Start a private chat or bring farmers together in a group.</Text><AppButton title="Start a conversation" onPress={() => setShowNew(true)} /></View>}
    <NewConversationModal visible={showNew} groupMode={groupMode} setGroupMode={(value: boolean) => { setGroupMode(value); setSelectedFarmerIds([]); }} groupName={groupName} setGroupName={setGroupName} farmers={farmers.data || []} loading={farmers.isPending} error={farmers.isError ? farmers.error.message : ""} onRetry={() => farmers.refetch()} selectedIds={selectedFarmerIds} onToggle={(id: string) => setSelectedFarmerIds((current) => current.includes(id) ? current.filter((value) => value !== id) : groupMode ? [...current, id] : [id])} onClose={() => { setShowNew(false); setSelectedFarmerIds([]); }} onCreate={() => createConversation.mutate()} busy={createConversation.isPending} />
  </AppScreen>;
}

function NewConversationModal({ visible, groupMode, setGroupMode, groupName, setGroupName, farmers, selectedIds, onToggle, onClose, onCreate, busy, loading, error, onRetry }: any) {
  const valid = groupMode ? groupName.trim().length >= 2 && selectedIds.length > 0 : selectedIds.length === 1;
  return <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}><View style={styles.modalShade}><View style={styles.modal}><View style={styles.modalHeader}><Text style={styles.modalTitle}>{groupMode ? "New farmer group" : "New private chat"}</Text><Pressable onPress={onClose}><X size={22} color={palette.text} /></Pressable></View><View style={styles.mode}><Pressable onPress={() => setGroupMode(false)} style={[styles.modeTab, !groupMode && styles.modeActive]}><Text style={[styles.modeText, !groupMode && styles.modeTextActive]}>Private</Text></Pressable><Pressable onPress={() => setGroupMode(true)} style={[styles.modeTab, groupMode && styles.modeActive]}><Text style={[styles.modeText, groupMode && styles.modeTextActive]}>Group</Text></Pressable></View>{groupMode ? <TextInput value={groupName} onChangeText={setGroupName} placeholder="Group name, e.g. Delta Vegetable Farmers" style={styles.groupInput} maxLength={80} /> : null}<Text style={styles.pickTitle}>{groupMode ? "Add farmers" : "Choose a farmer"}</Text>{loading ? <Text style={styles.empty}>Loading farmers…</Text> : error ? <View><Text accessibilityRole="alert" style={styles.empty}>Unable to load farmers: {error}</Text><AppButton title="Retry" variant="secondary" onPress={onRetry} /></View> : farmers.length === 0 ? <Text style={styles.empty}>No other farmers are available. Another farmer needs an account and discovery enabled.</Text> : <ScrollView style={styles.farmerList}>{farmers.map((farmer: { id: string; name: string }) => <Pressable key={farmer.id} style={styles.farmer} onPress={() => onToggle(farmer.id)}><View style={styles.smallAvatar}><Text style={styles.smallAvatarText}>{initials(farmer.name)}</Text></View><View style={{ flex: 1 }}><Text style={styles.farmerName}>{farmer.name}</Text></View><View style={[styles.checkbox, selectedIds.includes(farmer.id) && styles.checkboxOn]}>{selectedIds.includes(farmer.id) ? <Check size={15} color="#fff" /> : null}</View></Pressable>)}</ScrollView>}<AppButton title={busy ? "Creating…" : groupMode ? "Create group" : "Start chat"} onPress={() => valid && !busy && onCreate()} loading={busy} style={!valid ? styles.disabled : undefined} /></View></View></Modal>;
}

const styles = StyleSheet.create({
  listHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" }, pageTitle: { fontSize: 25, fontWeight: "900", color: palette.text }, pageSubtitle: { color: palette.muted, fontWeight: "600", marginTop: 3 }, newButton: { width: 46, height: 46, borderRadius: 16, backgroundColor: palette.primary, alignItems: "center", justifyContent: "center" }, searchBox: { flexDirection: "row", gap: 9, alignItems: "center", padding: 13, backgroundColor: "#EDF4EA", borderRadius: 15 }, searchText: { color: palette.muted, fontWeight: "700" }, conversation: { flexDirection: "row", gap: 12, alignItems: "center", paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: "#E7EEE4" }, avatar: { width: 48, height: 48, borderRadius: 18, backgroundColor: palette.primary, alignItems: "center", justifyContent: "center" }, avatarText: { color: "#fff", fontWeight: "900" }, conversationBody: { flex: 1, gap: 5 }, conversationTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }, conversationName: { color: palette.text, fontSize: 16, fontWeight: "700", flex: 1 }, preview: { color: palette.muted, flex: 1, fontSize: 13 }, previewTime: { color: palette.muted, fontSize: 11 }, bold: { fontWeight: "900", color: palette.text }, count: { minWidth: 20, height: 20, paddingHorizontal: 5, borderRadius: 10, backgroundColor: palette.primary, alignItems: "center", justifyContent: "center" }, countText: { fontSize: 10, color: "#fff", fontWeight: "900" }, empty: { color: palette.muted, textAlign: "center", padding: 28 }, emptyState: { alignItems: "center", gap: 10, paddingHorizontal: 30, paddingVertical: 48 }, emptyIcon: { width: 70, height: 70, borderRadius: 26, backgroundColor: palette.lightGreen, alignItems: "center", justifyContent: "center" }, emptyTitle: { fontSize: 18, color: palette.text, fontWeight: "900", marginTop: 5 }, emptyText: { textAlign: "center", color: palette.muted, lineHeight: 20, marginBottom: 10 }, chatHeader: { flexDirection: "row", alignItems: "center", gap: 10, paddingBottom: 8 }, closeButton: { width: 40, height: 40, alignItems: "center", justifyContent: "center", borderRadius: 14, backgroundColor: "#fff", borderWidth: 1, borderColor: palette.border }, headerTitle: { flex: 1 }, chatTitle: { color: palette.text, fontSize: 17, fontWeight: "900" }, memberText: { color: palette.muted, fontSize: 12, marginTop: 1 }, messages: { paddingVertical: 8, gap: 7, flexGrow: 1 }, messageRow: { flexDirection: "row" }, mineRow: { justifyContent: "flex-end" }, theirRow: { justifyContent: "flex-start" }, bubble: { maxWidth: "82%", padding: 10, borderRadius: 16, gap: 5 }, mineBubble: { backgroundColor: "#DDF3D5", borderBottomRightRadius: 4 }, theirBubble: { backgroundColor: "#fff", borderBottomLeftRadius: 4, borderWidth: 1, borderColor: "#E2EBDE" }, senderName: { color: palette.primary, fontSize: 12, fontWeight: "900" }, messageText: { color: palette.text, fontSize: 15, lineHeight: 20 }, media: { width: 220, height: 180, borderRadius: 11, backgroundColor: "#EAF2E7" }, timeRow: { flexDirection: "row", justifyContent: "flex-end", gap: 4, alignItems: "center" }, time: { color: palette.muted, fontSize: 10 }, locationCard: { flexDirection: "row", gap: 8, alignItems: "center", backgroundColor: "rgba(255,255,255,0.55)", padding: 8, borderRadius: 10 }, locationTitle: { color: palette.text, fontSize: 13, fontWeight: "800" }, locationMeta: { color: palette.muted, fontSize: 10, marginTop: 2 }, welcome: { alignItems: "center", gap: 9, paddingHorizontal: 38, paddingTop: 100 }, welcomeTitle: { fontSize: 18, fontWeight: "900", color: palette.text }, welcomeText: { textAlign: "center", lineHeight: 20, color: palette.muted }, composer: { flexDirection: "row", alignItems: "center", gap: 7, backgroundColor: "#fff", borderWidth: 1, borderColor: palette.border, borderRadius: 20, padding: 7 }, attach: { width: 33, height: 33, justifyContent: "center", alignItems: "center" }, messageInput: { flex: 1, color: palette.text, maxHeight: 95, paddingVertical: 5 }, send: { width: 38, height: 38, borderRadius: 14, backgroundColor: palette.primary, alignItems: "center", justifyContent: "center" }, disabled: { opacity: 0.5 }, modalShade: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(20,35,18,.42)" }, modal: { maxHeight: "82%", backgroundColor: "#fff", borderTopLeftRadius: 28, borderTopRightRadius: 28, padding: 20, gap: 14 }, modalHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" }, modalTitle: { fontSize: 20, color: palette.text, fontWeight: "900" }, mode: { flexDirection: "row", backgroundColor: "#EEF4EB", borderRadius: 12, padding: 3 }, modeTab: { flex: 1, padding: 9, alignItems: "center", borderRadius: 9 }, modeActive: { backgroundColor: palette.primary }, modeText: { color: palette.muted, fontWeight: "800" }, modeTextActive: { color: "#fff" }, groupInput: { borderWidth: 1, borderColor: palette.border, borderRadius: 13, padding: 12, color: palette.text }, pickTitle: { fontWeight: "900", color: palette.text }, farmerList: { maxHeight: 280 }, farmer: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: "#EEF3EC" }, smallAvatar: { width: 38, height: 38, borderRadius: 14, backgroundColor: palette.lightGreen, alignItems: "center", justifyContent: "center" }, smallAvatarText: { color: palette.primary, fontWeight: "900" }, farmerName: { color: palette.text, fontWeight: "800" }, farmerPhone: { color: palette.muted, fontSize: 12, marginTop: 2 }, checkbox: { width: 23, height: 23, borderRadius: 8, borderWidth: 1.5, borderColor: palette.border, alignItems: "center", justifyContent: "center" }, checkboxOn: { backgroundColor: palette.primary, borderColor: palette.primary },
});
