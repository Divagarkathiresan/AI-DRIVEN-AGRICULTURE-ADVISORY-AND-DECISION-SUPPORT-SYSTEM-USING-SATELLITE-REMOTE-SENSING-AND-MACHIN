import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, KeyboardAvoidingView, Linking, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type ViewStyle } from "react-native";
import { FlashList, type FlashListRef } from "@shopify/flash-list";
import { Image } from "expo-image";
import { useIsFocused } from "expo-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Location from "expo-location";
import { ArrowLeft, Check, ImagePlus, MapPin, MessageCircle, Plus, Send, Users, X } from "@/components/icons";

import { AppScreen } from "@/components/screen";
import { DiscoverFarmers } from "@/components/discover-farmers";
import { AppButton, RefreshNote } from "@/components/ui";
import { useToast } from "@/components/toast";
import { formatTime } from "@/components/supply-chain/logic";
import {
  createDirectConversation, createGroupConversation, fetchChatFarmers, fetchChatMessages, fetchConversations, leaveGroupConversation, sendChatMessage,
  type ChatConversation, type ChatFarmer, type ChatMessage, type ChatMessagePage, type ChatMessagePayload,
} from "@/services/api/chat";
import { ApiError, backendImageUrl } from "@/services/api/client";
import { confirmAction } from "@/utils/confirm";
import { useAppStore } from "@/store/appStore";
import { palette } from "@/theme/agriculture";
import { chatLocationUrl, mergeChatMessages, refreshChatPage } from "@/utils/chatMessages";
import { pickPhotos } from "@/utils/photo";
import { newSubmissionId } from "@/utils/submissionId";

const time = (value?: string | null) => {
  const date = new Date(value ?? "");
  return Number.isFinite(date.getTime()) ? formatTime(date) : "";
};
const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((word) => word[0]).join("").toUpperCase();
const conversationKey = (userId: string) => ["conversations", userId];
const messagesKey = (userId: string, conversationId: string) => ["chat-messages", userId, conversationId];

const disableBrowserScrollAnchoring: ViewStyle & { overflowAnchor: string } = { overflowAnchor: "none" };
const threadScrollPosition = { autoscrollToBottomThreshold: 0.1, animateAutoScrollToBottom: false };
const messageKey = (message: ChatMessage) => message.id;

type SendAttempt = { conversationId: string; payload: ChatMessagePayload };
type FailedMessage = { payload: ChatMessagePayload; error: string };

