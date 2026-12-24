import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Stack, ThemeProvider } from "expo-router";
import * as SplashScreen from "expo-splash-screen";

import { useEffect, useState } from "react";
import { ActivityIndicator, View } from "react-native";

import { useAppStore } from "@/store/appStore";
import { ToastProvider } from "@/components/toast";

SplashScreen.preventAutoHideAsync();
SplashScreen.hideAsync().catch(() => undefined);

const queryClient = new QueryClient();

export default function RootLayout() {
  const initializeAuth = useAppStore((state) => state.initializeAuth);
  const auth = useAppStore((state) => state.auth);
  const [ready, setReady] = useState(false);
  useEffect(() => useAppStore.subscribe((session, previous) => {
    if (session.auth.userId !== previous.auth.userId) queryClient.clear();
  }), []);
  useEffect(() => {
    initializeAuth().catch(() => undefined).finally(() => setReady(true));
  }, [initializeAuth]);

  if (!ready) {
    return <View style={{ flex: 1, justifyContent: "center" }}><ActivityIndicator color="#2E7D32" /></View>;
  }

  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <ThemeProvider
          value={{
            dark: false,
            colors: {
              primary: "#2E7D32",
              background: "#F7FAF5",
              card: "#FFFFFF",
              text: "#1F321D",
              border: "#DCE9D5",
              notification: "#66BB6A",
            },
            fonts: {
              regular: { fontFamily: "System", fontWeight: "400" },
              medium: { fontFamily: "System", fontWeight: "500" },
              bold: { fontFamily: "System", fontWeight: "700" },
              heavy: { fontFamily: "System", fontWeight: "900" },
            },
          }}
        >
          <Stack screenOptions={{ headerShown: false }}>
            <Stack.Screen name="index" />
            <Stack.Protected guard={!auth.isAuthenticated}>
              <Stack.Screen name="login" />
              <Stack.Screen name="register" />
              <Stack.Screen name="otp" />
            </Stack.Protected>
            <Stack.Protected guard={auth.isAuthenticated}>
              <Stack.Screen name="notifications" />
            </Stack.Protected>
            <Stack.Protected guard={auth.isAuthenticated && auth.role !== "buyer"}>
              <Stack.Screen name="homepage" />
              <Stack.Screen name="farms" />
              <Stack.Screen name="add-farm" />
              <Stack.Screen name="farm-details" />
              <Stack.Screen name="daily-report" />
              <Stack.Screen name="predict-crop" />
              <Stack.Screen name="disease-prediction" />
              <Stack.Screen name="profile" />
              <Stack.Screen name="supply-chain" />
              <Stack.Screen name="conversations" />
            </Stack.Protected>
            <Stack.Protected guard={auth.isAuthenticated && auth.role === "buyer"}>
              <Stack.Screen name="buyer-portal" />
            </Stack.Protected>
          </Stack>
        </ThemeProvider>
      </ToastProvider>
    </QueryClientProvider>
  );
}
