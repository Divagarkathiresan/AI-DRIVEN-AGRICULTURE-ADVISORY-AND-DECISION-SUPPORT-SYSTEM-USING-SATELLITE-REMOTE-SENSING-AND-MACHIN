import React, { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Search, UserRound, UserRoundPlus } from "lucide-react-native";
import { ApiError, apiClient } from "@/services/api/client";
import { palette } from "@/theme/agriculture";
import { AppButton, RefreshNote } from "@/components/ui";
import { useAppStore } from "@/store/appStore";

type Recommendation = { id: string; name: string; location: string; distance_band: "Within 25 km" | "Within 50 km" | "Within 100 km" | "More than 100 km" | null; crops: string[]; farming_method: string | null; experience: number | string | null; score: number | null; same_crop: boolean; reason: string; connection_status: "connect" | "requested" | "accept" | "connected" };
const filters = ["For You", "Nearby", "Same Crop", "Experienced"] as const;

export function DiscoverFarmers({ onMessage, opening }: { onMessage: (id: string) => void; opening: boolean }) {
  const userId = useAppStore((state) => state.auth.userId);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);
  const [filter, setFilter] = useState<typeof filters[number]>("For You");
  const recommendations = useQuery({ queryKey: ["farmer-recommendations", userId, query], queryFn: async () => (await apiClient.get<{ farmers: Recommendation[] }>("/farmer-connect/recommendations", { params: { q: query } })).data.farmers });
  const items = (recommendations.data || []).filter((farmer) => filter === "Nearby" ? farmer.distance_band === "Within 25 km" : filter === "Same Crop" ? farmer.same_crop : filter === "Experienced" ? Number(farmer.experience) > 0 : true);
  return <View style={styles.container}>
    <Text style={styles.title}>Discover Farmers</Text>
    <View style={styles.search}><Search size={19} color={palette.muted} /><TextInput style={styles.input} value={search} onChangeText={setSearch} maxLength={100} placeholder="Search by name, crop or location" placeholderTextColor={palette.muted} /></View>
    <ScrollView horizontal accessibilityRole="radiogroup" keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters}>{filters.map((item) => <Pressable key={item} accessibilityRole="radio" aria-checked={filter === item} onPress={() => setFilter(item)} style={[styles.filter, filter === item && styles.active]}><Text style={[styles.filterText, filter === item && styles.activeText]}>{item}</Text></Pressable>)}</ScrollView>
    <Text style={styles.section}>Suggested Farmers</Text>
    {recommendations.isRefetchError && <RefreshNote>Could not refresh suggestions.</RefreshNote>}
    {recommendations.isPending ? <Text style={styles.note}>Finding farmers…</Text> : recommendations.isLoadingError ? <View><Text accessibilityRole="alert" style={styles.note}>Could not load suggestions. {recommendations.error.message}</Text><AppButton title="Retry" variant="secondary" onPress={() => recommendations.refetch()} /></View> : items.length === 0 ? <Text style={styles.note}>No farmers found for this filter.</Text> : items.map((farmer) => <View key={farmer.id} style={styles.card}>
      <View style={styles.row}><View style={styles.avatar}><UserRound size={23} color={palette.primary} /></View><View style={styles.details}>
        <Text style={styles.name}>{farmer.name}</Text>
        <Text style={styles.meta}>{[farmer.location, farmer.distance_band].filter(Boolean).join(" · ") || "Location unavailable"}</Text>
        <Text style={styles.info}>{[farmer.crops.join(", "), farmer.farming_method, farmer.experience ? `${farmer.experience} years experience` : ""].filter(Boolean).join(" · ") || "Farm details unavailable"}</Text>
        <Text style={styles.match}>{farmer.score === null ? "Match unavailable" : `${farmer.score}% match`} · {farmer.reason}</Text>
        <ConnectionButton farmer={farmer} userId={userId} onMessage={onMessage} opening={opening} />
      </View></View>
    </View>)}
  </View>;
}

const connectionLabels: Record<Recommendation["connection_status"], string> = {
  connect: "Connect",
  requested: "Request sent",
  accept: "Accept request",
  connected: "Message",
};

function ConnectionButton({ farmer, userId, onMessage, opening }: {
  farmer: Recommendation; userId: string; onMessage: (id: string) => void; opening: boolean;
}) {
  const queryClient = useQueryClient();
  const queryKey = ["farmer-recommendations", userId];
  const status = farmer.connection_status;
  const connect = useMutation({
    mutationFn: async () => {
      const route = `/farmer-connect/requests/${farmer.id}${status === "accept" ? "/accept" : ""}`;
      return (await apiClient.post<{ status: "requested" | "connected" }>(route)).data;
    },
    onSuccess: (result) => {
      queryClient.setQueriesData<Recommendation[]>({ queryKey }, (items) =>
        items?.map((item) => item.id === farmer.id ? { ...item, connection_status: result.status } : item));
    },
    onError: async (error) => {
      const code = error instanceof ApiError ? error.status : undefined;
      if (code === 409 || code === 404) await queryClient.invalidateQueries({ queryKey });
    },
  });
  const busy = connect.isPending || (status === "connected" && opening);
  const label = busy ? (status === "connected" ? "Opening…" : "Sending…") : connectionLabels[status];
  return (
    <>
      {status === "connected" && <Text style={styles.info}>Connected</Text>}
      <Pressable accessibilityRole="button" accessibilityLabel={`${label} · ${farmer.name}`}
        aria-busy={busy} aria-disabled={busy || status === "requested"} disabled={busy || status === "requested"} style={styles.button}
        onPress={() => status === "connected" ? onMessage(farmer.id) : connect.mutate()}>
        <UserRoundPlus size={17} color={palette.primary} />
        <Text style={styles.buttonText}>{label}</Text>
      </Pressable>
      {connect.isError && (status === "connect" || status === "accept") && (
        <Text accessibilityRole="alert" style={styles.error}>{connect.error.message}</Text>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  container: { gap: 14 }, title: { fontSize: 25, fontWeight: "900", color: palette.text }, search: { flexDirection: "row", gap: 9, alignItems: "center", backgroundColor: "#fff", borderWidth: 1, borderColor: palette.border, borderRadius: 16, paddingHorizontal: 14 }, input: { flex: 1, minHeight: 48, color: palette.text }, filters: { gap: 8 }, filter: { minHeight: 44, justifyContent: "center", borderRadius: 20, paddingVertical: 9, paddingHorizontal: 14, backgroundColor: "#EDF4EA" }, active: { backgroundColor: palette.primary }, filterText: { color: palette.text, fontWeight: "700" }, activeText: { color: "#fff" }, section: { color: palette.text, fontWeight: "900", fontSize: 19, marginTop: 5 }, note: { color: palette.muted, paddingVertical: 16 }, card: { padding: 15, backgroundColor: "#fff", borderWidth: 1, borderColor: palette.border, borderRadius: 18 }, row: { flexDirection: "row", gap: 12 }, avatar: { width: 45, height: 45, borderRadius: 16, backgroundColor: palette.lightGreen, alignItems: "center", justifyContent: "center" }, details: { flex: 1, gap: 7 }, name: { color: palette.text, fontWeight: "900", fontSize: 17 }, meta: { color: palette.muted }, info: { color: palette.text }, match: { color: palette.primary, fontWeight: "700", fontSize: 13 }, error: { color: palette.danger }, button: { minHeight: 44, borderWidth: 1, borderColor: palette.border, borderRadius: 12, padding: 10, flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 7 }, buttonText: { color: palette.primary, fontWeight: "800" },
});