export function ConversationsScreen() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const { userId, accessToken } = useAppStore((state) => state.auth);
  const focused = useIsFocused();
  const [foreground, setForeground] = useState(() => (AppState.currentState ?? "active") === "active");
  const active = focused && foreground;
  const [selected, setSelected] = useState<ChatConversation | null>(null);
  const [lastSent, setLastSent] = useState<{ conversationId: string; messageId: string }>();
  const [showDiscover, setShowDiscover] = useState(false);
  const selectedId = selected?.id ?? "";
  const draft = useAppStore((state) => state.chatDrafts[selectedId] ?? "");
  const failedText = useAppStore((state) => state.failedChatTexts[selectedId]);
  const setChatDraft = useAppStore((state) => state.setChatDraft);
  const setFailedChatText = useAppStore((state) => state.setFailedChatText);
  const [failedAttachments, setFailedAttachments] = useState<Partial<Record<string, FailedMessage>>>({});
  const [preparing, setPreparing] = useState(false);
  const sendLocked = useRef(false);
  const createLocked = useRef(false);
  const [showNew, setShowNew] = useState(false);
  const [groupMode, setGroupMode] = useState(false);
  const [groupName, setGroupName] = useState("");
  const [selectedFarmerIds, setSelectedFarmerIds] = useState<string[]>([]);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => setForeground(state === "active"));
    return () => subscription?.remove();
  }, []);
  const conversations = useQuery({
    queryKey: conversationKey(userId), queryFn: fetchConversations,
    enabled: active && !selected && !showDiscover, refetchInterval: 8000,
  });
  const farmers = useQuery({
    queryKey: ["chat-farmers", userId], queryFn: fetchChatFarmers, enabled: active && showNew,
  });
  const openConversation = (conversation: ChatConversation) => {
    setSelected(conversation);
  };
  const updateMemberCount = useCallback((id: string, memberCount: number) => {
    setSelected((current) => current?.id === id && current.member_count !== memberCount
      ? { ...current, member_count: memberCount } : current);
  }, []);
  const createConversation = useMutation({
    mutationFn: () => groupMode ? createGroupConversation(groupName, selectedFarmerIds) : createDirectConversation(selectedFarmerIds[0]),
    onSuccess: (conversation) => {
      setShowNew(false);
      setSelectedFarmerIds([]);
      setGroupName("");
      openConversation(conversation);
    },
    onSettled: () => { createLocked.current = false; },
  });
  const openDirectConversation = useMutation({
    mutationFn: createDirectConversation,
    onSuccess: (conversation) => {
      setShowDiscover(false);
      openConversation(conversation);
    },
    onError: (error) => toast.show(error.message, "error"),
  });
  const leave = useMutation({
    mutationFn: async (conversation: ChatConversation) => {
      const confirmed = await confirmAction({
        title: "Leave group?", message: `You will stop receiving messages from ${conversation.name}.`, confirmLabel: "Leave group",
      });
      if (confirmed) await leaveGroupConversation(conversation.id);
      return confirmed;
    },
    onSuccess: (left, conversation) => {
      if (!left || useAppStore.getState().auth.accessToken !== accessToken) return;
      queryClient.setQueryData<ChatConversation[]>(conversationKey(userId), (current) =>
        current?.filter((item) => item.id !== conversation.id));
      queryClient.removeQueries({ queryKey: messagesKey(userId, conversation.id), exact: true });
      setSelected(null);
      setChatDraft(conversation.id, "");
      setFailedChatText(conversation.id);
      setFailedAttachments((current) => ({ ...current, [conversation.id]: undefined }));
      void queryClient.invalidateQueries({ queryKey: conversationKey(userId) });
      void queryClient.invalidateQueries({ queryKey: ["chat-unread", userId] });
    },
    onError: (error) => toast.show(error.message, "error"),
  });
  const send = useMutation({
    mutationFn: ({ conversationId, payload }: SendAttempt) => {
      const current = queryClient.getQueryData<ChatMessagePage>(messagesKey(userId, conversationId));
      if (selected?.id === conversationId && selected.kind === "group" && (current?.member_count ?? selected.member_count) <= 1) {
        throw new Error("You are the only farmer left in this group.");
      }
      return sendChatMessage(conversationId, payload);
    },
    onSuccess: (message, { conversationId, payload }) => {
      const state = useAppStore.getState();
      if (state.auth.accessToken !== accessToken) return;
      if (payload.text) {
        setFailedChatText(conversationId);
        if (state.chatDrafts[conversationId]?.trim() === payload.text) setChatDraft(conversationId, "");
      } else {
        setFailedAttachments((current) => ({ ...current, [conversationId]: undefined }));
      }
      setLastSent({ conversationId, messageId: message.id });
      void queryClient.invalidateQueries({ queryKey: messagesKey(userId, conversationId) });
      void queryClient.invalidateQueries({ queryKey: conversationKey(userId) });
    },
    onError: (error, { conversationId, payload }) => {
      if (useAppStore.getState().auth.accessToken !== accessToken) return;
      if (payload.text) {
        setFailedChatText(conversationId, { payload: { text: payload.text, client_id: payload.client_id }, error: error.message });
        return;
      }
      const timedOut = payload.media && error instanceof ApiError && error.timedOut;
      if (timedOut) void queryClient.invalidateQueries({ queryKey: messagesKey(userId, conversationId) });
      setFailedAttachments((current) => ({
        ...current,
        [conversationId]: { payload, error: timedOut ? "The upload timed out. Check the refreshed conversation before retrying." : error.message },
      }));
    },
    onSettled: () => {
      sendLocked.current = false;
    },
  });

  const sendMessage = (conversationId: string, payload: ChatMessagePayload) => {
    if (sendLocked.current) return;
    sendLocked.current = true;
    send.mutate({ conversationId, payload });
  };

  const prepareAttachment = async (
    conversationId: string, prepare: () => Promise<Omit<ChatMessagePayload, "client_id"> | null>,
  ) => {
    if (sendLocked.current) return;
    sendLocked.current = true;
    setPreparing(true);
    try {
      const content = await prepare();
      if (content && useAppStore.getState().auth.accessToken === accessToken) {
        send.mutate({ conversationId, payload: { ...content, client_id: newSubmissionId("chat") } });
        return;
      }
      sendLocked.current = false;
    } catch (error) {
      sendLocked.current = false;
      toast.show(error instanceof Error ? error.message : "Unable to prepare the attachment.", "error");
    } finally {
      setPreparing(false);
    }
  };

  const openPicker = (conversationId: string) => prepareAttachment(conversationId, async () => {
    const [photo] = await pickPhotos();
    return photo ? { media: { data: photo.base64, mime_type: "image/jpeg", file_name: "farm-photo.jpg" } } : null;
  });
  const shareLocation = (conversationId: string) => prepareAttachment(conversationId, async () => {
    const permission = await Location.requestForegroundPermissionsAsync();
    if (permission.status !== "granted") throw new Error("Allow location access to share your location.");
    const { coords } = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
    return { location: { latitude: coords.latitude, longitude: coords.longitude, label: "My current location" } };
  });

  if (selected) {
    const id = selected.id;
    const failed = failedText ?? failedAttachments[id];
    const busy = send.isPending || preparing || leave.isPending;
    const alone = selected.kind === "group" && selected.member_count <= 1;
    const attachmentsDisabled = busy || alone || !!failed;
    const sendDisabled = attachmentsDisabled || !draft.trim();
    return (
      <AppScreen scroll={false} avoidKeyboard showBack={false}>
        <View style={styles.chatHeader}>
          <Pressable onPress={() => setSelected(null)} aria-disabled={leave.isPending} disabled={leave.isPending} style={styles.closeButton} accessibilityRole="button" accessibilityLabel="Back to conversations">
            <ArrowLeft size={21} color={palette.text} />
          </Pressable>
          <ConversationAvatar conversation={selected} />
          <View style={styles.headerTitle}>
            <Text numberOfLines={1} style={styles.chatTitle}>{selected.name}</Text>
            <Text style={styles.memberText}>{alone ? "You are the only farmer left" : selected.kind === "group" ? `${selected.member_count} farmers` : "Private conversation"}</Text>
          </View>
          {selected.kind === "group" && <AppButton title="Leave group" variant="ghost" loading={leave.isPending}
            disabled={send.isPending || preparing} onPress={() => leave.mutate(selected)} />}
        </View>
        <ConversationMessages key={id} conversation={selected} userId={userId} active={active}
          onMemberCount={updateMemberCount} lastSentId={lastSent?.conversationId === id ? lastSent.messageId : undefined} />
        {failed && (
          <View>
            <Text accessibilityRole="alert" style={styles.issue}>Message could not be sent. {failed.error}</Text>
            <View style={styles.failureActions}>
              <AppButton title="Retry message" variant="secondary" loading={busy} disabled={alone} onPress={() => sendMessage(id, failed.payload)} />
              <AppButton title="Dismiss" variant="ghost" disabled={busy} onPress={() => {
                if (failedText) setFailedChatText(id);
                else setFailedAttachments((current) => ({ ...current, [id]: undefined }));
              }} />
            </View>
          </View>
        )}
        <View style={styles.composer}>
          <Pressable style={styles.attach} onPress={() => openPicker(id)} aria-disabled={attachmentsDisabled} disabled={attachmentsDisabled} accessibilityRole="button" accessibilityLabel="Share photo">
            <ImagePlus size={21} color={palette.primary} />
          </Pressable>
          <Pressable style={styles.attach} onPress={() => shareLocation(id)} aria-disabled={attachmentsDisabled} disabled={attachmentsDisabled} accessibilityRole="button" accessibilityLabel="Share current location">
            <MapPin size={21} color={palette.primary} />
          </Pressable>
          <TextInput style={styles.messageInput} value={draft} onChangeText={(text) => setChatDraft(id, text)}
            accessibilityLabel="Message" placeholder="Message" editable={!alone} multiline maxLength={4000} />
          <Pressable style={[styles.send, sendDisabled && styles.disabled]} disabled={sendDisabled}
            onPress={() => sendMessage(id, { text: draft.trim(), client_id: newSubmissionId("chat") })}
            accessibilityRole="button" accessibilityLabel="Send message" aria-disabled={sendDisabled} aria-busy={busy}>
            <Send size={19} color="#fff" />
          </Pressable>
        </View>
      </AppScreen>
    );
  }

  if (showDiscover) return (
    <AppScreen withNav>
      <AppButton title="Back to conversations" variant="secondary" onPress={() => setShowDiscover(false)} />
      <DiscoverFarmers onMessage={(id) => openDirectConversation.mutate(id)} opening={openDirectConversation.isPending} />
    </AppScreen>
  );

  return (
    <AppScreen withNav>
      <View style={styles.listHeader}>
        <View><Text style={styles.pageTitle}>Farmer conversations</Text><Text style={styles.pageSubtitle}>Connect, share, and grow together.</Text></View>
        <Pressable style={styles.newButton} onPress={() => setShowNew(true)} accessibilityRole="button" accessibilityLabel="Start a new conversation">
          <Plus size={23} color="#fff" />
        </Pressable>
      </View>
      <AppButton title="Discover farmers" variant="secondary" onPress={() => setShowDiscover(true)} />
      {conversations.isRefetchError && <RefreshNote>Could not refresh conversations.</RefreshNote>}
      {conversations.isPending ? <Text style={styles.empty}>Loading conversations…</Text> : conversations.isLoadingError ? (
        <View>
          <Text accessibilityRole="alert" style={styles.issue}>Unable to load conversations. {conversations.error.message}</Text>
          <AppButton title="Retry" variant="secondary" onPress={() => conversations.refetch()} />
        </View>
      ) : conversations.data.length ? conversations.data.map((conversation) => (
        <Pressable key={conversation.id} style={styles.conversation} onPress={() => openConversation(conversation)} accessibilityRole="button">
          <ConversationAvatar conversation={conversation} />
          <View style={styles.conversationBody}>
            <View style={styles.conversationTop}>
              <Text style={[styles.conversationName, conversation.unread_count > 0 && styles.bold]} numberOfLines={1}>{conversation.name}</Text>
              <Text style={styles.previewTime}>{time(conversation.last_message_at)}</Text>
            </View>
            <View style={styles.conversationTop}>
              <Text numberOfLines={1} style={[styles.preview, conversation.unread_count > 0 && styles.bold]}>{conversation.last_message || "No messages yet"}</Text>
              {conversation.unread_count > 0 && (
                <View style={styles.count}><Text style={styles.countText}>{conversation.unread_count > 99 ? "99+" : conversation.unread_count}</Text></View>
              )}
            </View>
          </View>
        </Pressable>
      )) : (
        <View style={styles.emptyState}>
          <View style={styles.emptyIcon}><MessageCircle size={32} color={palette.primary} /></View>
          <Text style={styles.emptyTitle}>No farmer conversations yet</Text>
          <Text style={styles.emptyText}>Start a private chat or bring farmers together in a group.</Text>
          <AppButton title="Start a conversation" onPress={() => setShowNew(true)} />
        </View>
      )}
      <NewConversationModal visible={showNew} groupMode={groupMode} setGroupMode={(value) => { setGroupMode(value); setSelectedFarmerIds([]); }}
        groupName={groupName} setGroupName={setGroupName} farmers={farmers.data ?? []} loading={farmers.isPending}
        error={farmers.isLoadingError ? farmers.error.message : undefined} refreshError={farmers.isRefetchError} onRetry={() => farmers.refetch()} selectedIds={selectedFarmerIds}
        onToggle={(id) => setSelectedFarmerIds((current) => current.includes(id) ? current.filter((value) => value !== id) : groupMode ? [...current, id] : [id])}
        onClose={() => { setShowNew(false); setSelectedFarmerIds([]); createConversation.reset(); }}
        onCreate={() => {
          if (createLocked.current) return;
          createLocked.current = true;
          createConversation.mutate();
        }} busy={createConversation.isPending} createError={createConversation.error?.message} />
    </AppScreen>
  );
}

