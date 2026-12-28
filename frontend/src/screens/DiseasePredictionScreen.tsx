import React, { useRef, useState } from "react";
import * as ImagePicker from "expo-image-picker";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import { File as NativeFile } from "expo-file-system";
import { useMutation } from "@tanstack/react-query";
import { Image, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { AlertTriangle, Camera, CheckCircle2, ImagePlus, ShieldAlert, Stethoscope } from "lucide-react-native";

import { AppScreen } from "@/components/screen";
import { AppButton, Card, RotatingSquareLoader, SectionHeader } from "@/components/ui";
import { useToast } from "@/components/toast";
import { predictDisease } from "@/services/api";
import { diseaseImageResize, MAX_DISEASE_IMAGE_BYTES } from "@/utils/diseaseImage";
import { palette, radius } from "@/theme/agriculture";

const fallbackReliabilityNotice = "The model was trained on photos of single leaves against a plain background. It correctly assessed about 1 in 4 field photos in testing. Confirm with a local agriculture officer before treating your crop.";

async function preparePhoto(photo: ImagePicker.ImagePickerAsset): Promise<Parameters<typeof predictDisease>[0]> {
  const web = Platform.OS === "web";
  const bytes = photo.fileSize ?? photo.file?.size ?? (web
    ? (await (await fetch(photo.uri)).blob()).size
    : new NativeFile(photo.uri).size);
  const resize = diseaseImageResize(photo.width, photo.height, bytes, photo.mimeType);
  if (!resize) return photo;

  const context = ImageManipulator.manipulate(photo.uri);
  try {
    if (resize.width || resize.height) context.resize(resize);
    const image = await context.renderAsync();
    try {
      const compressed = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.8 });
      const compressedBytes = web ? (await (await fetch(compressed.uri)).blob()).size : new NativeFile(compressed.uri).size;
      if (!compressedBytes || compressedBytes > MAX_DISEASE_IMAGE_BYTES || compressed.width * compressed.height > 40_000_000) {
        throw new Error("Use a smaller JPEG, PNG, or WebP photo.");
      }
      return { uri: compressed.uri, fileName: "leaf-image.jpg", mimeType: "image/jpeg" };
    } finally {
      image.release();
    }
  } finally {
    context.release();
  }
}

