import React from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleProp, StyleSheet, useWindowDimensions, View, ViewStyle } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router, usePathname } from "expo-router";
import { ArrowLeft } from "lucide-react-native";

import { BottomNav } from "@/components/bottom-nav";
import { BuyerBottomNav } from "@/components/buyer-bottom-nav";
import { palette } from "@/theme/agriculture";

export function AppScreen({
  children,
  scroll = true,
  avoidKeyboard = false,
  withNav = false,
  showBack = true,
  navigation = withNav ? "farmer" : undefined,
}: {
  children: React.ReactNode;
  scroll?: boolean;
  avoidKeyboard?: boolean;
  withNav?: boolean;
  showBack?: boolean;
  navigation?: "farmer" | "buyer";
}) {
  const { width } = useWindowDimensions();
  const pathname = usePathname();
  const isHome = pathname === "/homepage" || pathname === "/buyer-portal";
  const pageWidth = Math.min(760, Math.max(320, width - 24));
  const contentStyle: StyleProp<ViewStyle> = [styles.content, navigation ? styles.navPadding : undefined, { width: pageWidth, alignSelf: "center" }];
  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace((navigation === "buyer" ? "/buyer-portal" : "/homepage") as never);
  };
  const screenChildren = (
    <>
      {showBack && !isHome && <View style={styles.backRow}>
        <Pressable accessibilityRole="button" accessibilityLabel="Go back" onPress={goBack} style={styles.backButton}>
          <ArrowLeft size={21} color={palette.text} />
        </Pressable>
      </View>}
      {children}
    </>
  );

  const content = scroll ? (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={contentStyle} showsVerticalScrollIndicator={false}>
      {screenChildren}
    </ScrollView>
  ) : (
    <View style={[styles.content, navigation ? styles.navPadding : undefined, { width: pageWidth, alignSelf: "center" }, styles.flex]}>{screenChildren}</View>
  );

  return (
    <SafeAreaView style={[styles.container, width >= 980 && styles.centerContainer]}>
      {avoidKeyboard && Platform.OS === "ios" ? (
        <KeyboardAvoidingView behavior="padding" style={styles.keyboardArea}>
          {content}
        </KeyboardAvoidingView>
      ) : content}
      {navigation === "farmer" ? <BottomNav /> : null}
      {navigation === "buyer" ? <BuyerBottomNav /> : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: palette.background,
  },
  centerContainer: {
    alignItems: "center",
  },
  flex: {
    flex: 1,
  },
  keyboardArea: { flex: 1, alignSelf: "stretch" },
  content: {
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 26,
    gap: 18,
  },
  navPadding: {
    paddingBottom: 128,
  },
  backRow: {
    flexDirection: "row",
  },
  backButton: {
    width: 44,
    height: 44,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: palette.border,
  },
});
