import React, { useRef } from "react";
import { router } from "expo-router";
import { ActivityIndicator, Pressable, StyleSheet, Switch, Text, View } from "react-native";
import { BookOpen, ChevronRight, LogOut, MapPinned } from "@/components/icons";

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { useToast } from "@/components/toast";
import { confirmAction } from "@/utils/confirm";
import { Illustration } from "@/components/illustrations";
import { AppScreen } from "@/components/screen";
import { AppButton, Card, RefreshNote } from "@/components/ui";
import { useFarmerAccount } from "@/hooks/use-farmer-data";
import { updateFarmerDiscovery } from "@/services/api";
import { useAppStore } from "@/store/appStore";
import { palette } from "@/theme/agriculture";

export function ProfileScreen() {
  const auth = useAppStore((state) => state.auth);
  const logout = useAppStore((state) => state.logout);
  const account = useFarmerAccount();
  const queryClient = useQueryClient();
  const changingDiscovery = useRef(false);

  const toast = useToast();
  const discovery = useMutation({
    mutationFn: updateFarmerDiscovery,
    onSuccess: ({ discovery_enabled }) => {
      if (useAppStore.getState().auth.accessToken !== auth.accessToken) return;
      queryClient.setQueryData<typeof account.data>(["account", auth.userId], (previous) =>
        previous && { ...previous, discovery_enabled });
    },
    onSettled: () => { changingDiscovery.current = false; },
  });
  const handleLogout = useMutation({
    mutationFn: async () => {
      const confirmed = await confirmAction({ title: "Log out?", message: "You will need to sign in again to access your account.", confirmLabel: "Log out" });
      if (confirmed) {
        await logout();
        router.replace("/login");
      }
    },
    onError: (error) => toast.show(error.message, "error"),
  });

  return (
    <AppScreen withNav>
      <View style={styles.header}>
        <Illustration name="farmer" width={96} height={96} />
        <View style={styles.headerText}>
          <Text style={styles.title}>{account.data?.name || auth.name || (account.isPending ? "Loading profile…" : "Name unavailable")}</Text>
          <Text style={styles.phone}>{account.data?.phone || auth.phone || (account.isPending ? "" : "Phone unavailable")}</Text>
        </View>
      </View>

      {account.isRefetchError && <RefreshNote>Could not refresh your profile.</RefreshNote>}
      {account.isLoadingError && (
        <Card>
          <Text accessibilityRole="alert">Unable to refresh your profile.</Text>
          <AppButton title="Retry profile" variant="secondary" onPress={() => account.refetch()} />
        </Card>
      )}
      {account.data && (
        <Card style={styles.discoveryCard}>
          <View style={styles.discoveryRow}>
            <Text style={styles.menuLabel}>Let other farmers find me</Text>
            <Switch accessibilityLabel="Let other farmers find me" disabled={discovery.isPending}
              value={discovery.isPending ? discovery.variables : account.data.discovery_enabled}
              onValueChange={(enabled) => {
                if (changingDiscovery.current) return;
                changingDiscovery.current = true;
                discovery.mutate(enabled);
              }} />
          </View>
          <Text style={styles.reportText}>Other farmers can see your name, general area, crops and farming details. Your phone number and exact farm location stay private here.</Text>
          {discovery.isError && <Text accessibilityRole="alert" style={styles.logoutText}>Could not save your discovery setting. {discovery.error.message}</Text>}
        </Card>
      )}
      <Card style={styles.menuCard}>
        <Pressable accessibilityRole="button" style={styles.menuRow} onPress={() => router.push("/farms")}>
          <View style={styles.menuIcon}><MapPinned size={20} color={palette.primary} /></View>
          <Text style={styles.menuLabel}>Farm details</Text>
          <ChevronRight size={18} color={palette.caption} />
        </Pressable>
        <Pressable accessibilityRole="button" style={styles.menuRow} onPress={() => handleLogout.mutate()} aria-disabled={handleLogout.isPending} aria-busy={handleLogout.isPending} disabled={handleLogout.isPending}>
          <View style={[styles.menuIcon, styles.logoutIcon]}>
            <LogOut size={20} color={palette.danger} />
          </View>
          <Text style={[styles.menuLabel, styles.logoutText]}>Log out</Text>
          {handleLogout.isPending ? <ActivityIndicator color={palette.danger} /> : <ChevronRight size={18} color={palette.caption} />}
        </Pressable>
      </Card>

      <Card style={styles.reportCard}>
        <BookOpen size={22} color={palette.primary} />
        <Text style={styles.reportTitle}>AI farming records</Text>
        <Text style={styles.reportText}>Your farm plans, advisories, reports, and recommendations stay connected to your secure session.</Text>
      </Card>
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  header: {
    borderRadius: 30,
    backgroundColor: palette.primary,
    padding: 20,
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
  },
  headerText: {
    flex: 1,
    gap: 7,
  },
  title: {
    color: "#FFFFFF",
    fontSize: 24,
    fontWeight: "900",
  },
  phone: {
    color: "#EAF7E8",
    fontWeight: "800",
  },
  menuCard: {
    paddingVertical: 8,
  },
  discoveryCard: { gap: 8 },
  discoveryRow: { flexDirection: "row", alignItems: "center", minHeight: 44, gap: 8 },
  menuRow: {
    minHeight: 58,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#F0F0F0",
  },
  menuIcon: {
    width: 38,
    height: 38,
    borderRadius: 15,
    backgroundColor: palette.lightGreen,
    alignItems: "center",
    justifyContent: "center",
  },
  logoutIcon: {
    backgroundColor: "#FDECEC",
  },
  menuLabel: {
    flex: 1,
    color: palette.text,
    fontWeight: "800",
  },
  logoutText: {
    color: palette.danger,
  },
  reportCard: {
    gap: 8,
    backgroundColor: palette.mint,
  },
  reportTitle: {
    color: palette.text,
    fontSize: 17,
    fontWeight: "900",
  },
  reportText: {
    color: palette.muted,
    lineHeight: 20,
    fontWeight: "600",
  },
});