export function DiseasePredictionScreen() {
  const toast = useToast();
  const [selectedImage, setSelectedImage] = useState<ImagePicker.ImagePickerAsset | null>(null);
  const [pickerActive, setPickerActive] = useState(false);
  const currentPhoto = useRef<ImagePicker.ImagePickerAsset | null>(null);
  const pendingPhoto = useRef<ImagePicker.ImagePickerAsset | null>(null);
  const picking = useRef(false);

  const mutation = useMutation({
    mutationFn: async (photo: ImagePicker.ImagePickerAsset) => {
      const prepared = await preparePhoto(photo);
      if (currentPhoto.current !== photo) return null;
      return predictDisease(prepared);
    },
    onSettled: (_data, _error, photo) => {
      if (pendingPhoto.current === photo) pendingPhoto.current = null;
    },
  });

  const chooseImage = async (camera: boolean) => {
    if (picking.current) return;
    picking.current = true;
    setPickerActive(true);
    try {
      if (Platform.OS !== "web") {
        if (camera) {
          const permission = await ImagePicker.requestCameraPermissionsAsync();
          if (!permission.granted) throw new Error("Camera permission is needed to take a leaf photo.");
        } else if (Platform.OS === "ios") {
          const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
          if (!permission.granted) throw new Error("Photo library permission is needed to choose a leaf image.");
        }
      }
      const options: ImagePicker.ImagePickerOptions = { mediaTypes: ["images"], allowsEditing: false, quality: 1 };
      const response = await (camera ? ImagePicker.launchCameraAsync(options) : ImagePicker.launchImageLibraryAsync(options));
      const photo = response.canceled ? undefined : response.assets[0];
      if (photo) {
        currentPhoto.current = photo;
        setSelectedImage(photo);
        mutation.reset();
      }
    } catch (error) {
      const message = error instanceof Error && error.message.endsWith(".") && error.message.includes("permission is needed")
        ? error.message : camera ? "Unable to open the camera. Check camera access or choose a photo." : "Unable to open the photo library. Check photo access and try again.";
      toast.show(message, "error");
    } finally {
      picking.current = false;
      setPickerActive(false);
    }
  };

  const result = mutation.variables === selectedImage ? mutation.data : null;
  const error = mutation.variables === selectedImage ? mutation.error : null;
  const confidence = result?.confidence ?? result?.risk_assessment?.confidence;
  const riskLevel = result?.risk_level ?? result?.risk_assessment?.risk_level;
  const baseRisk = result?.risk_assessment?.base_risk;
  const recommendations = result?.risk_assessment?.recommendations || [];
  const rawExplanation = result?.explanation?.explanation_image;
  const explanationImage = rawExplanation && `data:image/jpeg;base64,${rawExplanation}`;

  return (
    <AppScreen withNav>
      <SectionHeader title="Disease Prediction" caption="Upload a crop leaf image and review disease risk, symptoms, and treatment guidance." />

      <Card style={styles.uploadCard}>
        <Pressable style={styles.imagePicker} accessibilityRole="button" accessibilityLabel="Choose leaf photo" disabled={pickerActive} onPress={() => chooseImage(false)}>
          {selectedImage ? (
            <Image source={{ uri: selectedImage.uri }} style={styles.previewImage} resizeMode="cover" />
          ) : (
            <View style={styles.emptyPreview}>
              <ImagePlus size={34} color={palette.primary} strokeWidth={2.2} />
              <Text style={styles.emptyTitle}>Select Leaf Image</Text>
              <Text style={styles.emptyText}>Choose a clear image from your device</Text>
            </View>
          )}
        </Pressable>

        <View style={styles.uploadActions}>
          <AppButton title={selectedImage ? "Change Image" : "Upload Image"} variant="secondary" disabled={pickerActive} onPress={() => chooseImage(false)} icon={<ImagePlus size={18} color={palette.primary} />} style={styles.actionButton} />
          <AppButton title="Take Photo" variant="secondary" disabled={pickerActive} onPress={() => chooseImage(true)} icon={<Camera size={18} color={palette.primary} />} style={styles.actionButton} />
          <AppButton title="Predict Disease" loading={mutation.isPending} disabled={!selectedImage || pickerActive} onPress={() => {
            if (!selectedImage || pendingPhoto.current === selectedImage) return;
            pendingPhoto.current = selectedImage;
            mutation.mutate(selectedImage);
          }} icon={<Stethoscope size={18} color="#FFFFFF" />} style={styles.actionButton} />
        </View>
      </Card>

      {mutation.isPending ? (
        <Card style={styles.loadingCard}>
          <RotatingSquareLoader />
          <Text style={styles.loadingText}>Analyzing leaf health</Text>
        </Card>
      ) : null}

      {error && <Card><Text accessibilityRole="alert" style={styles.paragraph}>{error.message}</Text></Card>}
      {result?.status === "unable_to_assess" ? (
        <Card style={styles.resultCard}>
          <Text style={styles.diseaseName}>Unable to assess this photo</Text>
          {result.message && <Text style={styles.paragraph}>{result.message}</Text>}
          <Text style={styles.notice}>{result.reliability_notice || fallbackReliabilityNotice}</Text>
        </Card>
      ) : result?.status === "ok" ? (
        <Card style={styles.resultCard}>
          <View style={styles.resultHeader}>
            <View style={[styles.riskIcon, riskLevel === "High" ? styles.highRisk : riskLevel === "Medium" ? styles.mediumRisk : styles.lowRisk]}>
              {riskLevel === "High" ? <ShieldAlert size={22} color="#FFFFFF" /> : riskLevel === "Medium" ? <AlertTriangle size={22} color="#FFFFFF" /> : <CheckCircle2 size={22} color="#FFFFFF" />}
            </View>
            <View style={styles.resultTitleWrap}>
              <Text style={styles.resultLabel}>Predicted Disease</Text>
              <Text style={styles.diseaseName}>{(result.disease || result.predicted_class || "Unavailable").replace(/_+/g, " ")}</Text>
            </View>
          </View>

          <Text style={styles.notice}>{result.reliability_notice || fallbackReliabilityNotice}</Text>
          <View style={styles.metricsGrid}>
            <Metric label="Crop" value={result.crop || "Unavailable"} />
            <Metric label="Confidence" value={typeof confidence === "number" && Number.isFinite(confidence) ? `${Math.round(confidence * 100)}%` : "Unavailable"} />
            <Metric label="Risk Level" value={riskLevel || "Unavailable"} tone={riskLevel} />
            <Metric label="Base Risk" value={baseRisk || "Unavailable"} tone={baseRisk} />
          </View>

          {explanationImage ? (
            <View style={styles.explanationWrap}>
              <Text style={styles.blockTitle}>Visual Explanation</Text>
              <Image source={{ uri: explanationImage }} style={styles.explanationImage} resizeMode="cover" />
            </View>
          ) : null}

          <InfoBlock title="Description" text={result.disease_info?.description} />
          <ListBlock title="Symptoms" items={result.disease_info?.symptoms} />
          <ListBlock title="Solutions" items={result.disease_info?.solutions} />
          <ListBlock title="Prevention" items={result.disease_info?.prevention} />
          <ListBlock title="Recommendations" items={recommendations} highlight />
        </Card>
      ) : null}
    </AppScreen>
  );
}

