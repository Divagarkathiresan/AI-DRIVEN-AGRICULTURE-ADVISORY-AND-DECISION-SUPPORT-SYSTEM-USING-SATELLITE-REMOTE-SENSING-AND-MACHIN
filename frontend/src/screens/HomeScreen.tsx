import React from "react";
import { useQuery } from "@tanstack/react-query";
import { router, useIsFocused } from "expo-router";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { CloudSun, Leaf, Package, MessageCircle, Plus, Store, TestTube2, UserRound } from "@/components/icons";

import { AppScreen } from "@/components/screen";
import { AppButton, Card, RefreshNote, SectionHeader } from "@/components/ui";
import { Illustration } from "@/components/illustrations";
import { useFarmerAccount, useFarmerFarms, useFarmReports } from "@/hooks/use-farmer-data";
import { fetchChatUnreadCount } from "@/services/api/chat";
import { useAppStore } from "@/store/appStore";
import { palette } from "@/theme/agriculture";
import { formatCalendarDate, latestWeatherReport } from "@/utils/farmDates";

export function HomeScreen() {
  const auth = useAppStore((state) => state.auth);
  const focused = useIsFocused();
  const account = useFarmerAccount();
  const farms = useFarmerFarms();
  const selectedFarm = useAppStore((state) => state.selectedFarm);
  const selectedId = selectedFarm?._id ?? selectedFarm?.id;
  const currentFarm = farms.data?.find((farm) => (farm._id ?? farm.id) === selectedId) ?? farms.data?.[0];
  const currentFarmId = currentFarm?._id ?? currentFarm?.id;
  const reports = useFarmReports(currentFarmId);
  const weatherReport = latestWeatherReport(reports.data);
  const weather = weatherReport?.weather;
  const unreadChats = useQuery({
    queryKey: ["chat-unread", auth.userId], queryFn: fetchChatUnreadCount,
    enabled: focused, staleTime: 0, refetchInterval: 10000,
  });
  const unreadCount = unreadChats.data;

  return (
    <AppScreen withNav>
      <View style={styles.topBar}>
        <View style={styles.topActions}>
          <Pressable style={styles.iconButton} accessibilityRole="button" accessibilityLabel={`Open conversations${unreadCount ? `, ${unreadCount} unread` : ""}`} onPress={() => router.push("/conversations" as never)}>
            <MessageCircle size={20} color={palette.text} />
            {unreadCount && unreadCount > 0 ? <View style={styles.unreadBadge}><Text style={styles.unreadBadgeText}>{unreadCount > 99 ? "99+" : unreadCount}</Text></View> : null}
          </Pressable>
          <Pressable style={styles.iconButton} accessibilityRole="button" accessibilityLabel="Profile" onPress={() => router.push("/profile" as never)}>
            <UserRound size={20} color={palette.text} />
          </Pressable>
        </View>
      </View>

      <View>
        <Text style={styles.greeting}>Hello, {account.data?.name || auth.name || "Farmer"} 👋</Text>
        <Text style={styles.caption}>Here&apos;s what&apos;s happening in your farm today.</Text>
        {account.isRefetchError && <RefreshNote>Could not refresh account details.</RefreshNote>}
        {account.isLoadingError && <AppButton title="Retry account details" variant="ghost" onPress={() => account.refetch()} />}
        {unreadChats.isRefetchError && <RefreshNote>Could not refresh the unread count.</RefreshNote>}
        {unreadChats.isLoadingError && <AppButton title="Retry unread count" variant="ghost" onPress={() => unreadChats.refetch()} />}
      </View>

      {currentFarmId && reports.isRefetchError && <RefreshNote>Could not refresh farm weather.</RefreshNote>}
      {currentFarmId && (reports.isPending ? (
        <ActivityIndicator color={palette.primary} accessibilityLabel="Loading farm weather" />
      ) : reports.isLoadingError ? (
        <Card>
          <Text style={styles.cardMeta}>Unable to load farm weather.</Text>
          <AppButton title="Retry weather" variant="secondary" onPress={() => reports.refetch()} />
        </Card>
      ) : weatherReport && weather ? (
        <Card style={styles.weatherCard}>
          <View style={styles.weatherTop}>
            <View>
              <View style={styles.weatherIconRow}>
                <CloudSun size={28} color="#FFFFFF" />
                <Text style={styles.temperature}>{weatherValue(weather.temperature, "°C")}</Text>
              </View>
              <Text style={styles.condition}>{currentFarm?.farm_name || "Farm name unavailable"}</Text>
              <Text style={styles.condition}>{formatCalendarDate(weatherReport.report_date, { dateStyle: "medium" })}</Text>
            </View>
            <Illustration name="otp-landscape" width={104} height={82} />
          </View>
          <View style={styles.weatherGrid}>
            <WeatherItem label="Humidity" value={weatherValue(weather.humidity, "%")} />
            <WeatherItem label="Rainfall" value={weatherValue(weather.rainfall, " mm")} />
            <WeatherItem label="Wind" value={weatherValue(weather.wind_speed, " km/h")} />
          </View>
        </Card>
      ) : <Card><Text style={styles.cardMeta}>No saved weather report is available for this farm.</Text></Card>)}

      <SectionHeader title="Farm workspace" caption="Everything you need for today, in one place." />
      <View style={styles.quickGrid}>
        <QuickAction title="AI Advisory" icon={<MessageCircle size={22} color={palette.primary} />} onPress={() => router.push("/predict-crop" as never)} />
        <QuickAction title="My Farms" icon={<Store size={22} color={palette.primary} />} onPress={() => router.push("/farms" as never)} />
        <QuickAction title="Add a Farm" icon={<Plus size={22} color={palette.primary} />} onPress={() => router.push("/add-farm" as never)} />
        <QuickAction title="Disease Prediction" icon={<Leaf size={22} color={palette.primary} />} onPress={() => router.push("/disease-prediction" as never)} />
        <QuickAction title="Crop Listings" icon={<Package size={22} color={palette.primary} />} onPress={() => router.push("/supply-chain" as never)} />
      </View>

      <SectionHeader title="Farm Overview" />
      {farms.isRefetchError && <RefreshNote>Could not refresh your farms.</RefreshNote>}
      {farms.isPending ? (
        <ActivityIndicator color={palette.primary} accessibilityLabel="Loading farms" />
      ) : farms.isLoadingError ? (
        <Card>
          <Text accessibilityRole="alert" style={styles.cardMeta}>Unable to load your farms.</Text>
          <AppButton title="Retry farms" variant="secondary" onPress={() => farms.refetch()} />
        </Card>
      ) : currentFarm ? (
        <View style={styles.overviewGrid}>
          <Card style={styles.overviewCard}>
            <View style={styles.overviewIcon}><Leaf size={19} color={palette.primary} /></View>
            <Text style={styles.cardLabel}>Current Crop</Text>
            <Text style={styles.cardTitle}>{currentFarm.crop_name || "Crop unspecified"}</Text>
            <Text style={styles.cardMeta}>{currentFarm.farm_name}</Text>
          </Card>
          <Card style={styles.overviewCard}>
            <View style={styles.overviewIcon}><TestTube2 size={19} color={palette.primary} /></View>
            <Text style={styles.cardLabel}>Soil Type</Text>
            <Text style={styles.cardTitle}>{currentFarm.soil_type || "Soil type unspecified"}</Text>
          </Card>
        </View>
      ) : (
        <Card>
          <Text style={styles.cardMeta}>No farms are saved for this account.</Text>
          <AppButton title="Add Farm" variant="secondary" onPress={() => router.push("/add-farm")} />
        </Card>
      )}
    </AppScreen>
  );
}

