import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { Platform } from "react-native";
import { decodedPhotoBytes } from "./photoSize";

export type PreparedPhoto = { uri: string; base64: string };

const maxPhotoBytes = 2 * 1024 * 1024;
const longestSide = 1200;

export async function pickPhotos(limit = 1): Promise<PreparedPhoto[]> {
  if (limit < 1) return [];
  if (Platform.OS === "ios") {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) throw new Error("Allow photo access in settings to share a photo.");
  }

  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ["images"],
    allowsMultipleSelection: limit > 1,
    selectionLimit: limit,
  });
  if (result.canceled) return [];

  const photos: PreparedPhoto[] = [];
  for (const asset of result.assets.slice(0, limit)) {
    photos.push(await preparePhoto(asset));
  }
  return photos;
}

async function preparePhoto(asset: ImagePicker.ImagePickerAsset): Promise<PreparedPhoto> {
  const context = ImageManipulator.manipulate(asset.uri);
  try {
    if (Math.max(asset.width, asset.height) > longestSide) {
      context.resize(asset.width >= asset.height ? { width: longestSide } : { height: longestSide });
    }
    const image = await context.renderAsync();
    try {
      for (const compress of [0.85, 0.65, 0.45, 0.25]) {
        const saved = await image.saveAsync({ compress, format: SaveFormat.JPEG, base64: true });
        if (saved.base64 && decodedPhotoBytes(saved.base64) <= maxPhotoBytes) {
          return { uri: saved.uri, base64: saved.base64 };
        }
      }
    } finally {
      image.release();
    }
  } finally {
    context.release();
  }
  throw new Error("This photo could not be prepared within the 2 MB limit.");
}
