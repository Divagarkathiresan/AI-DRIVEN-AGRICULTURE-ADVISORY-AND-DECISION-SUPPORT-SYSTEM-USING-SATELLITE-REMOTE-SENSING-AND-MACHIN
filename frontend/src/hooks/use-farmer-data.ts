import { useQuery } from "@tanstack/react-query";
import { useIsFocused } from "expo-router";

import { fetchCurrentAccount, fetchFarmIrrigationReport, fetchFarmIrrigationReports, fetchFarms, REPORT_REFRESH_MS } from "@/services/api";
import { useAppStore } from "@/store/appStore";

export const farmerFarmsKey = (userId: string) => ["farms", userId];

export function useFarmerFarms() {
  const userId = useAppStore((state) => state.auth.userId);
  return useQuery({ queryKey: farmerFarmsKey(userId), queryFn: ({ signal }) => fetchFarms(signal) });
}

export function useFarmerAccount() {
  const userId = useAppStore((state) => state.auth.userId);
  return useQuery({ queryKey: ["account", userId], queryFn: fetchCurrentAccount });
}

export function useFarmReport(farmId?: string, date?: string) {
  const userId = useAppStore((state) => state.auth.userId);
  const focused = useIsFocused();
  return useQuery({
    queryKey: ["farm-irrigation", userId, farmId, date],
    queryFn: ({ signal }) => fetchFarmIrrigationReport(farmId || "", date || "", signal),
    enabled: Boolean(farmId && date),
    staleTime: REPORT_REFRESH_MS,
    refetchOnMount: "always",
    refetchInterval: focused ? REPORT_REFRESH_MS : false,
  });
}

export function useFarmReports(farmId?: string) {
  const userId = useAppStore((state) => state.auth.userId);
  return useQuery({
    queryKey: ["farm-irrigation-reports", userId, farmId],
    queryFn: ({ signal }) => fetchFarmIrrigationReports(farmId || "", signal),
    enabled: Boolean(farmId),
    staleTime: 5 * 60 * 1000,
  });
}