function weatherValue(value: number | null | undefined, unit: string) {
  return typeof value === "number" && Number.isFinite(value) ? `${value.toLocaleString()}${unit}` : "Unavailable";
}

function WeatherItem({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.weatherItem}>
      <Text style={styles.weatherValue}>{value}</Text>
      <Text style={styles.weatherLabel}>{label}</Text>
    </View>
  );
}

function QuickAction({ title, icon, onPress }: { title: string; icon: React.ReactNode; onPress: () => void }) {
  return (
    <Pressable style={styles.quickCard} accessibilityRole="button" onPress={onPress}>
      <View style={styles.quickIcon}>{icon}</View>
      <Text style={styles.quickTitle}>{title}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  topBar: {
    flexDirection: "row",
    justifyContent: "flex-end",
  },
  topActions: { flexDirection: "row", gap: 10 },
  iconButton: {
    width: 44,
    height: 44,
    borderRadius: 16,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: palette.border,
    alignItems: "center",
    justifyContent: "center",
  },
  unreadBadge: { position: "absolute", top: -5, right: -5, minWidth: 19, height: 19, paddingHorizontal: 4, borderRadius: 10, backgroundColor: "#D32F2F", alignItems: "center", justifyContent: "center", borderWidth: 1.5, borderColor: "#FFFFFF" },
  unreadBadgeText: { color: "#FFFFFF", fontSize: 10, fontWeight: "900" },
  greeting: {
    color: palette.text,
    fontSize: 26,
    fontWeight: "900",
  },
  caption: {
    color: palette.muted,
    marginTop: 5,
    fontWeight: "700",
  },
  weatherCard: {
    backgroundColor: palette.primary,
    borderColor: palette.primary,
    gap: 18,
  },
  weatherTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  weatherIconRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  temperature: {
    color: "#FFFFFF",
    fontSize: 38,
    fontWeight: "900",
  },
  condition: {
    color: "#EAF7E8",
    fontSize: 15,
    fontWeight: "800",
  },
  weatherGrid: {
    flexDirection: "row",
    gap: 10,
  },
  weatherItem: {
    flex: 1,
    backgroundColor: "rgba(255,255,255,0.16)",
    borderRadius: 18,
    padding: 12,
  },
  weatherValue: {
    color: "#FFFFFF",
    fontWeight: "900",
  },
  weatherLabel: {
    color: "#EAF7E8",
    fontSize: 11,
    fontWeight: "700",
    marginTop: 3,
  },
  quickGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
  },
  quickCard: {
    flexBasis: "47%",
    flexGrow: 1,
    minHeight: 118,
    borderRadius: 24,
    backgroundColor: palette.lightGreen,
    borderWidth: 1,
    borderColor: "#DDEEDD",
    padding: 15,
    justifyContent: "space-between",
  },
  quickIcon: {
    width: 42,
    height: 42,
    borderRadius: 16,
    backgroundColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
  },
  quickTitle: {
    color: palette.text,
    fontSize: 15,
    fontWeight: "900",
  },
  overviewGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
  },
  overviewCard: {
    flex: 1,
    minWidth: 155,
    gap: 8,
  },
  overviewIcon: {
    width: 38,
    height: 38,
    borderRadius: 15,
    backgroundColor: palette.lightGreen,
    alignItems: "center",
    justifyContent: "center",
  },
  cardLabel: {
    color: palette.caption,
    fontSize: 12,
    fontWeight: "800",
  },
  cardTitle: {
    color: palette.text,
    fontSize: 18,
    fontWeight: "900",
    textTransform: "capitalize",
  },
  cardMeta: {
    color: palette.muted,
    fontSize: 12,
    fontWeight: "700",
  },
});