function ConversationAvatar({ conversation }: { conversation: ChatConversation }) {
  return (
    <View style={styles.avatar}>
      {conversation.kind === "group" ? <Users size={18} color="#fff" /> : <Text style={styles.avatarText}>{initials(conversation.name)}</Text>}
    </View>
  );
}

function ConversationMessages({ conversation, active, userId, lastSentId, onMemberCount }: {
  conversation: ChatConversation; active: boolean; userId: string; lastSentId?: string;
  onMemberCount: (id: string, memberCount: number) => void;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const queryKey = messagesKey(userId, conversation.id);
  const thread = useRef<FlashListRef<ChatMessage>>(null);
  const dimensions = useRef({ offset: 0, viewport: 0, content: 0 });
  const bottom = useRef(false);
  const acknowledge = useRef(false);
  const [atBottom, setAtBottom] = useState(false);
  const [lastSeenId, setLastSeenId] = useState<string>();
  const lastScrolledTo = useRef<string>(undefined);
  const updateBottom = (change: Partial<typeof dimensions.current>) => {
    Object.assign(dimensions.current, change);
    const { offset, viewport, content } = dimensions.current;
    const next = viewport > 0 && content > 0 && content - (offset + viewport) <= 24;
    if (next !== bottom.current) {
      bottom.current = next;
      setAtBottom(next);
    }
  };
  const refreshUnread = () => {
    void queryClient.invalidateQueries({ queryKey: conversationKey(userId) });
    void queryClient.invalidateQueries({ queryKey: ["chat-unread", userId] });
  };
  const accessToken = useAppStore((state) => state.auth.accessToken);
  const earlier = useMutation({
    mutationFn: async (before: string) => {
      await queryClient.cancelQueries({ queryKey, exact: true });
      return fetchChatMessages(conversation.id, { before, markRead: true });
    },
    onSuccess: (page) => {
      if (useAppStore.getState().auth.accessToken !== accessToken) return;
      queryClient.setQueryData<ChatMessagePage>(queryKey, (current) =>
        current && { ...page, messages: mergeChatMessages(current.messages, page.messages) });
      refreshUnread();
    },
  });
  const messages = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const markRead = acknowledge.current && active && bottom.current && (AppState.currentState ?? "active") === "active";
      acknowledge.current = false;
      const page = await fetchChatMessages(conversation.id, { markRead, signal });
      const current = queryClient.getQueryData<ChatMessagePage>(queryKey);
      if (markRead) setLastSeenId(page.messages.at(-1)?.id);
      if (markRead || current?.unread_count !== page.unread_count) refreshUnread();
      return refreshChatPage(current, page);
    },
    enabled: active && !earlier.isPending,
    refetchInterval: 5000, staleTime: 0,
  });
  const items = messages.data?.messages;
  const memberCount = messages.data?.member_count;
  const unreadCount = messages.data?.unread_count ?? 0;
  const newestId = items?.at(-1)?.id;
  const refetch = messages.refetch;
  useEffect(() => {
    if (memberCount !== undefined) onMemberCount(conversation.id, memberCount);
  }, [conversation.id, memberCount, onMemberCount]);
  useEffect(() => {
    if (active && atBottom && unreadCount > 0 && newestId && newestId !== lastSeenId && !earlier.isPending) {
      acknowledge.current = true;
      void refetch({ cancelRefetch: false });
    }
  }, [active, atBottom, earlier.isPending, lastSeenId, newestId, refetch, unreadCount]);
  useEffect(() => {
    if (!lastSentId || lastSentId === lastScrolledTo.current || !items?.some((item) => item.id === lastSentId)) return;
    const frame = requestAnimationFrame(() => {
      lastScrolledTo.current = lastSentId;
      void thread.current?.scrollToEnd({ animated: false });
    });
    return () => cancelAnimationFrame(frame);
  }, [items, lastSentId]);

  const openLocation = async (latitude: number, longitude: number) => {
    const url = chatLocationUrl(latitude, longitude);
    if (!url) {
      toast.show("This location is unavailable.", "error");
      return;
    }
    try {
      await Linking.openURL(url);
    } catch {
      toast.show("Unable to open the shared location.", "error");
    }
  };
  const firstMessage = items?.[0];
  const header = (
    <View style={styles.threadHeader}>
      {messages.isPending && <Text style={styles.empty}>Loading messages…</Text>}
      {messages.isRefetchError && <RefreshNote>Could not refresh messages.</RefreshNote>}
      {messages.isLoadingError && (
        <View>
          <Text accessibilityRole="alert" style={styles.issue}>Unable to load messages. {messages.error.message}</Text>
          <AppButton title="Retry" variant="secondary" disabled={earlier.isPending} onPress={() => messages.refetch()} />
        </View>
      )}
      {messages.data && !firstMessage && (
        <View style={styles.welcome}>
          <MessageCircle size={34} color={palette.primary} />
          <Text style={styles.welcomeTitle}>Start the conversation</Text>
          <Text style={styles.welcomeText}>Share practical advice, farm photos, and locations with fellow farmers.</Text>
        </View>
      )}
      {messages.data?.has_more && firstMessage && (
        <View>
          {earlier.isError && <Text accessibilityRole="alert" style={styles.issue}>Unable to load earlier messages. {earlier.error.message}</Text>}
          <AppButton title={earlier.isError ? "Retry loading earlier messages" : "Load earlier"} variant="secondary" loading={earlier.isPending}
            onPress={() => earlier.mutate(firstMessage.id)} />
        </View>
      )}
    </View>
  );

  if (!items?.length) return <ScrollView style={styles.thread} contentContainerStyle={styles.messages} keyboardShouldPersistTaps="handled">{header}</ScrollView>;

  return (
    <View style={styles.thread}>
      <FlashList
        ref={thread}
        style={styles.thread}
        overrideProps={Platform.OS === "web" ? { style: disableBrowserScrollAnchoring } : undefined}
        contentContainerStyle={styles.threadPadding}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        data={items}
        keyExtractor={messageKey}
        initialScrollIndex={items.length - 1}
        onLoad={() => { void thread.current?.scrollToEnd({ animated: false }); }}
        onLayout={({ nativeEvent }) => updateBottom({ viewport: nativeEvent.layout.height })}
        onContentSizeChange={(_, height) => updateBottom({ content: height })}
        onScroll={({ nativeEvent }) => updateBottom({ offset: nativeEvent.contentOffset.y,
          viewport: nativeEvent.layoutMeasurement.height, content: nativeEvent.contentSize.height })}
        scrollEventThrottle={16}
        maintainVisibleContentPosition={atBottom ? threadScrollPosition : undefined}
        ListHeaderComponent={messages.isRefetchError || messages.data?.has_more ? header : undefined}
        ListHeaderComponentStyle={styles.threadHeaderSpacing}
        ItemSeparatorComponent={MessageSeparator}
        renderItem={({ item: message }) => {
          const mine = message.sender_id === userId;
          const location = message.location;
          return (
            <View style={[styles.messageRow, mine ? styles.mineRow : styles.theirRow]}>
              <View style={[styles.bubble, mine ? styles.mineBubble : styles.theirBubble]}>
                {!mine && conversation.kind === "group" && <Text style={styles.senderName}>{message.sender_name}</Text>}
                {message.text && <Text style={styles.messageText}>{message.text}</Text>}
                {message.media && <Image source={backendImageUrl(message.media.url)} style={styles.media} contentFit="cover"
                  recyclingKey={message.id} loading="lazy" cachePolicy="none" accessible accessibilityLabel="Shared photo" />}
                {location && (
                  <Pressable style={styles.locationCard} accessibilityRole="link" accessibilityLabel={location.label || "Open shared location"}
                    onPress={() => openLocation(location.latitude, location.longitude)}>
                    <MapPin size={19} color={palette.primary} />
                    <View>
                      <Text style={styles.locationTitle}>{location.label || "Shared location"}</Text>
                      <Text style={styles.locationMeta}>{location.latitude.toFixed(5)}, {location.longitude.toFixed(5)}</Text>
                    </View>
                  </Pressable>
                )}
                <View style={styles.timeRow}><Text style={styles.time}>{time(message.created_at)}</Text>{mine && <Check size={13} color="#1A73E8" />}</View>
              </View>
            </View>
          );
        }}
      />
      {!atBottom && unreadCount > 0 && newestId !== lastSeenId && (
        <View style={styles.newMessages}>
          <AppButton title="New messages" onPress={() => { void thread.current?.scrollToEnd({ animated: false }); }} />
        </View>
      )}
    </View>
  );
}

