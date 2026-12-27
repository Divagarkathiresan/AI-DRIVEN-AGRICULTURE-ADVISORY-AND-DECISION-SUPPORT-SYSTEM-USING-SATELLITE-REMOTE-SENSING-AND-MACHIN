import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Platform, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

type ToastType = "success" | "error";

type ToastContextType = {
  show: (message: string, type?: ToastType) => void;
};

const ToastContext = createContext<ToastContextType | undefined>(undefined);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toast, setToast] = useState<{ message: string; type: ToastType } | null>(null);
  const animatedValue = useMemo(() => new Animated.Value(-120), []);
  const opacityValue = useMemo(() => new Animated.Value(0), []);
  const { top, left, right } = useSafeAreaInsets();
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => {
    clearTimeout(timeoutRef.current);
    animatedValue.stopAnimation();
    opacityValue.stopAnimation();
  }, [animatedValue, opacityValue]);

  const show = useCallback((message: string, type: ToastType = "success") => {
    clearTimeout(timeoutRef.current);
    setToast({ message, type });
    if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(message);

    animatedValue.setValue(-120);
    opacityValue.setValue(0);

    Animated.parallel([
      Animated.timing(animatedValue, {
        toValue: 8,
        duration: 320,
        useNativeDriver: true,
      }),
      Animated.timing(opacityValue, {
        toValue: 1,
        duration: 280,
        useNativeDriver: true,
      }),
    ]).start();

    timeoutRef.current = setTimeout(() => {
      Animated.parallel([
        Animated.timing(animatedValue, {
          toValue: -120,
          duration: 260,
          useNativeDriver: true,
        }),
        Animated.timing(opacityValue, {
          toValue: 0,
          duration: 220,
          useNativeDriver: true,
        }),
      ]).start(({ finished }) => {
        if (finished) setToast(null);
      });
    }, type === "error" ? 6000 : 3000);
  }, [animatedValue, opacityValue]);

  return (
    <ToastContext.Provider value={useMemo(() => ({ show }), [show])}>
      {children}
      <Animated.View
        pointerEvents="none"
        style={[
          styles.container,
          { transform: [{ translateY: animatedValue }], opacity: opacityValue, top: top + 10, left: left + 16, right: right + 16 },
        ]}
      >
        {toast && (
          <View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
            style={[styles.iconContainer, toast.type === "success" ? styles.successIcon : styles.errorIcon]}>
            <Text style={styles.iconText}>{toast.type === "success" ? "✓" : "!"}</Text>
          </View>
        )}
        <Text accessibilityLiveRegion="polite" style={toast?.type === "success" ? styles.message : undefined}>
          {toast?.type === "success" ? toast.message : ""}
        </Text>
        <Text accessibilityRole={Platform.OS === "web" ? "alert" : undefined} accessibilityLiveRegion="assertive"
          style={toast?.type === "error" ? [styles.message, styles.errorMessage] : undefined}>
          {toast?.type === "error" ? toast.message : ""}
        </Text>
      </Animated.View>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const context = useContext(ToastContext);
  if (!context) {
    throw new Error("useToast must be used within ToastProvider");
  }
  return context;
}

const styles = {
  container: {
    position: "absolute" as const,
    backgroundColor: "rgba(255, 255, 255, 0.82)",
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.78)",
    borderRadius: 16,
    padding: 16,
    flexDirection: "row" as const,
    alignItems: "center" as const,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.12,
    shadowRadius: 14,
    elevation: 10,
    zIndex: 9999,
  },
  iconContainer: {
    width: 28,
    height: 28,
    borderRadius: 14,
    justifyContent: "center" as const,
    alignItems: "center" as const,
    marginRight: 12,
  },
  successIcon: {
    backgroundColor: "#2E7D32",
  },
  errorIcon: {
    backgroundColor: "#C62828",
  },
  iconText: {
    color: "#FFFFFF",
    fontSize: 15,
    fontWeight: "700" as const,
  },
  message: {
    flex: 1,
    color: "#1F321D",
    fontSize: 15,
    fontWeight: "600" as const,
  },
  errorMessage: {
    color: "#B71C1C",
  },
};
