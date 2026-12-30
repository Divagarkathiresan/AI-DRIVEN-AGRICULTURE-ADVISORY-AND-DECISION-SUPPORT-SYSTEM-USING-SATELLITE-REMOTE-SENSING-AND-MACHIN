import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { clearAuthSession, loadAuthSession, saveAuthSession } from "@/services/authStorage";
import { clearOrderAttempts, loadOrderAttempts, removeOrderAttempt, saveOrderAttempt } from "@/services/orderAttemptStorage";
import type { ChatMessagePayload } from "@/services/api/chat";
import type { OrderRequest } from "@/services/api/supplyChain";
import { farmSubmissionKey } from "@/utils/farmInputs";
import { canRevokeSession } from "@/utils/authSession";
import type { AppNotification, AuthSession, CropPredictionResult, Farm, FarmDraft } from "@/types/domain";

type FailedText = { payload: Pick<ChatMessagePayload, "client_id"> & { text: string }; error: string };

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
  seenHarvestIds: [],
  chatDrafts: {},
  failedChatTexts: {},
  orderAttempts: [],
});

type AppState = {
  auth: AuthSession;
  needsLogin: boolean;
  sessionExpired: boolean;
  ownerId: string;
  addFarmDraft: FarmDraft;
  farmSubmission: ReturnType<typeof farmSubmissionKey> | null;
  getFarmSubmissionKey: (fingerprint: string) => string;
  predictionResult: CropPredictionResult | null;
  selectedFarm: Farm | null;
  notifications: AppNotification[];
  seenHarvestIds: string[];
  chatDrafts: Record<string, string>;
  failedChatTexts: Partial<Record<string, FailedText>>;
  orderAttempts: OrderRequest[];
  setChatDraft: (id: string, text: string) => void;
  setFailedChatText: (id: string, failure?: FailedText) => void;
  rememberOrderAttempt: (attempt: OrderRequest, accessToken: string) => Promise<OrderRequest>;
  forgetOrderAttempt: (requestId: string, userId: string) => Promise<void>;
  initializeAuth: () => Promise<void>;
  setAuthenticated: (session: Omit<AuthSession, "isAuthenticated">) => Promise<void>;
  logout: () => Promise<void>;
  expireSession: (accessToken: string) => Promise<void>;
  updateFarmDraft: (values: Partial<FarmDraft>) => void;
  resetFarmDraft: (userId?: string) => void;
  setPredictionResult: (result: CropPredictionResult | null) => void;
  setSelectedFarm: (farm: Farm | null) => void;
  addHarvestNotification: (notification: Omit<AppNotification, "createdAt" | "read">) => boolean;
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
      sessionExpired: false,
      ...emptyAccountData(),
      initializeAuth: () => {
        initialization ??= (async () => {
          try {
            await useAppStore.persist?.rehydrate();
            const { session, needsLogin } = await loadAuthSession();
            const sessionExpired = !session && (needsLogin || Boolean(get().ownerId));
            const orderAttempts = session?.role === "buyer"
              ? await loadOrderAttempts(session.userId).catch(() => []) : [];
            if (session?.role === "farmer") await clearOrderAttempts().catch(() => undefined);
            set({
              ...(session && session.userId !== get().ownerId ? emptyAccountData(session.userId) : {}),
              orderAttempts,
              auth: session ?? defaultAuth,
              needsLogin: sessionExpired,
              sessionExpired,
            });
          } catch {
            set({ auth: defaultAuth, needsLogin: true, sessionExpired: true });
          }
        })();
        return initialization;
      },
      setAuthenticated: async (session) => {
        const auth = { ...session, receivedAt: session.receivedAt ?? Date.now(), isAuthenticated: true };
        await saveAuthSession(auth);
        const orderAttempts = session.role === "buyer"
          ? await loadOrderAttempts(session.userId).catch(() => []) : [];
        if (session.role !== "buyer") await clearOrderAttempts().catch(() => undefined);
        set({
          ...(session.userId === get().ownerId ? {} : emptyAccountData(session.userId)),
          orderAttempts,
          auth,
          needsLogin: false,
          sessionExpired: false,
        });
      },
      logout: async () => {
        const { auth } = get();
        set({ ...emptyAccountData(), auth: defaultAuth, needsLogin: true, sessionExpired: false });
        if (canRevokeSession(auth)) {
          void import("@/services/api/client").then(({ revokeAuthSession }) => revokeAuthSession(auth.accessToken)).catch(() => undefined);
        }
        await Promise.all([clearAuthSession(), clearOrderAttempts()]);
      },
      expireSession: async (accessToken) => {
        if (!accessToken || get().auth.accessToken !== accessToken) return;
        set({ auth: defaultAuth, needsLogin: true, sessionExpired: true });
        await clearAuthSession();
      },
      setChatDraft: (id, text) => set((state) => ({ chatDrafts: { ...state.chatDrafts, [id]: text } })),
      setFailedChatText: (id, failure) => set((state) => ({ failedChatTexts: { ...state.failedChatTexts, [id]: failure } })),
      rememberOrderAttempt: async (proposed, accessToken) => {
        const { auth } = get();
        if (!accessToken || auth.accessToken !== accessToken || auth.role !== "buyer") throw new Error("Your session changed.");
        const { attempt, attempts } = await saveOrderAttempt(auth.userId, proposed);
        if (get().auth.accessToken !== accessToken) throw new Error("Your session changed.");
        set({ orderAttempts: attempts });
        return attempt;
      },
      forgetOrderAttempt: async (requestId, userId) => {
        if (get().ownerId !== userId) return;
        const attempts = await removeOrderAttempt(userId, requestId);
        if (get().ownerId === userId) set({ orderAttempts: attempts });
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
      addHarvestNotification: (notification) => {
        const { seenHarvestIds, notifications } = get();
        if (seenHarvestIds.includes(notification.id) || notifications.some((item) => item.id === notification.id)) return false;
        set({
          seenHarvestIds: [...seenHarvestIds, notification.id],
          notifications: [{ ...notification, createdAt: new Date().toISOString(), read: false }, ...notifications],
        });
        return true;
      },
      markNotificationsRead: () => set((state) => ({
        notifications: state.notifications.map((notification) => ({ ...notification, read: true })),
      })),
      clearNotifications: () => set((state) => ({
        notifications: [],
        seenHarvestIds: [...new Set([...state.seenHarvestIds, ...state.notifications.map((item) => item.id)])],
      })),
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
        seenHarvestIds: state.seenHarvestIds,
      }),
    },
  ),
);
