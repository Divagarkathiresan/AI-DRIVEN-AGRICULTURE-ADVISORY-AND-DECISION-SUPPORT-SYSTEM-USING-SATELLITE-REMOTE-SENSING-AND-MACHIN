import React, { useRef, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { router, useLocalSearchParams } from "expo-router";
import { useMutation } from "@tanstack/react-query";
import { Controller, useForm } from "react-hook-form";
import { StyleSheet, Text, View } from "react-native";
import { z } from "zod";

import { AppScreen } from "@/components/screen";
import { Illustration } from "@/components/illustrations";
import { AppButton, Card, FieldInput, RotatingSquareLoader, SectionHeader } from "@/components/ui";
import { useToast } from "@/components/toast";
import { predictCrop } from "@/services/api";
import { useAppStore } from "@/store/appStore";
import { palette } from "@/theme/agriculture";
import type { CropPredictionInput } from "@/types/domain";

const numericField = (min: number, max: number) =>
  z.preprocess((value) => typeof value === "string" && value.trim() === "" ? undefined : value,
    z.coerce.number({ error: "Enter a number." }).min(min, `Enter at least ${min}.`).max(max, `Enter at most ${max}.`));

const recommendationSchema = z.object({
  N: numericField(0, 500),
  P: numericField(0, 500),
  K: numericField(0, 500),
  temperature: numericField(-10, 60),
  humidity: numericField(0, 100),
  ph: numericField(0, 14),
  rainfall: numericField(0, 5000),
});

const fields: { key: keyof Omit<CropPredictionInput, "phone">; label: string; unit: string; placeholder: string }[] = [
  { key: "N", label: "Nitrogen", unit: "kg/ha", placeholder: "90" },
  { key: "P", label: "Phosphorus", unit: "kg/ha", placeholder: "42" },
  { key: "K", label: "Potassium", unit: "kg/ha", placeholder: "43" },
  { key: "temperature", label: "Temperature", unit: "deg C", placeholder: "20.8" },
  { key: "humidity", label: "Humidity", unit: "%", placeholder: "82" },
  { key: "ph", label: "Soil pH", unit: "pH", placeholder: "6.5" },
  { key: "rainfall", label: "Rainfall", unit: "mm", placeholder: "202" },
];

type RecommendationForm = z.infer<typeof recommendationSchema>;

export function CropRecommendationScreen() {
  const { from } = useLocalSearchParams<{ from?: string }>();
  const toast = useToast();
  const auth = useAppStore((state) => state.auth);
  const result = useAppStore((state) => state.predictionResult);
  const setResult = useAppStore((state) => state.setPredictionResult);
  const updateDraft = useAppStore((state) => state.updateFarmDraft);
  const [submitted, setSubmitted] = useState(false);
  const submitting = useRef(false);
  const { control, handleSubmit, formState } = useForm<RecommendationForm>({
    resolver: zodResolver(recommendationSchema) as never,
    defaultValues: {},
  });

  const mutation = useMutation({
    mutationFn: (values: RecommendationForm) =>
      predictCrop({ ...values, phone: auth.phone || undefined }),
    onSuccess: (data) => {
      if (useAppStore.getState().auth.accessToken === auth.accessToken) {
        setSubmitted(true);
        setResult(data);
      }
    },
    onError: (error: Error) => toast.show(error.message || "Unable to predict crop.", "error"),
    onSettled: () => { submitting.current = false; },
  });

  const confidence = typeof result?.confidence === "number" ? Math.round(result.confidence * 100) : null;

  const accept = () => {
    if (result?.recommended_crop) {
      updateDraft({ crop_name: result.recommended_crop });
    }
    if (from === "add-farm" && router.canGoBack()) router.back();
    else router.replace("/add-farm");
  };

  const reject = () => {
    setResult(null);
    if (from === "add-farm" && router.canGoBack()) router.back();
    else router.replace("/add-farm");
  };

  return (
    <AppScreen withNav>
      <SectionHeader title="Crop Recommendation" caption="Enter soil, weather, and environmental values for the AI crop model." />
      <Card style={styles.heroCard}>
        <Illustration name="crop-recommendation" height={190} />
        <Text style={styles.cropHeroTitle}>AI-Powered Crop Recommendations</Text>
        <Text style={styles.cropHeroText}>Get the best crop suggestions based on your soil, weather & environment.</Text>
      </Card>
      <Card style={styles.formCard}>
        <Text style={styles.groupTitle}>Soil Nutrients</Text>
        {fields.slice(0, 3).map((field) => (
          <Controller
            key={field.key}
            control={control}
            name={field.key}
            render={({ field: controllerField, fieldState }) => (
              <FieldInput
                label={`${field.label} (${field.unit})`}
                value={String(controllerField.value ?? "")}
                onChangeText={controllerField.onChange}
                placeholder={field.placeholder}
                keyboardType="decimal-pad"
                error={fieldState.error?.message}
              />
            )}
          />
        ))}
        <Text style={styles.groupTitle}>Environmental Factors</Text>
        {fields.slice(3).map((field) => (
          <Controller
            key={field.key}
            control={control}
            name={field.key}
            render={({ field: controllerField, fieldState }) => (
              <FieldInput
                label={`${field.label} (${field.unit})`}
                value={String(controllerField.value ?? "")}
                onChangeText={controllerField.onChange}
                placeholder={field.placeholder}
                keyboardType="decimal-pad"
                error={fieldState.error?.message}
              />
            )}
          />
        ))}
        <AppButton
          title="Get Recommendation"
          loading={mutation.isPending || formState.isSubmitting}
          onPress={() => handleSubmit((values) => {
            if (submitting.current) return;
            submitting.current = true;
            setSubmitted(false);
            mutation.mutate(values);
          })()}
        />
      </Card>

      {mutation.isPending ? (
        <Card style={styles.loadingCard}>
          <RotatingSquareLoader />
          <Text style={styles.loadingText}>Running crop intelligence</Text>
        </Card>
      ) : null}

      {submitted && result ? (
        <Card style={styles.resultCard}>
          <Illustration name="smart-advisory" height={160} />
          <Text style={styles.resultLabel}>Predicted Crop</Text>
          <Text style={styles.cropName}>{result.recommended_crop || "Unavailable"}</Text>
          <Info label="Confidence" value={confidence === null ? "Unavailable" : `${confidence}%`} />
          {confidence !== null && (
            <View style={styles.progressTrack}>
              <View style={[styles.progressFill, { width: `${confidence}%` }]} />
            </View>
          )}
          <View style={styles.actions}>
            <AppButton title="I am OK" onPress={accept} style={styles.action} />
            <AppButton title="No" variant="secondary" onPress={reject} style={styles.action} />
          </View>
        </Card>
      ) : null}
    </AppScreen>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.infoRow}>
      <Text style={styles.infoLabel}>{label}</Text>
      <Text style={styles.infoValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  heroCard: {
    gap: 8,
    backgroundColor: palette.mint,
  },
  cropHeroTitle: {
    color: palette.text,
    fontSize: 24,
    fontWeight: "900",
  },
  cropHeroText: {
    color: palette.muted,
    marginTop: 6,
    fontWeight: "700",
    lineHeight: 20,
  },
  formCard: {
    gap: 14,
  },
  loadingCard: {
    minHeight: 190,
    alignItems: "center",
    justifyContent: "center",
    gap: 22,
  },
  loadingText: {
    color: palette.muted,
    fontWeight: "800",
  },
  resultCard: {
    gap: 13,
  },
  groupTitle: {
    color: palette.text,
    fontSize: 16,
    fontWeight: "900",
    marginTop: 2,
  },
  progressTrack: {
    height: 10,
    borderRadius: 999,
    overflow: "hidden",
    backgroundColor: "#E4EFE1",
  },
  progressFill: {
    height: 10,
    borderRadius: 999,
    backgroundColor: palette.primary,
  },
  resultLabel: {
    color: palette.secondary,
    fontWeight: "900",
    textTransform: "uppercase",
    fontSize: 12,
  },
  cropName: {
    color: palette.primary,
    fontSize: 32,
    fontWeight: "900",
    textTransform: "capitalize",
  },
  infoRow: {
    borderRadius: 14,
    backgroundColor: "rgba(234, 246, 231, 0.62)",
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.66)",
    padding: 12,
    gap: 4,
  },
  infoLabel: {
    color: palette.text,
    fontWeight: "900",
    fontSize: 13,
  },
  infoValue: {
    color: palette.muted,
    fontWeight: "700",
  },
  actions: {
    flexDirection: "row",
    gap: 12,
    flexWrap: "wrap",
  },
  action: {
    flex: 1,
  },
});