function Metric({ label, value, tone }: { label: string; value: string; tone?: string }) {
  const toneStyle = tone === "High" ? styles.metricDanger : tone === "Medium" ? styles.metricWarning : tone === "Low" ? styles.metricSuccess : undefined;
  return (
    <View style={styles.metric}>
      <Text style={styles.metricLabel}>{label}</Text>
      <Text style={[styles.metricValue, toneStyle]} numberOfLines={2}>{value}</Text>
    </View>
  );
}

function InfoBlock({ title, text }: { title: string; text?: string }) {
  if (!text) return null;
  return (
    <View style={styles.infoBlock}>
      <Text style={styles.blockTitle}>{title}</Text>
      <Text style={styles.paragraph}>{text}</Text>
    </View>
  );
}

function ListBlock({ title, items, highlight = false }: { title: string; items?: string[]; highlight?: boolean }) {
  if (!items?.length) return null;
  return (
    <View style={styles.infoBlock}>
      <Text style={styles.blockTitle}>{title}</Text>
      <View style={styles.list}>
        {items.map((item, index) => (
          <View key={`${title}-${index}-${item}`} style={[styles.listItem, highlight && styles.highlightItem]}>
            <Text style={styles.bullet}>•</Text>
            <Text style={styles.listText}>{item}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  uploadCard: {
    gap: 16,
  },
  imagePicker: {
    minHeight: 240,
    borderRadius: radius.lg,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: palette.border,
    backgroundColor: palette.mint,
  },
  previewImage: {
    width: "100%",
    height: 260,
  },
  emptyPreview: {
    minHeight: 240,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    padding: 22,
  },
  emptyTitle: {
    color: palette.text,
    fontSize: 20,
    fontWeight: "900",
  },
  emptyText: {
    color: palette.muted,
    fontWeight: "700",
    textAlign: "center",
  },
  uploadActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
  },
  actionButton: {
    flex: 1,
    minWidth: 150,
  },
  loadingCard: {
    minHeight: 170,
    alignItems: "center",
    justifyContent: "center",
    gap: 18,
  },
  loadingText: {
    color: palette.muted,
    fontWeight: "800",
  },
  resultCard: {
    gap: 18,
  },
  resultHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  riskIcon: {
    width: 48,
    height: 48,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  highRisk: {
    backgroundColor: palette.danger,
  },
  mediumRisk: {
    backgroundColor: palette.warning,
  },
  lowRisk: {
    backgroundColor: palette.success,
  },
  resultTitleWrap: {
    flex: 1,
    minWidth: 0,
  },
  resultLabel: {
    color: palette.secondary,
    fontWeight: "900",
    textTransform: "uppercase",
    fontSize: 12,
  },
  diseaseName: {
    color: palette.text,
    fontSize: 24,
    fontWeight: "900",
    textTransform: "capitalize",
  },
  metricsGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
  },
  metric: {
    flexGrow: 1,
    flexBasis: "47%",
    minHeight: 78,
    borderRadius: radius.md,
    backgroundColor: "rgba(234, 246, 231, 0.62)",
    borderWidth: 1,
    borderColor: "#D8ECD6",
    padding: 12,
    gap: 6,
  },
  metricLabel: {
    color: palette.muted,
    fontSize: 12,
    fontWeight: "800",
    textTransform: "uppercase",
  },
  metricValue: {
    color: palette.text,
    fontSize: 16,
    fontWeight: "900",
  },
  metricDanger: {
    color: palette.danger,
  },
  metricWarning: {
    color: "#A46C00",
  },
  metricSuccess: {
    color: palette.success,
  },
  explanationWrap: {
    gap: 10,
  },
  explanationImage: {
    width: "100%",
    height: 230,
    borderRadius: radius.lg,
    backgroundColor: palette.mint,
  },
  infoBlock: {
    gap: 9,
  },
  blockTitle: {
    color: palette.text,
    fontSize: 17,
    fontWeight: "900",
  },
  notice: {
    color: palette.text,
    fontSize: 14,
    fontWeight: "700",
    lineHeight: 20,
    padding: 12,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: palette.warning,
    backgroundColor: "#FFF8E6",
  },
  paragraph: {
    color: palette.muted,
    fontSize: 15,
    fontWeight: "600",
    lineHeight: 22,
  },
  list: {
    gap: 8,
  },
  listItem: {
    flexDirection: "row",
    gap: 9,
    borderRadius: radius.md,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: palette.border,
    padding: 12,
  },
  highlightItem: {
    backgroundColor: "#FFF8E7",
    borderColor: "#F4D999",
  },
  bullet: {
    color: palette.primary,
    fontSize: 18,
    fontWeight: "900",
    lineHeight: 22,
  },
  listText: {
    flex: 1,
    color: palette.muted,
    fontSize: 14,
    fontWeight: "700",
    lineHeight: 21,
  },
});
