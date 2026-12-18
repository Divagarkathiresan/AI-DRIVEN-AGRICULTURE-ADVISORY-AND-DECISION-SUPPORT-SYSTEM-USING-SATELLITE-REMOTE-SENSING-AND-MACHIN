import React, { useEffect, useMemo } from "react";
import { router } from "expo-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, BellRing, Sprout } from "lucide-react-native";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { AppScreen } from "@/components/screen";
import { AppButton, Card } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { clearOrderNotifications, getOrderNotifications, markOrderNotificationsRead } from "@/services/api/supplyChain";
import { palette } from "@/theme/agriculture";

export function NotificationsScreen() {
  const role = useAppStore((state) => state.auth.role);
  const notifications = useAppStore((state) => state.notifications);
  const userId = useAppStore((state) => state.auth.userId);
  const markNotificationsRead = useAppStore((state) => state.markNotificationsRead);
  const clearNotifications = useAppStore((state) => state.clearNotifications);
  const queryClient = useQueryClient();
  const orderNotifications = useQuery({ queryKey: ["supply-chain", userId, "notifications"], queryFn: () => getOrderNotifications() });
  const { mutate: markOrdersRead } = useMutation({
    mutationFn: markOrderNotificationsRead,
    onSuccess: () => {
      queryClient.setQueryData<{ items: { read: boolean }[]; has_more: boolean }>(["supply-chain", userId, "notifications"], (current) => current && ({
        ...current,
        items: current.items.map((notification) => ({ ...notification, read: true })),
      }));
    },
  });
  const clearAll = useMutation({
    mutationFn: clearOrderNotifications,
    onSuccess: () => {
      clearNotifications();
      queryClient.setQueryData(["supply-chain", userId, "notifications"], { items: [], has_more: false });
    },
  });

  useEffect(() => {
    markNotificationsRead();
  }, [markNotificationsRead]);
  useEffect(() => {
    if (orderNotifications.data?.items.some((notification) => !notification.read)) markOrdersRead();
  }, [orderNotifications.data, markOrdersRead]);
  const allNotifications = useMemo(() => [
    ...orderNotifications.data?.items.map((notification) => ({
      id: `order-${notification.id}`, title: notification.title, message: notification.message, createdAt: notification.created_at,
    })) ?? [],
    ...notifications.map((notification) => ({
      id: notification.id, title: notification.title, message: notification.message, createdAt: notification.createdAt,
    })),
  ].sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt)), [notifications, orderNotifications.data]);

  return (
    <AppScreen navigation={role === "buyer" ? "buyer" : "farmer"}>
      <View style={styles.header}>
        <Pressable style={styles.backButton} onPress={() => router.back()} accessibilityLabel="Back">
          <ArrowLeft size={20} color={palette.text} />
        </Pressable>
        <View style={styles.headerCopy}>
          <Text style={styles.title}>Notifications</Text>
          <Text style={styles.subtitle}>Farm and order updates</Text>
        </View>
        {allNotifications.length > 0 && <AppButton title="Clear all" variant="ghost" loading={clearAll.isPending} onPress={() => clearAll.mutate()} />}
      </View>
      {allNotifications.length ? allNotifications.map((notification) => (
        <Card key={notification.id} style={styles.notification}>
          <View style={styles.icon}><BellRing size={19} color={palette.primary} /></View>
          <View style={styles.copy}>
            <Text style={styles.notificationTitle}>{notification.title}</Text>
            <Text style={styles.message}>{notification.message}</Text>
          </View>
        </Card>
      )) : (
        <Card style={styles.empty}>
          <Sprout size={30} color={palette.primary} />
          <Text style={styles.emptyTitle}>No notifications yet</Text>
          <Text style={styles.message}>Order and farm updates will appear here.</Text>
        </Card>
      )}
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", gap: 12 },
  headerCopy: { flex: 1 },
  backButton: { width: 42, height: 42, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: "#FFFFFF" },
  title: { color: palette.text, fontSize: 24, fontWeight: "900" },
  subtitle: { color: palette.muted, fontWeight: "700", marginTop: 2 },
  notification: { flexDirection: "row", gap: 12, alignItems: "flex-start" },
  icon: { width: 40, height: 40, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: palette.lightGreen },
  copy: { flex: 1, gap: 4 },
  notificationTitle: { color: palette.text, fontSize: 15, fontWeight: "900" },
  message: { color: palette.muted, fontSize: 13, fontWeight: "600", lineHeight: 19 },
  empty: { alignItems: "center", gap: 10, paddingVertical: 34 },
  emptyTitle: { color: palette.text, fontSize: 17, fontWeight: "900" },
});
