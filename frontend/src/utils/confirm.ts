import { Alert, Platform } from "react-native";

type Confirmation = {
  title: string;
  message: string;
  confirmLabel: string;
};

export async function confirmAction({ title, message, confirmLabel }: Confirmation): Promise<boolean> {
  if (Platform.OS === "web") {
    return typeof window !== "undefined" && window.confirm(`${title}\n\n${message}`);
  }

  return new Promise((resolve) => {
    Alert.alert(
      title,
      message,
      [
        { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
        { text: confirmLabel, style: "destructive", onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}
