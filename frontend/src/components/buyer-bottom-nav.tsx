import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { router, useLocalSearchParams, usePathname } from "expo-router";
import { Bell, CircleUserRound, ClipboardList, Home, Store } from "lucide-react-native";

import { palette, shadow } from "@/theme/agriculture";

const tabs = [
  { label: "Home", tab: "home", Icon: Home },
  { label: "Market", tab: "market", Icon: Store },
  { label: "Orders", tab: "orders", Icon: ClipboardList },
  { label: "Alerts", tab: "notifications", Icon: Bell },
  { label: "Profile", tab: "profile", Icon: CircleUserRound },
] as const;

export function BuyerBottomNav() {
  const { tab } = useLocalSearchParams<{ tab?: string }>();
  const pathname = usePathname();
  const activeTab = pathname === "/notifications" ? "notifications" : typeof tab === "string" ? tab : "home";

  return (
    <View accessibilityRole="tablist" style={styles.nav}>
      {tabs.map(({ label, tab: value, Icon }) => {
        const active = activeTab === value;
        const color = active ? palette.primary : palette.caption;
        return (
          <Pressable
            key={value}
            style={styles.item}
            onPress={() => !active && (value === "notifications" ? router.push("/notifications" as never) : router.replace(`/buyer-portal?tab=${value}` as never))}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            accessibilityLabel={label}
          >
            <View style={[styles.iconBadge, active && styles.activeIconBadge]}>
              <Icon size={19} color={color} strokeWidth={2.4} />
            </View>
            <Text style={[styles.label, active && styles.activeLabel]}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  nav: {
    position: "absolute", left: 12, right: 12, bottom: 12, minHeight: 68,
    borderRadius: 34, backgroundColor: "#FFFFFF", borderWidth: 1,
    borderColor: "rgba(255,255,255,0.78)", flexDirection: "row",
    alignItems: "center", justifyContent: "space-around", paddingHorizontal: 8, ...shadow,
  },
  item: { flex: 1, minWidth: 0, minHeight: 54, alignItems: "center", justifyContent: "center", gap: 4 },
  iconBadge: { width: 30, height: 30, borderRadius: 12, backgroundColor: "rgba(240,244,236,0.58)", alignItems: "center", justifyContent: "center" },
  activeIconBadge: { backgroundColor: "rgba(234,246,231,0.94)" },
  label: { color: palette.caption, fontSize: 10, fontWeight: "700" },
  activeLabel: { color: palette.primary },
});
