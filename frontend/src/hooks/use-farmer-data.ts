import { useQuery } from "@tanstack/react-query";

import { fetchCurrentAccount, fetchFarms } from "@/services/api";
import { useAppStore } from "@/store/appStore";

export const farmerFarmsKey = (userId: string) => ["farms", userId];

export function useFarmerFarms() {
  const userId = useAppStore((state) => state.auth.userId);
  return useQuery({ queryKey: farmerFarmsKey(userId), queryFn: fetchFarms });
}

export function useFarmerAccount() {
  const userId = useAppStore((state) => state.auth.userId);
  return useQuery({ queryKey: ["account", userId], queryFn: fetchCurrentAccount });
}
