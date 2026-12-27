import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { clearAuthSession, loadAuthSession, saveAuthSession } from "@/services/authStorage";
import { farmSubmissionKey } from "@/utils/farmInputs";
import type { AppNotification, AuthSession, CropPredictionResult, Farm, FarmDraft } from "@/types/domain";

const emptyAccountData = (userId = "") => ({
  ownerId: userId,
  addFarmDraft: {
    user_id: userId,
    farm_name: "",
    crop_name: "",
    area: { value: "", unit: "acre" },
    location: null,
    soil_type: "",
    irrigation_type: "",
    planting_date: "",
    description: "",
  } satisfies FarmDraft,
  farmSubmission: null,
  predictionResult: null,
  selectedFarm: null,
  notifications: [],
});

type AppState = {
  auth: AuthSession;
  needsLogin: boolean;
  ownerId: string;
  addFarmDraft: FarmDraft;
  farmSubmission: ReturnType<typeof farmSubmissionKey> | null;
  getFarmSubmissionKey: (fingerprint: string) => string;
  predictionResult: CropPredictionResult | null;
  selectedFarm: Farm | null;
  notifications: AppNotification[];
  initializeAuth: () => Promise<void>;
  setAuthenticated: (session: Omit<AuthSession, "isAuthenticated">) => Promise<void>;
  logout: () => Promise<void>;
  updateFarmDraft: (values: Partial<FarmDraft>) => void;
  resetFarmDraft: (userId?: string) => void;
  setPredictionResult: (result: CropPredictionResult | null) => void;
  setSelectedFarm: (farm: Farm | null) => void;
  addHarvestNotification: (notification: Omit<AppNotification, "createdAt" | "read">) => void;
  markNotificationsRead: () => void;
  clearNotifications: () => void;
};

const defaultAuth: AuthSession = {
  isAuthenticated: false,
  phone: "",
  userId: "",
  accessToken: "",
};

let initialization: Promise<void> | undefined;

export const useAppStore = create<AppState>()(
  persist(
    (set, get) => ({
      auth: defaultAuth,
      needsLogin: false,
      ...emptyAccountData(),
      initializeAuth: () => {
        initialization ??= (async () => {
          try {
            await useAppStore.persist?.rehydrate();
            const { session, needsLogin } = await loadAuthSession();
            set({
              ...(session?.userId === get().ownerId ? {} : emptyAccountData(session?.userId)),
              auth: session ?? defaultAuth,
              needsLogin,
            });
          } catch {
            set({ ...emptyAccountData(), auth: defaultAuth, needsLogin: true });
          }
        })();
        return initialization;
      },
      setAuthenticated: async (session) => {
        const auth = { ...session, isAuthenticated: true };
        await saveAuthSession(auth);
        set({
          ...(session.userId === get().ownerId ? {} : emptyAccountData(session.userId)),
          auth,
          needsLogin: false,
        });
      },
      logout: async () => {
        set({ ...emptyAccountData(), auth: defaultAuth, needsLogin: true });
        await clearAuthSession();
      },
      updateFarmDraft: (values) =>
        set((state) => ({ addFarmDraft: { ...state.addFarmDraft, ...values } })),
      resetFarmDraft: (userId) =>
        set({ addFarmDraft: emptyAccountData(userId ?? get().auth.userId).addFarmDraft, farmSubmission: null }),
      getFarmSubmissionKey: (fingerprint) => {
        const current = get().farmSubmission;
        const submission = farmSubmissionKey(current, fingerprint);
        if (submission !== current) set({ farmSubmission: submission });
        return submission.key;
      },
      setPredictionResult: (result) => set({ predictionResult: result }),
      setSelectedFarm: (farm) => set({ selectedFarm: farm }),
      addHarvestNotification: (notification) =>
        set((state) => {
          if (state.notifications.some((item) => item.id === notification.id)) return state;
          return {
            notifications: [{ ...notification, createdAt: new Date().toISOString(), read: false }, ...state.notifications],
          };
        }),
      markNotificationsRead: () => set((state) => ({
        notifications: state.notifications.map((notification) => ({ ...notification, read: true })),
      })),
      clearNotifications: () => set({ notifications: [] }),
    }),
    {
      name: "smart-agriculture-state",
      storage: createJSONStorage(() => AsyncStorage),
      skipHydration: true,
      version: 1,
      migrate: () => emptyAccountData(),
      partialize: (state) => ({
        ownerId: state.ownerId,
        addFarmDraft: state.addFarmDraft,
        farmSubmission: state.farmSubmission,
        predictionResult: state.predictionResult,
        selectedFarm: state.selectedFarm,
        notifications: state.notifications,
      }),
    },
  ),
);
