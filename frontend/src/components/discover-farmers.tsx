import React, { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { Search, UserRound, UserRoundPlus } from "lucide-react-native";
import { apiClient } from "@/services/api/client";
import { palette } from "@/theme/agriculture";

type Recommendation = { id: string; name: string; location: string; distance_km: number | null; crops: string[]; farming_method: string | null; experience: number | string | null; score: number | null; same_crop: boolean; reason: string; connection_status: "connect" | "requested" | "accept" | "connected" };
const filters = ["For You", "Nearby", "Same Crop", "Experienced"] as const;

export function DiscoverFarmers({ onMessage, opening }: { onMessage: (id: string) => void; opening: boolean }) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<typeof filters[number]>("For You");
  const recommendations = useQuery({ queryKey: ["farmer-recommendations", search], queryFn: async () => (await apiClient.get<{ farmers: Recommendation[] }>("/farmer-connect/recommendations", { params: { q: search } })).data.farmers });
  const items = (recommendations.data || []).filter((farmer) => filter === "Nearby" ? farmer.distance_km !== null && farmer.distance_km <= 25 : filter === "Same Crop" ? farmer.same_crop : filter === "Experienced" ? Number(farmer.experience) > 0 : true);
  return <View style={styles.container}>
    <Text style={styles.title}>Discover Farmers</Text>
    <View style={styles.search}><Search size={19} color={palette.muted} /><TextInput style={styles.input} value={search} onChangeText={setSearch} placeholder="Search by name, crop or location" placeholderTextColor={palette.muted} /></View>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters}>{filters.map((item) => <Pressable key={item} onPress={() => setFilter(item)} style={[styles.filter, filter === item && styles.active]}><Text style={[styles.filterText, filter === item && styles.activeText]}>{item}</Text></Pressable>)}</ScrollView>
    <Text style={styles.section}>Suggested Farmers</Text>
    {recommendations.isPending ? <Text style={styles.note}>Finding farmers…</Text> : recommendations.isError ? <Pressable onPress={() => recommendations.refetch()}><Text accessibilityRole="alert" style={styles.note}>Could not load suggestions. Tap to retry.</Text></Pressable> : items.length === 0 ? <Text style={styles.note}>No farmers found for this filter.</Text> : items.map((farmer) => <View key={farmer.id} style={styles.card}>
      <View style={styles.row}><View style={styles.avatar}><UserRound size={23} color={palette.primary} /></View><View style={styles.details}>
        <Text style={styles.name}>{farmer.name}</Text>
        <Text style={styles.meta}>{[farmer.location, farmer.distance_km !== null ? `About ${farmer.distance_km} km away` : ""].filter(Boolean).join(" · ") || "Location unavailable"}</Text>
        <Text style={styles.info}>{[farmer.crops.join(", "), farmer.farming_method, farmer.experience ? `${farmer.experience} years experience` : ""].filter(Boolean).join(" · ") || "Farm details unavailable"}</Text>
        <Text style={styles.match}>{farmer.score === null ? "Match unavailable" : `${farmer.score}% match`} · {farmer.reason}</Text>
        <Pressable accessibilityRole="button" disabled={opening} onPress={() => onMessage(farmer.id)} style={styles.button}><UserRoundPlus size={17} color={palette.primary} /><Text style={styles.buttonText}>{farmer.connection_status === "connected" ? "Message" : "Connect"}</Text></Pressable>
      </View></View>
    </View>)}
  </View>;
}

const styles = StyleSheet.create({
  container: { gap: 14 }, title: { fontSize: 25, fontWeight: "900", color: palette.text }, search: { flexDirection: "row", gap: 9, alignItems: "center", backgroundColor: "#fff", borderWidth: 1, borderColor: palette.border, borderRadius: 16, paddingHorizontal: 14 }, input: { flex: 1, minHeight: 48, color: palette.text }, filters: { gap: 8 }, filter: { borderRadius: 20, paddingVertical: 9, paddingHorizontal: 14, backgroundColor: "#EDF4EA" }, active: { backgroundColor: palette.primary }, filterText: { color: palette.text, fontWeight: "700" }, activeText: { color: "#fff" }, section: { color: palette.text, fontWeight: "900", fontSize: 19, marginTop: 5 }, note: { color: palette.muted, paddingVertical: 16 }, card: { padding: 15, backgroundColor: "#fff", borderWidth: 1, borderColor: palette.border, borderRadius: 18 }, row: { flexDirection: "row", gap: 12 }, avatar: { width: 45, height: 45, borderRadius: 16, backgroundColor: palette.lightGreen, alignItems: "center", justifyContent: "center" }, details: { flex: 1, gap: 7 }, name: { color: palette.text, fontWeight: "900", fontSize: 17 }, meta: { color: palette.muted }, info: { color: palette.text }, match: { color: palette.primary, fontWeight: "700", fontSize: 13 }, button: { borderWidth: 1, borderColor: palette.border, borderRadius: 12, padding: 10, flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 7 }, buttonText: { color: palette.primary, fontWeight: "800" },
});
