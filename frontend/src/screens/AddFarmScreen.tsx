import React, { useCallback, useEffect, useRef, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import * as Location from "expo-location";
import { router, useFocusEffect } from "expo-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Controller, useForm, useWatch } from "react-hook-form";
import { KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { z } from "zod";

import { FarmMap } from "@/components/farm-map";
import { AppScreen } from "@/components/screen";
import { AppButton, Card, FieldInput, SectionHeader } from "@/components/ui";
import { useToast } from "@/components/toast";
import { farmerFarmsKey } from "@/hooks/use-farmer-data";
import { createFarm } from "@/services/api";
import { useAppStore } from "@/store/appStore";
import { palette } from "@/theme/agriculture";
import { calendarDay } from "@/utils/farmDates";
import { parseCoordinate, parseFarmLocation } from "@/utils/farmInputs";

const emptyLocation = { latitude: "", longitude: "" };

const farmSchema = z.object({
  user_id: z.string().min(1),
  farm_name: z.string().trim().min(2, "Enter farm name").max(100, "Use at most 100 characters."),
  crop_name: z.string().trim().min(1, "Enter or suggest crop name").max(100, "Use at most 100 characters."),
  area: z.object({
    value: z.string().trim().refine((value) => Number.isFinite(Number(value)) && Number(value) > 0, "Area must be greater than 0").transform(Number),
    unit: z.enum(["acre", "hectare"]),
  }),
  location: z.object({
    latitude: z.string().refine((value) => parseCoordinate(value, 90) !== null, "Enter a latitude between −90 and 90."),
    longitude: z.string().refine((value) => parseCoordinate(value, 180) !== null, "Enter a longitude between −180 and 180."),
  }).superRefine((value, context) => {
    if (parseCoordinate(value.latitude, 90) === 0 && parseCoordinate(value.longitude, 180) === 0) {
      context.addIssue({ code: "custom", path: ["latitude"], message: "Choose a farm location other than 0, 0." });
    }
  }).transform((value) => ({ latitude: Number(value.latitude), longitude: Number(value.longitude) })),
  soil_type: z.string().trim().max(100, "Use at most 100 characters.").optional(),
  irrigation_type: z.string().trim().max(100, "Use at most 100 characters.").optional(),
  planting_date: z.string().trim().refine((value) => !value || calendarDay(value) !== null, "Enter a valid date in YYYY-MM-DD format.").optional(),
  description: z.string().trim().max(2000, "Use at most 2000 characters.").optional(),
});

type FormInput = z.input<typeof farmSchema>;

export function AddFarmScreen() {
  const toast = useToast();
  const auth = useAppStore((state) => state.auth);
  const queryClient = useQueryClient();
  const [gpsPending, setGpsPending] = useState(false);
  const locationRevision = useRef(0);
  const gpsRequest = useRef(false);
  const submitting = useRef(false);
  const submitted = useRef(false);
  const [defaults] = useState(() => {
    const draft = useAppStore.getState().addFarmDraft;
    return {
      ...draft,
      user_id: auth.userId,
      location: draft.location ?? emptyLocation,
      soil_type: draft.soil_type ?? "",
      irrigation_type: draft.irrigation_type ?? "",
      planting_date: draft.planting_date ?? "",
      description: draft.description ?? "",
    };
  });
  const { control, handleSubmit, subscribe, getValues, setValue, formState } = useForm<FormInput, unknown, z.output<typeof farmSchema>>({
    resolver: zodResolver(farmSchema),
    defaultValues: defaults,
  });

  const coordinateFields = useWatch({ control, name: "location" });
  const selectedLocation = parseFarmLocation(coordinateFields?.latitude ?? "", coordinateFields?.longitude ?? "");

  useFocusEffect(useCallback(() => {
    const draftCrop = useAppStore.getState().addFarmDraft.crop_name;
    if (draftCrop !== getValues("crop_name")) setValue("crop_name", draftCrop);
    return () => { locationRevision.current += 1; };
  }, [getValues, setValue]));

  useEffect(() => subscribe({
    formState: { values: true },
    callback: ({ values }) => {
      if (submitted.current || useAppStore.getState().auth.accessToken !== auth.accessToken) return;
      const location = values.location;
      useAppStore.getState().updateFarmDraft({
        ...values,
        location: location?.latitude || location?.longitude ? location : null,
      });
    },
  }), [auth.accessToken, subscribe]);

  const setFarmLocation = useCallback((latitude: number, longitude: number) => {
    locationRevision.current += 1;
    setValue("location", { latitude: String(latitude), longitude: String(longitude) }, { shouldDirty: true, shouldValidate: true });
  }, [setValue]);

  const requestLocation = async () => {
    if (gpsRequest.current) return;
    gpsRequest.current = true;
    setGpsPending(true);
    const revision = ++locationRevision.current;
    try {
      let coordinates: { latitude: number; longitude: number };
      if (Platform.OS === "web") {
        if (!navigator.geolocation) throw new Error("GPS is unavailable.");
        const position = await new Promise<GeolocationPosition>((resolve, reject) =>
          navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 15000 }));
        coordinates = position.coords;
      } else {
        const { granted } = await Location.requestForegroundPermissionsAsync();
        if (!granted) throw new Error("Location permission was denied.");
        if (revision !== locationRevision.current) return;
        const position = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High })
          .catch(() => Location.getLastKnownPositionAsync());
        if (!position) throw new Error("GPS is unavailable.");
        coordinates = position.coords;
      }
      if (revision === locationRevision.current) setFarmLocation(coordinates.latitude, coordinates.longitude);
    } catch {
      if (revision === locationRevision.current) toast.show("Current location is unavailable. Choose it on the map or enter coordinates.", "error");
    } finally {
      gpsRequest.current = false;
      setGpsPending(false);
    }
  };

  const mutation = useMutation({
    mutationFn: createFarm,
    onSuccess: () => {
      if (useAppStore.getState().auth.accessToken !== auth.accessToken) return;
      submitted.current = true;
      useAppStore.getState().resetFarmDraft(auth.userId);
      void queryClient.invalidateQueries({ queryKey: farmerFarmsKey(auth.userId) });
      toast.show("Farm saved successfully.", "success");
      router.replace("/farms");
    },
    onError: (error) => toast.show(error.message || "Unable to save farm.", "error"),
    onSettled: () => { submitting.current = false; },
  });

  const save = () => handleSubmit((payload) => {
    if (submitting.current || submitted.current) return;
    submitting.current = true;
    const idempotencyKey = useAppStore.getState().getFarmSubmissionKey(JSON.stringify(payload));
    mutation.mutate({ payload, idempotencyKey });
  })();

  return (
    <AppScreen withNav>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.form}>
        <SectionHeader title="Add Farm" caption="Choose your farm location by tapping the map, using GPS, or entering coordinates." />
        <Card style={styles.formCard}>
          <Controller control={control} name="farm_name" render={({ field, fieldState }) => (
            <FieldInput label="Farm Name" maxLength={100} value={field.value} onChangeText={field.onChange} error={fieldState.error?.message} />
          )} />
          <Controller control={control} name="crop_name" render={({ field, fieldState }) => (
            <FieldInput label="Crop Name" maxLength={100} value={field.value} onChangeText={field.onChange} error={fieldState.error?.message}
              right={<AppButton title="Suggest" variant="secondary" icon={<Text style={styles.suggestIcon}>AI</Text>} onPress={() => router.push({ pathname: "/predict-crop", params: { from: "add-farm" } })} style={styles.suggestButton} />} />
          )} />

          <View style={styles.row}>
            <Controller control={control} name="area.value" render={({ field, fieldState }) => (
              <FieldInput label="Area" value={field.value} onChangeText={field.onChange} keyboardType="decimal-pad" error={fieldState.error?.message} style={styles.flexInput} />
            )} />
            <Controller control={control} name="area.unit" render={({ field }) => (
              <View style={styles.unitField} accessibilityRole="radiogroup" accessibilityLabel="Area unit">
                <Text style={styles.locationHint}>Area unit</Text>
                <View style={styles.row}>
                  {(["acre", "hectare"] as const).map((unit) => (
                    <Pressable key={unit} accessibilityRole="radio" accessibilityState={{ checked: field.value === unit }}
                      onPress={() => field.onChange(unit)} style={[styles.unitChoice, field.value === unit && styles.selectedUnit]}>
                      <Text style={styles.locationTitle}>{unit === "acre" ? "Acre" : "Hectare"}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            )} />
          </View>

          <Controller control={control} name="soil_type" render={({ field, fieldState }) => (
            <FieldInput label="Soil Type" maxLength={100} error={fieldState.error?.message} value={field.value} onChangeText={field.onChange} />
          )} />
          <Controller control={control} name="irrigation_type" render={({ field, fieldState }) => (
            <FieldInput label="Irrigation Type" maxLength={100} error={fieldState.error?.message} value={field.value} onChangeText={field.onChange} />
          )} />
          <Controller control={control} name="planting_date" render={({ field, fieldState }) => (
            <FieldInput label="Planting Date" placeholder="YYYY-MM-DD" value={field.value} onChangeText={field.onChange} error={fieldState.error?.message} />
          )} />
          <Controller control={control} name="description" render={({ field, fieldState }) => (
            <FieldInput label="Description" maxLength={2000} error={fieldState.error?.message} value={field.value} onChangeText={field.onChange} multiline />
          )} />

          <View style={styles.locationSection}>
            <View style={styles.locationHeader}>
              <View style={styles.flexInput}>
                <Text style={styles.locationTitle}>Farm Location</Text>
                <Text style={styles.locationHint}>{selectedLocation ? "Farm location selected" : "No location chosen"}</Text>
              </View>
              <AppButton title="Use GPS" variant="secondary" loading={gpsPending} onPress={requestLocation} style={styles.gpsButton} />
            </View>
            <View style={styles.row}>
              {(["latitude", "longitude"] as const).map((name) => (
                <Controller key={name} control={control} name={`location.${name}`} render={({ field, fieldState }) => (
                  <FieldInput label={name === "latitude" ? "Latitude" : "Longitude"} value={field.value}
                    onChangeText={(value) => { locationRevision.current += 1; field.onChange(value); }}
                    keyboardType={Platform.OS === "ios" ? "numbers-and-punctuation" : "default"}
                    error={fieldState.error?.message} style={styles.flexInput} />
                )} />
              ))}
            </View>
            <FarmMap location={selectedLocation} onLocationChange={setFarmLocation} />
          </View>

          <AppButton title="Save Farm" loading={mutation.isPending || formState.isSubmitting} onPress={save} />
        </Card>
      </KeyboardAvoidingView>
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  form: {
    gap: 16,
  },
  formCard: {
    gap: 16,
  },
  row: {
    flexDirection: "row",
    gap: 12,
    flexWrap: "wrap",
  },
  flexInput: {
    minWidth: 0,
    flex: 1,
  },
  suggestButton: {
    minHeight: 44,
    borderRadius: 14,
    marginRight: 5,
  },
  unitField: { gap: 6 },
  unitChoice: { minHeight: 44, justifyContent: "center", paddingHorizontal: 10, borderWidth: 1, borderColor: palette.border, borderRadius: 14 },
  selectedUnit: { backgroundColor: palette.lightGreen, borderColor: palette.primary },
  locationSection: {
    gap: 12,
    borderRadius: 18,
    backgroundColor: "rgba(234, 246, 231, 0.62)",
    borderWidth: 1,
    borderColor: "#DDEEDD",
    padding: 12,
  },
  locationHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    flexWrap: "wrap",
  },
  locationTitle: {
    color: palette.text,
    fontSize: 15,
    fontWeight: "900",
  },
  locationHint: {
    color: palette.muted,
    fontSize: 12,
    fontWeight: "700",
    marginTop: 3,
  },
  gpsButton: {
    minHeight: 42,
    borderRadius: 14,
    paddingHorizontal: 14,
  },
  locationBox: {
    minHeight: 52,
    borderRadius: 16,
    backgroundColor: "rgba(234, 246, 231, 0.62)",
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.68)",
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
  },
  locationText: {
    color: palette.primary,
    fontWeight: "800",
  },
  permission: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 16,
  },
  permissionIcon: {
    color: palette.primary,
    fontSize: 24,
    fontWeight: "900",
  },
  suggestIcon: {
    color: palette.primary,
    fontWeight: "900",
  },
  locationIcon: {
    color: palette.primary,
    fontSize: 12,
    fontWeight: "900",
  },
  permissionTitle: {
    color: palette.text,
    fontSize: 24,
    fontWeight: "900",
    textAlign: "center",
  },
  permissionText: {
    color: palette.muted,
    textAlign: "center",
    lineHeight: 22,
    fontWeight: "600",
  },
});