function MessageSeparator() {
  return <View style={styles.messageSeparator} />;
}

type NewConversationProps = {
  visible: boolean;
  groupMode: boolean;
  setGroupMode: (value: boolean) => void;
  groupName: string;
  setGroupName: (value: string) => void;
  farmers: ChatFarmer[];
  selectedIds: string[];
  onToggle: (id: string) => void;
  onClose: () => void;
  onCreate: () => void;
  busy: boolean;
  loading: boolean;
  error?: string;
  refreshError: boolean;
  onRetry: () => void;
  createError?: string;
};

function NewConversationModal({
  visible, groupMode, setGroupMode, groupName, setGroupName, farmers, selectedIds, onToggle, onClose, onCreate, busy, loading, error,
  refreshError, onRetry, createError,
}: NewConversationProps) {
  const valid = groupMode ? groupName.trim().length >= 2 && selectedIds.length > 0 && selectedIds.length <= 99 : selectedIds.length === 1;
  const close = () => { if (!busy) onClose(); };
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={close}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.modalShade}>
        <View style={styles.modal}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>{groupMode ? "New farmer group" : "New private chat"}</Text>
            <Pressable style={styles.modalClose} onPress={close} aria-disabled={busy} disabled={busy} accessibilityRole="button" accessibilityLabel="Close new conversation">
              <X size={22} color={palette.text} />
            </Pressable>
          </View>
          <View style={styles.mode} accessibilityRole="radiogroup">
            <Pressable accessibilityRole="radio" aria-checked={!groupMode} aria-disabled={busy} disabled={busy}
              onPress={() => setGroupMode(false)} style={[styles.modeTab, !groupMode && styles.modeActive]}>
              <Text style={[styles.modeText, !groupMode && styles.modeTextActive]}>Private</Text>
            </Pressable>
            <Pressable accessibilityRole="radio" aria-checked={groupMode} aria-disabled={busy} disabled={busy}
              onPress={() => setGroupMode(true)} style={[styles.modeTab, groupMode && styles.modeActive]}>
              <Text style={[styles.modeText, groupMode && styles.modeTextActive]}>Group</Text>
            </Pressable>
          </View>
          {groupMode && <TextInput value={groupName} onChangeText={setGroupName} accessibilityLabel="Group name"
            placeholder="Group name" style={styles.groupInput} editable={!busy} maxLength={80} />}
          <Text style={styles.pickTitle}>{groupMode ? "Add farmers" : "Choose a farmer"}</Text>
          {refreshError && <RefreshNote>Could not refresh farmers.</RefreshNote>}
          {loading ? <Text style={styles.empty}>Loading farmers…</Text> : error ? (
            <View>
              <Text accessibilityRole="alert" style={styles.issue}>Unable to load farmers. {error}</Text>
              <AppButton title="Retry" variant="secondary" onPress={onRetry} />
            </View>
          ) : farmers.length === 0 ? <Text style={styles.empty}>No other farmers are available.</Text> : (
            <ScrollView style={styles.farmerList} keyboardShouldPersistTaps="handled">
              {farmers.map((farmer) => {
                const checked = selectedIds.includes(farmer.id);
                return (
                  <Pressable key={farmer.id} style={styles.farmer} accessibilityRole="checkbox" aria-checked={checked} aria-disabled={busy} disabled={busy}
                    onPress={() => onToggle(farmer.id)}>
                    <View style={styles.smallAvatar}><Text style={styles.smallAvatarText}>{initials(farmer.name)}</Text></View>
                    <View style={{ flex: 1 }}><Text style={styles.farmerName}>{farmer.name}</Text></View>
                    <View style={[styles.checkbox, checked && styles.checkboxOn]}>{checked && <Check size={15} color="#fff" />}</View>
                  </Pressable>
                );
              })}
            </ScrollView>
          )}
          {createError && <Text accessibilityRole="alert" style={styles.issue}>{createError}</Text>}
          <AppButton title={groupMode ? "Create group" : "Start chat"} onPress={onCreate} loading={busy} disabled={!valid || loading || !!error} />
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  thread: { flex: 1 },
  newMessages: { position: "absolute", bottom: 8, alignSelf: "center" },
  threadPadding: { paddingVertical: 8 },
  threadHeader: { gap: 7 },
  threadHeaderSpacing: { paddingBottom: 7 },
  messageSeparator: { height: 7 },
  issue: { color: palette.danger, textAlign: "center", padding: 8 },
  failureActions: { flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "center" },
  modalClose: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  listHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" }, pageTitle: { fontSize: 25, fontWeight: "900", color: palette.text }, pageSubtitle: { color: palette.muted, fontWeight: "600", marginTop: 3 }, newButton: { width: 46, height: 46, borderRadius: 16, backgroundColor: palette.primary, alignItems: "center", justifyContent: "center" }, conversation: { flexDirection: "row", gap: 12, alignItems: "center", paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: "#E7EEE4" }, avatar: { width: 48, height: 48, borderRadius: 18, backgroundColor: palette.primary, alignItems: "center", justifyContent: "center" }, avatarText: { color: "#fff", fontWeight: "900" }, conversationBody: { flex: 1, gap: 5 }, conversationTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }, conversationName: { color: palette.text, fontSize: 16, fontWeight: "700", flex: 1 }, preview: { color: palette.muted, flex: 1, fontSize: 13 }, previewTime: { color: palette.muted, fontSize: 11 }, bold: { fontWeight: "900", color: palette.text }, count: { minWidth: 20, height: 20, paddingHorizontal: 5, borderRadius: 10, backgroundColor: palette.primary, alignItems: "center", justifyContent: "center" }, countText: { fontSize: 10, color: "#fff", fontWeight: "900" }, empty: { color: palette.muted, textAlign: "center", padding: 28 }, emptyState: { alignItems: "center", gap: 10, paddingHorizontal: 30, paddingVertical: 48 }, emptyIcon: { width: 70, height: 70, borderRadius: 26, backgroundColor: palette.lightGreen, alignItems: "center", justifyContent: "center" }, emptyTitle: { fontSize: 18, color: palette.text, fontWeight: "900", marginTop: 5 }, emptyText: { textAlign: "center", color: palette.muted, lineHeight: 20, marginBottom: 10 }, chatHeader: { flexDirection: "row", alignItems: "center", gap: 10, paddingBottom: 8 }, closeButton: { width: 44, height: 44, alignItems: "center", justifyContent: "center", borderRadius: 14, backgroundColor: "#fff", borderWidth: 1, borderColor: palette.border }, headerTitle: { flex: 1 }, chatTitle: { color: palette.text, fontSize: 17, fontWeight: "900" }, memberText: { color: palette.muted, fontSize: 12, marginTop: 1 }, messages: { paddingVertical: 8, gap: 7, flexGrow: 1 }, messageRow: { flexDirection: "row" }, mineRow: { justifyContent: "flex-end" }, theirRow: { justifyContent: "flex-start" }, bubble: { maxWidth: "82%", padding: 10, borderRadius: 16, gap: 5 }, mineBubble: { backgroundColor: "#DDF3D5", borderBottomRightRadius: 4 }, theirBubble: { backgroundColor: "#fff", borderBottomLeftRadius: 4, borderWidth: 1, borderColor: "#E2EBDE" }, senderName: { color: palette.primary, fontSize: 12, fontWeight: "900" }, messageText: { color: palette.text, fontSize: 15, lineHeight: 20 }, media: { width: 220, height: 180, borderRadius: 11, backgroundColor: "#EAF2E7" }, timeRow: { flexDirection: "row", justifyContent: "flex-end", gap: 4, alignItems: "center" }, time: { color: palette.muted, fontSize: 10 }, locationCard: { minHeight: 44, flexDirection: "row", gap: 8, alignItems: "center", backgroundColor: "rgba(255,255,255,0.55)", padding: 8, borderRadius: 10 }, locationTitle: { color: palette.text, fontSize: 13, fontWeight: "800" }, locationMeta: { color: palette.muted, fontSize: 10, marginTop: 2 }, welcome: { alignItems: "center", gap: 9, paddingHorizontal: 38, paddingTop: 100 }, welcomeTitle: { fontSize: 18, fontWeight: "900", color: palette.text }, welcomeText: { textAlign: "center", lineHeight: 20, color: palette.muted }, composer: { flexDirection: "row", alignItems: "center", gap: 7, backgroundColor: "#fff", borderWidth: 1, borderColor: palette.border, borderRadius: 20, padding: 7 }, attach: { width: 44, height: 44, justifyContent: "center", alignItems: "center" }, messageInput: { flex: 1, color: palette.text, maxHeight: 95, paddingVertical: 5 }, send: { width: 44, height: 44, borderRadius: 14, backgroundColor: palette.primary, alignItems: "center", justifyContent: "center" }, disabled: { opacity: 0.5 }, modalShade: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(20,35,18,.42)" }, modal: { maxHeight: "82%", backgroundColor: "#fff", borderTopLeftRadius: 28, borderTopRightRadius: 28, padding: 20, gap: 14 }, modalHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" }, modalTitle: { fontSize: 20, color: palette.text, fontWeight: "900" }, mode: { flexDirection: "row", backgroundColor: "#EEF4EB", borderRadius: 12, padding: 3 }, modeTab: { minHeight: 44, justifyContent: "center", flex: 1, padding: 9, alignItems: "center", borderRadius: 9 }, modeActive: { backgroundColor: palette.primary }, modeText: { color: palette.muted, fontWeight: "800" }, modeTextActive: { color: "#fff" }, groupInput: { borderWidth: 1, borderColor: palette.border, borderRadius: 13, padding: 12, color: palette.text }, pickTitle: { fontWeight: "900", color: palette.text }, farmerList: { maxHeight: 280 }, farmer: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: "#EEF3EC" }, smallAvatar: { width: 38, height: 38, borderRadius: 14, backgroundColor: palette.lightGreen, alignItems: "center", justifyContent: "center" }, smallAvatarText: { color: palette.primary, fontWeight: "900" }, farmerName: { color: palette.text, fontWeight: "800" }, checkbox: { width: 23, height: 23, borderRadius: 8, borderWidth: 1.5, borderColor: palette.border, alignItems: "center", justifyContent: "center" }, checkboxOn: { backgroundColor: palette.primary, borderColor: palette.primary },
});
