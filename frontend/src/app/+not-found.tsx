import { useRouter } from "expo-router";
import { StyleSheet, Text, View } from "react-native";

import { AppButton, Card, SectionHeader } from "@/components/ui";
import { palette } from "@/theme/agriculture";
import { useAppStore } from "@/store/appStore";

export default function NotFound() {
  const router = useRouter();
  const auth = useAppStore((state) => state.auth);
  const destination = auth.isAuthenticated ? (auth.role === "buyer" ? "/buyer-portal" : "/homepage") : "/login";
  return (
    <View style={styles.container}>
      <Card>
        <SectionHeader title="Page not found" />
        <Text>Check the address or return to your dashboard.</Text>
        <AppButton title={auth.isAuthenticated ? "Go to dashboard" : "Go to login"} onPress={() => router.replace(destination)} />
      </Card>
    </View>
  );
}


const styles = StyleSheet.create({
  container: { flex: 1, justifyContent: "center", padding: 24, backgroundColor: palette.background },
});
