import React, { useEffect, useMemo, useState } from "react";
import { router, useIsFocused } from "expo-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, BellRing, Sprout } from "lucide-react-native";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { AppScreen } from "@/components/screen";
import { AppButton, Card } from "@/components/ui";
import { formatDateTime } from "@/components/supply-chain/logic";
import { LoadState, notificationsKey, PageControls, supplyStyles, supplyQuery } from "@/components/supply-chain/shared";
import { useToast } from "@/components/toast";
import { confirmAction } from "@/utils/confirm";
import { useAppStore } from "@/store/appStore";
import { clearOrderNotifications, getOrderNotifications, markOrderNotificationsRead, type OrderNotification } from "@/services/api/supplyChain";
import { palette } from "@/theme/agriculture";

export function NotificationsScreen() {
  const role = useAppStore((state) => state.auth.role);
  const notifications = useAppStore((state) => state.notifications);
  const userId = useAppStore((state) => state.auth.userId);
  const markNotificationsRead = useAppStore((state) => state.markNotificationsRead);
  const clearNotifications = useAppStore((state) => state.clearNotifications);
  const [page, setPage] = useState(1);
  const focused = useIsFocused();
  const queryClient = useQueryClient();
  const toast = useToast();
  const queryKey = notificationsKey(userId, page);
  const notificationsPrefix = [...supplyQuery(userId), "notifications"];
  const orderNotifications = useQuery({ queryKey, queryFn: () => getOrderNotifications(page), enabled: focused });
  const { mutate: markOrdersRead, error: markError, variables: markedPage, isPending: marking } = useMutation({
    mutationFn: ({ ids }: { page: number; ids: string[] }) => markOrderNotificationsRead(ids),
    onSuccess: (_, { ids }) => {
      const readIds = new Set(ids);
      queryClient.setQueriesData<{ items: OrderNotification[]; has_more: boolean }>({ queryKey: notificationsPrefix }, (current) => current && ({
        ...current,
        items: current.items.map((notification) => readIds.has(notification.id) ? { ...notification, read: true } : notification),
      }));
    },
  });
  const clearAll = useMutation({
    mutationFn: async () => {
      const confirmed = await confirmAction({
        title: "Clear all notifications?",
        message: "Farm and order notifications will be deleted.",
        confirmLabel: "Clear all",
      });
      if (!confirmed) return false;
      await queryClient.cancelQueries({ queryKey: notificationsPrefix });
      await clearOrderNotifications();
      return true;
    },
    onSuccess: (cleared) => {
      if (!cleared) return;
      clearNotifications();
      setPage(1);
      queryClient.setQueriesData({ queryKey: notificationsPrefix }, { items: [], has_more: false });
      void queryClient.invalidateQueries({ queryKey: notificationsPrefix });
    },
    onError: (error) => toast.show(error.message, "error"),
  });

  const hasUnreadLocalNotifications = notifications.some((notification) => !notification.read);
  useEffect(() => {
    if (focused && page === 1 && orderNotifications.isSuccess && hasUnreadLocalNotifications) markNotificationsRead();
  }, [focused, hasUnreadLocalNotifications, markNotificationsRead, orderNotifications.isSuccess, page]);
  const shownUnreadIds = useMemo(() =>
    orderNotifications.isSuccess ? orderNotifications.data.items.filter((item) => !item.read).map((item) => item.id) : [],
  [orderNotifications.data, orderNotifications.isSuccess]);
  useEffect(() => {
    if (focused && shownUnreadIds.length) markOrdersRead({ page, ids: shownUnreadIds });
  }, [focused, markOrdersRead, page, shownUnreadIds]);

  const allNotifications = [
    ...orderNotifications.data?.items.map((notification) => ({
      id: `order-${notification.id}`, title: notification.title, message: notification.message, createdAt: notification.created_at,
    })) ?? [],
    ...(page === 1 ? notifications : []),
  ].sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt));

  return (
    <AppScreen navigation={role === "buyer" ? "buyer" : "farmer"}>
      <View style={styles.header}>
        <Pressable style={styles.backButton} onPress={() => router.back()} accessibilityRole="button" accessibilityLabel="Back">
          <ArrowLeft size={20} color={palette.text} />
        </Pressable>
        <View style={styles.headerCopy}>
          <Text style={styles.title}>Notifications</Text>
          <Text style={styles.subtitle}>Farm and order updates</Text>
        </View>
        {(allNotifications.length > 0 || page > 1) && <AppButton title="Clear all" variant="ghost" loading={clearAll.isPending} onPress={() => clearAll.mutate()} />}
      </View>
      <LoadState loading={orderNotifications.isPending} error={orderNotifications.error} retry={() => orderNotifications.refetch()}>
        {markError && markedPage?.page === page && shownUnreadIds.length > 0 && (
          <Card style={supplyStyles.card}>
            <Text accessibilityRole="alert" style={supplyStyles.error}>Unable to mark notifications as read. {markError.message}</Text>
            <AppButton title="Retry marking as read" variant="secondary" loading={marking}
              onPress={() => markOrdersRead({ page, ids: shownUnreadIds })} />
          </Card>
        )}
        {allNotifications.length ? allNotifications.map((notification) => (
          <Card key={notification.id} style={styles.notification}>
            <View style={styles.icon}><BellRing size={19} color={palette.primary} /></View>
            <View style={styles.copy}>
              <Text style={styles.notificationTitle}>{notification.title}</Text>
              <Text style={styles.message}>{notification.message}</Text>
              <Text style={styles.message}>{formatDateTime(notification.createdAt)}</Text>
            </View>
          </Card>
        )) : (
          <Card style={styles.empty}>
            <Sprout size={30} color={palette.primary} />
            <Text style={styles.emptyTitle}>{page === 1 ? "No notifications yet" : "No notifications on this page"}</Text>
            {page === 1 && <Text style={styles.message}>Order and farm updates will appear here.</Text>}
          </Card>
        )}
      </LoadState>
      <PageControls page={page} more={orderNotifications.data?.has_more} setPage={setPage} />
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", gap: 12 },
  headerCopy: { flex: 1 },
  backButton: { width: 44, height: 44, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: "#FFFFFF" },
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
