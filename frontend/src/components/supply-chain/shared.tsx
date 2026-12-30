import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useIsFocused } from "expo-router";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";

import { AppButton, Card, RefreshNote, SectionHeader } from "@/components/ui";
import { useToast } from "@/components/toast";
import { changeOrderStatus, getOrders, type OrderStatus } from "@/services/api/supplyChain";
import { useAppStore } from "@/store/appStore";
import { palette } from "@/theme/agriculture";
import { confirmAction } from "@/utils/confirm";
import { formatDateTime, formatPrice, formatQuantity, orderActions, orderStatusLabels } from "./logic";

export const supplyQuery = (userId: string) => ["supply-chain", userId];
export const notificationsKey = (userId: string, page = 1) => [...supplyQuery(userId), "notifications", page];
export const supplyStyles = StyleSheet.create({
  card: { gap: 12 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" },
  info: { color: palette.muted, lineHeight: 21 },
  strong: { color: palette.text, fontWeight: "800", fontSize: 16 },
  error: { color: palette.danger },
  image: { width: "100%", height: 220, borderRadius: 14, backgroundColor: palette.lightGreen },
});

export function ChoiceRow<T extends string>({ value, options, onChange }: {
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <View style={supplyStyles.row} accessibilityRole="radiogroup">
      {options.map((option) => (
        <AppButton key={option.value} title={option.label} variant={value === option.value ? "primary" : "secondary"} checked={value === option.value}
          onPress={() => onChange(option.value)} />
      ))}
    </View>
  );
}

export function LoadState({ loading, hasData, error, retry, children }: {
  loading: boolean; hasData: boolean; error: Error | null; retry: () => void; children: ReactNode;
}) {
  if (loading && !hasData) return <ActivityIndicator color={palette.primary} accessibilityLabel="Loading" />;
  if (error && !hasData) {
    return (
      <Card style={supplyStyles.card}>
        <Text accessibilityRole="alert" style={supplyStyles.error}>{error.message}</Text>
        <AppButton title="Retry" variant="secondary" onPress={retry} />
      </Card>
    );
  }
  return <>{error && <RefreshNote>Could not refresh. Showing the last loaded data.</RefreshNote>}{children}</>;
}

export function PageControls({ page, more, setPage }: { page: number; more?: boolean; setPage: (page: number) => void }) {
  if (page === 1 && !more) return null;
  return (
    <View style={supplyStyles.row}>
      {page > 1 && <AppButton title="Previous page" variant="secondary" onPress={() => setPage(page - 1)} />}
      <Text style={supplyStyles.info}>Page {page}</Text>
      {more && <AppButton title="Next page" variant="secondary" onPress={() => setPage(page + 1)} />}
    </View>
  );
}

export function OrderList({ farmer, history }: { farmer: boolean; history: boolean }) {
  const userId = useAppStore((state) => state.auth.userId);
  const focused = useIsFocused();
  const [page, setPage] = useState(1);
  const queryClient = useQueryClient();
  const toast = useToast();
  const orders = useQuery({
    queryKey: [...supplyQuery(userId), "orders", history, page],
    queryFn: () => getOrders(history, page),
    refetchInterval: focused && !history ? 20_000 : false,
  });
  const change = useMutation({
    mutationFn: async ({ id, status, label }: { id: string; status: OrderStatus; label: string }) => {
      if (status === "Rejected" || status === "Cancelled") {
        const confirmed = await confirmAction({
          title: `${label}?`,
          message: "The other party will be notified of the order change.",
          confirmLabel: label,
        });
        if (!confirmed) return;
      }
      return changeOrderStatus(id, status);
    },
    onSuccess: (order) => {
      if (order) toast.show(`Order status: ${orderStatusLabels[order.status]}.`, "success");
    },
    onError: (error) => toast.show(error.message, "error"),
    onSettled: () => queryClient.invalidateQueries({ queryKey: supplyQuery(userId) }),
  });

  return (
    <>
      <SectionHeader title={history ? (farmer ? "Sales and order history" : "Purchase history") : (farmer ? "Incoming orders" : "Track orders")} />
      <LoadState loading={orders.isPending} hasData={orders.data !== undefined} error={orders.error} retry={() => orders.refetch()}>
        <AppButton title="Refresh orders" variant="secondary" loading={orders.isFetching} onPress={() => orders.refetch()} />
        {orders.data?.items.length === 0 && <Text style={supplyStyles.info}>{history ? "No finished orders yet." : "No active orders."}</Text>}
        {orders.data?.items.map((order) => {
          const person = farmer ? order.buyer : order.farmer;
          const actions = orderActions(order.status, farmer);
          return (
            <Card key={order.id} style={supplyStyles.card}>
              <SectionHeader title={`${order.crop_name} · ${order.variety}`} caption={`Order ${order.id}`} />
              <Text style={supplyStyles.strong}>{orderStatusLabels[order.status]} · {formatPrice(order.total_price)}</Text>
              <Text style={supplyStyles.info}>
                {formatQuantity(order.quantity)} {order.unit} × {formatPrice(order.unit_price)} · {order.location}
              </Text>
              <Text style={supplyStyles.info}>
                {farmer ? "Buyer" : "Farmer"} · {[person.name, person.phone, person.location].filter(Boolean).join(" · ") || "Contact details unavailable"}
              </Text>
              {farmer && <Text style={supplyStyles.info}>Delivery address · {order.delivery_address}</Text>}
              {order.history.map((event) => (
                <Text key={event.status} style={supplyStyles.info}>
                  {orderStatusLabels[event.status]} · {formatDateTime(event.at)}
                </Text>
              ))}
              <View style={supplyStyles.row}>
                {actions.map((action) => (
                  <AppButton key={action.status} title={action.label} variant="secondary" loading={change.isPending}
                    onPress={() => change.mutate({ id: order.id, status: action.status, label: action.label })} />
                ))}
              </View>
            </Card>
          );
        })}
        <PageControls page={page} more={orders.data?.has_more} setPage={setPage} />
      </LoadState>
    </>
  );
}
