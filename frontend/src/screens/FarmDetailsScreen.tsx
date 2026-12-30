import React, { useEffect, useMemo, useRef, useState } from "react";
import { router, useLocalSearchParams } from "expo-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Bell, ChevronDown, ChevronLeft, ChevronRight, Leaf, MapPin, X } from "@/components/icons";
import { Animated, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import Svg, { Circle, G, Line, Path, Polyline, Rect, Text as SvgText } from "react-native-svg";

import { AppScreen } from "@/components/screen";
import { Illustration } from "@/components/illustrations";
import { AnimatedCard, AppButton, Card, FieldInput, RefreshNote, SectionHeader } from "@/components/ui";
import {
  calculateCarbonCredit,
  carbonPractices,
  fetchFarmIrrigationBulk,
  predictMarketPrice,
  type CarbonPracticeInputs,
  type CarbonCreditResult,
} from "@/services/api";
import { useFarmerFarms, useFarmReport, useFarmReports } from "@/hooks/use-farmer-data";
import { useAppStore } from "@/store/appStore";
import { palette } from "@/theme/agriculture";
import { formatCropName, getCropLifecycle, getExpectedStageForDay, getHarvestStatus } from "@/constants/cropLifecycle";
import { formatFarmArea } from "@/utils/farmInputs";
import { cropDayOnDate, formatCalendarDate, indiaDateString, indiaPlantingDate, validateReportRange } from "@/utils/farmDates";
import type { AreaUnit, IrrigationReport } from "@/types/domain";

const placeholder = "Unavailable";
const DAYS_PER_PAGE = 5;

type HealthPoint = {
  day?: number | null;
  date?: string | null;
  score: number;
};

const supportedCrops = ["Tomato", "Potato", "Pepper"] as const;

function supportedCrop(crop?: string) {
  return supportedCrops.find((item) => item.toLowerCase() === crop?.trim().toLowerCase());
}

export function FarmDetailsScreen() {
  const params = useLocalSearchParams<{ farmId?: string; backToFarms?: string; reportFilter?: string }>();
  const farmId = Array.isArray(params.farmId) ? params.farmId[0] : params.farmId;
  const reportFilterParam = Array.isArray(params.reportFilter) ? params.reportFilter[0] : params.reportFilter;
  const backToFarmsParam = Array.isArray(params.backToFarms) ? params.backToFarms[0] : params.backToFarms;
  const todayReportDate = indiaDateString();
  const farms = useFarmerFarms();
  const farm = farms.data?.find((item) => (item._id || item.id) === farmId);
  const { data, error, isLoading, refetch } = useFarmReport(farm ? farmId : undefined, todayReportDate);
  const dailyReports = useFarmReports(farm ? farmId : undefined);
  const [marketDialogVisible, setMarketDialogVisible] = useState(false);
  const [carbonDialogVisible, setCarbonDialogVisible] = useState(false);
  const [shownHarvestId, setShownHarvestId] = useState<string | null>(null);
  const accessToken = useAppStore((state) => state.auth.accessToken);
  const addHarvestNotification = useAppStore((state) => state.addHarvestNotification);
  const unreadNotifications = useAppStore((state) => state.notifications.filter((notification) => !notification.read).length);
  const farmCrop = farm?.crop_name;
  const plantingDate = indiaPlantingDate(farm?.planting_date);
  const displayedReports = useMemo(() => mergeCurrentReport(dailyReports.data, data), [dailyReports.data, data]);
  const cropDay = cropDayOnDate(plantingDate, todayReportDate);
  const harvestStatus = getHarvestStatus(farmCrop, cropDay);
  const harvestId = harvestStatus ? `harvest-${farmId}-${plantingDate}` : null;
  const harvestDay = harvestStatus?.cropDay;
  const cropLabel = formatCropName(farmCrop);
  const lifecycle = getCropLifecycle(farmCrop);
  const marketCrop = supportedCrop(farmCrop);

  useEffect(() => {
    if (!farmId || !harvestId || harvestDay === undefined) return;
    const show = setTimeout(() => {
      if (useAppStore.getState().auth.accessToken !== accessToken) return;
      const isNew = addHarvestNotification({
        id: harvestId,
        farmId,
        title: "Time to harvest",
        message: `${cropLabel} has reached its harvest window on day ${harvestDay}.`,
      });
      if (isNew) setShownHarvestId(harvestId);
    }, 0);
    return () => clearTimeout(show);
  }, [accessToken, addHarvestNotification, cropLabel, farmId, harvestDay, harvestId]);

  const goBack = () => {
    if (backToFarmsParam === "true") {
      router.replace("/farms" as never);
      return;
    }
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace("/farms" as never);
  };

  if (farmId && farms.isPending) return <AppScreen><DetailsSkeleton /></AppScreen>;

  if (farmId && farms.isLoadingError) {
    return (
      <AppScreen>
        <Card style={styles.centerCard}>
          <Text style={styles.errorTitle}>Unable to load farms</Text>
          <Text style={styles.errorText}>{farms.error.message}</Text>
          <AppButton title="Retry" onPress={() => farms.refetch()} />
        </Card>
      </AppScreen>
    );
  }

  if (!farmId || !farm) {
    return (
      <AppScreen>
        <Text style={styles.title}>Farm not found</Text>
        <AppButton title="Back to Farms" onPress={() => router.replace("/farms" as never)} />
      </AppScreen>
    );
  }

  return (
    <AppScreen showBack={false}>
      <View style={styles.headerRow}>
        <Pressable style={styles.backButton} accessibilityRole="button" accessibilityLabel="Back" onPress={goBack}>
          <ArrowLeft size={20} color={palette.text} />
        </Pressable>
        <View style={styles.headerText}>
          <Text style={styles.title}>Farm Details</Text>
          <Text style={styles.subtitle}>{farm.farm_name || "Farm name unavailable"}</Text>
        </View>
        <Pressable style={styles.notificationButton} onPress={() => router.push("/notifications" as never)} accessibilityRole="button" accessibilityLabel="Open notifications">
          <Bell size={20} color={palette.text} />
          {unreadNotifications ? <View style={styles.notificationBadge}><Text style={styles.notificationBadgeText}>{unreadNotifications > 9 ? "9+" : unreadNotifications}</Text></View> : null}
        </Pressable>
      </View>
      

      {farms.isRefetchError && <RefreshNote>Could not refresh farm details.</RefreshNote>}
      <AnimatedCard>
        <Card style={styles.card}>
          <SectionHeader title="Farm Details" />
          <InfoRow label="Farm Area" value={formatFarmArea(farm.area?.value)} />
          <InfoRow label="Farm Unit" value={farm.area?.unit || placeholder} />
          <InfoRow label="Crop Name" value={farmCrop || placeholder} />
          <InfoRow label="Location" value={formatLocation(farm.location)} icon={<MapPin size={16} color={palette.primary} />} />
          {!lifecycle ? (
            <Text style={styles.dailyMuted}>Lifecycle guidance is unavailable for {cropLabel}.</Text>
          ) : cropDay === null ? (
            <Text style={styles.dailyMuted}>{plantingDate && plantingDate > todayReportDate
              ? "The planting date is in the future." : "Planting date unavailable."}</Text>
          ) : (
            <InfoRow label="Crop Stage" value={getExpectedStageForDay(farmCrop, cropDay)?.name || "Post-harvest"} />
          )}
          {marketCrop && farm.area ? (
            <AppButton title="Carbon credit" variant="secondary" onPress={() => setCarbonDialogVisible(true)} />
          ) : (
            <Text style={styles.dailyMuted}>{marketCrop ? "Farm area is unavailable for the carbon estimate." : "Carbon estimates are available for Tomato, Potato, and Pepper."}</Text>
          )}
          <AppButton title="Predict Market Value" onPress={() => setMarketDialogVisible(true)} />
        </Card>
      </AnimatedCard>

      {isLoading ? (
        <Text style={styles.dailyMuted}>Loading today’s irrigation report…</Text>
      ) : error && data ? (
        <RefreshNote>Could not refresh today’s report.</RefreshNote>
      ) : error ? (
        <Card style={styles.centerCard}>
          <Text style={styles.errorTitle}>Unable to load today’s report</Text>
          <Text style={styles.errorText}>{error.message}</Text>
          <AppButton title="Retry today’s report" onPress={() => refetch()} />
        </Card>
      ) : null}
      {(data?.weather?.source || data?.water_requirement?.is_estimate) && (
        <Card style={styles.card}>
          <SectionHeader title="Today’s irrigation report" />
          {data.weather?.source && <InfoRow label="Weather" value={data.weather.source === "forecast" ? "Forecast" : "Observed"} />}
          {data.water_requirement?.is_estimate && <Text style={styles.dailyMuted}>General estimate. We have no specific value for this crop.</Text>}
        </Card>
      )}

      <AnimatedCard delay={360}>
        <CropHealthScoreChart key={farmId} reports={displayedReports} plantingDate={plantingDate} isLoading={dailyReports.isLoading && displayedReports.length === 0} />
      </AnimatedCard>

      <AnimatedCard delay={300}>
        <DailyReportsSection
          key={farmId}
          farmId={farmId}
          farmCrop={farmCrop}
          plantingDate={plantingDate}
          reports={displayedReports}
          isLoading={dailyReports.isLoading && displayedReports.length === 0}
          error={dailyReports.error}
          hasReportList={dailyReports.data !== undefined}
          initialFilter={reportFilterParam}
          onRetry={() => dailyReports.refetch()}
        />
      </AnimatedCard>
      {marketDialogVisible && <MarketValueDialog key={farmId} crop={farmCrop} onClose={() => setMarketDialogVisible(false)} />}
      {carbonDialogVisible && marketCrop && farm.area && (
        <CarbonCreditDialog
          key={farmId}
          farmId={farmId}
          crop={marketCrop}
          farmArea={farm.area.value}
          areaUnit={farm.area.unit}
          irrigationType={farm.irrigation_type}
          onClose={() => setCarbonDialogVisible(false)}
        />
      )}
      {harvestStatus && harvestId && (
        <HarvestCelebrationDialog
          visible={shownHarvestId === harvestId}
          crop={cropLabel}
          daysSincePlanting={harvestStatus.cropDay}
          harvestRange={`${harvestStatus.stage.start}–${harvestStatus.stage.end} days`}
          onClose={() => setShownHarvestId(null)}
        />
      )}
    </AppScreen>
  );
}

function HarvestCelebrationDialog({
  visible,
  crop,
  daysSincePlanting,
  harvestRange,
  onClose,
}: {
  visible: boolean;
  crop: string;
  daysSincePlanting: number;
  harvestRange: string;
  onClose: () => void;
}) {
  const [motion] = useState(() => new Animated.Value(0));

  useEffect(() => {
    if (!visible) return;
    motion.setValue(0);
    const animation = Animated.loop(Animated.timing(motion, { toValue: 1, duration: 2400, useNativeDriver: true }));
    animation.start();
    return () => animation.stop();
  }, [motion, visible]);

  const tractorX = motion.interpolate({ inputRange: [0, 1], outputRange: [-13, 13] });
  const farmerY = motion.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0, -7, 0] });

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.modalOverlay}>
        <View style={styles.harvestDialog}>
          <Pressable style={styles.dialogCloseButton} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close harvest celebration">
            <X size={20} color={palette.text} />
          </Pressable>
          <View style={styles.confettiLayer} pointerEvents="none">
            {["#F3B42D", "#F36E55", "#2FAE63", "#4A94E8", "#A968D6", "#F3B42D"].map((color, index) => (
              <Animated.View key={`${color}-${index}`} style={[styles.confetti, { backgroundColor: color, left: `${10 + index * 16}%`, transform: [{ translateY: motion.interpolate({ inputRange: [0, 1], outputRange: [-8 - (index % 2) * 22, 95 + index * 11] }) }, { rotate: `${index * 31}deg` }] }]} />
            ))}
          </View>
          <Text style={styles.harvestKicker}>HARVEST CELEBRATION</Text>
          <Text style={styles.harvestTitle}>Time to harvest! 🎉</Text>
          <Text style={styles.harvestCopy}>{crop} is on day {daysSincePlanting}, within its typical {harvestRange} harvest window.</Text>
          <View style={styles.harvestScene}>
            <Animated.View style={[styles.farmerMotion, { transform: [{ translateY: farmerY }] }]}><Illustration name="farmer" width={94} height={94} /></Animated.View>
            <Animated.View style={{ transform: [{ translateX: tractorX }] }}><TractorIllustration /></Animated.View>
          </View>
          <AppButton title="Plan harvest" onPress={onClose} />
        </View>
      </View>
    </Modal>
  );
}

function TractorIllustration() {
  return (
    <Svg width={146} height={88} viewBox="0 0 146 88">
      <Path d="M8 69h126" stroke="#B2D9A9" strokeWidth="4" strokeLinecap="round" />
      <Rect x="45" y="35" width="56" height="28" rx="7" fill="#E9A82E" />
      <Path d="M61 35V16h29l13 19z" fill={palette.primaryDark} />
      <Path d="M67 21h19l8 12H67z" fill="#C9EAF3" />
      <Rect x="98" y="43" width="26" height="18" rx="5" fill="#D98A20" />
      <Circle cx="54" cy="66" r="16" fill="#233226" /><Circle cx="54" cy="66" r="7" fill="#F7F5E9" />
      <Circle cx="111" cy="65" r="11" fill="#233226" /><Circle cx="111" cy="65" r="4" fill="#F7F5E9" />
      <Path d="M25 57h22" stroke="#E9A82E" strokeWidth="8" strokeLinecap="round" />
    </Svg>
  );
}

const practiceLabels: Record<keyof CarbonPracticeInputs, string> = {
  irrigation_method: "Irrigation method",
  fertilizer_type: "Fertilizer type",
  tillage_practice: "Tillage practice",
  residue_management: "Residue management",
};

function CarbonCreditDialog({ farmId, crop, farmArea, areaUnit, irrigationType, onClose }: {
  farmId: string;
  crop: string;
  farmArea: number;
  areaUnit: AreaUnit;
  irrigationType?: string | null;
  onClose: () => void;
}) {
  const [practices, setPractices] = useState<Partial<CarbonPracticeInputs>>(() => ({
    irrigation_method: carbonPractices.irrigation_method.find((method) => method.toLowerCase() === irrigationType?.trim().toLowerCase()),
  }));
  const [fertilizer, setFertilizer] = useState("");
  const [water, setWater] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const pending = useRef(false);
  const mutation = useMutation({
    mutationFn: calculateCarbonCredit,
    onSettled: () => { pending.current = false; },
  });
  const { irrigation_method, fertilizer_type, tillage_practice, residue_management } = practices;
  const fertilizerKg = Number(fertilizer);
  const waterLitres = Number(water);
  const validFertilizer = Boolean(fertilizer.trim()) && Number.isFinite(fertilizerKg) && fertilizerKg >= 0;
  const validWater = Boolean(water.trim()) && Number.isFinite(waterLitres) && waterLitres >= 0;
  const completePractices = irrigation_method && fertilizer_type && tillage_practice && residue_management;
  const validArea = Number.isFinite(farmArea) && farmArea > 0 && (areaUnit === "acre" || areaUnit === "hectare");

  const calculate = () => {
    if (pending.current) return;
    setSubmitted(true);
    if (!validArea || !completePractices || !validFertilizer || !validWater) return;
    pending.current = true;
    mutation.mutate({
      farm_id: farmId,
      crop,
      farm_area: farmArea,
      area_unit: areaUnit,
      irrigation_method,
      fertilizer_type,
      tillage_practice,
      residue_management,
      fertilizer_quantity_kg: fertilizerKg,
      water_usage_liters_per_day: waterLitres,
    });
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => { if (!pending.current) onClose(); }}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.modalOverlay}>
        <View style={styles.carbonDialog}>
          <Pressable style={styles.dialogCloseButton} aria-disabled={mutation.isPending} disabled={mutation.isPending} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close carbon credit dialog">
            <X size={20} color={palette.text} />
          </Pressable>
          <View style={styles.carbonDialogHeader}>
            <View style={styles.carbonIconWrap}><Leaf size={23} color={palette.primary} /></View>
            <Text style={styles.dialogTitle}>Carbon Credit Score</Text>
            <Text style={styles.dialogSubtitle}>{crop} · {formatFarmArea(farmArea)} {areaUnit}</Text>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.carbonForm}>
            {(Object.keys(carbonPractices) as (keyof CarbonPracticeInputs)[]).map((field) => (
              <View style={styles.dialogField} key={field} accessibilityRole="radiogroup" accessibilityLabel={practiceLabels[field]}>
                <Text style={styles.dialogLabel}>{practiceLabels[field]}</Text>
                <View style={styles.practiceChoices}>
                  {carbonPractices[field].map((option) => (
                    <Pressable key={option} accessibilityRole="radio" aria-checked={practices[field] === option}
                      style={[styles.practiceChoice, practices[field] === option && styles.activeFilterOption]}
                      aria-disabled={mutation.isPending} disabled={mutation.isPending} onPress={() => { mutation.reset(); setPractices((previous) => ({ ...previous, [field]: option })); }}>
                      <Text style={[styles.dialogLabel, practices[field] === option && styles.activeFilterOptionText]}>{option}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            ))}
            {submitted && !completePractices && <Text style={styles.dialogError}>Choose an option for each practice.</Text>}
            <FieldInput label="Fertilizer used (kg)" keyboardType="decimal-pad" value={fertilizer} editable={!mutation.isPending}
              onChangeText={(value) => { mutation.reset(); setFertilizer(value); }}
              error={submitted && !validFertilizer ? "Enter zero or a positive amount." : undefined} />
            <FieldInput label="Water used (litres per day)" keyboardType="decimal-pad" value={water} editable={!mutation.isPending}
              onChangeText={(value) => { mutation.reset(); setWater(value); }}
              error={submitted && !validWater ? "Enter zero or a positive amount." : undefined} />
            {!validArea && <Text style={styles.dialogError}>A valid farm area is unavailable.</Text>}
            <AppButton title="Calculate" loading={mutation.isPending} disabled={!validArea} onPress={calculate} />
            {mutation.error && <Text accessibilityRole="alert" style={styles.dialogError}>{mutation.error.message}</Text>}
            {mutation.data && <CarbonCreditResultView result={mutation.data} />}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function CarbonCreditResultView({ result }: { result: CarbonCreditResult }) {
  const unit = result.unit || placeholder;
  return (
    <View style={styles.carbonResult}>
      <View style={styles.carbonScoreCard}>
        <Text style={styles.carbonScoreLabel}>ESTIMATED CREDIT POTENTIAL</Text>
        <Text style={styles.carbonScoreValue}>{formatNumber(result.estimated_carbon_credit_potential, 2)}</Text>
        <Text style={styles.carbonScoreUnit}>{unit}</Text>
        <View style={styles.carbonStatusPill}><Text style={styles.carbonStatusText}>{result.carbon_status || placeholder}</Text></View>
      </View>
      <View style={styles.carbonMetrics}>
        <CarbonMetric label="Baseline emissions" value={result.baseline_emission_tco2e} unit={unit} />
        <CarbonMetric label="Project emissions" value={result.project_emission_tco2e} unit={unit} />
        <CarbonMetric label="CO₂e reduction" value={result.estimated_co2e_reduction_tco2e} unit={unit} highlight />
      </View>
      <Text style={styles.carbonNotice}>This advisory estimate uses simplified farm-practice factors.</Text>
    </View>
  );
}

function CarbonMetric({ label, value, unit, highlight }: { label: string; value: number; unit: string; highlight?: boolean }) {
  return (
    <View style={[styles.carbonMetric, highlight && styles.carbonMetricHighlight]}>
      <Text style={styles.carbonMetricLabel}>{label}</Text>
      <Text style={[styles.carbonMetricValue, highlight && styles.carbonMetricValueHighlight]}>{formatNumber(value, 2)} <Text style={styles.carbonMetricUnit}>{unit}</Text></Text>
    </View>
  );
}

function MarketValueDialog({ crop, onClose }: { crop?: string; onClose: () => void }) {
  const cropName = supportedCrop(crop);
  const pending = useRef(false);
  const mutation = useMutation({
    mutationFn: predictMarketPrice,
    onSettled: () => { pending.current = false; },
  });
  const prediction = mutation.data;

  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => { if (!pending.current) onClose(); }}>
      <View style={styles.modalOverlay}>
        <View style={styles.marketDialog}>
          <Pressable style={styles.dialogCloseButton} aria-disabled={mutation.isPending} disabled={mutation.isPending} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close market value dialog">
            <X size={20} color={palette.text} />
          </Pressable>
          <Text style={styles.dialogTitle}>Predict Market Value</Text>
          <Text style={styles.dialogSubtitle}>{formatCropName(crop)}</Text>
          {cropName ? (
            <AppButton title="Predict" loading={mutation.isPending} onPress={() => {
              if (pending.current) return;
              pending.current = true;
              mutation.mutate({ crop: cropName });
            }} />
          ) : <Text style={styles.dialogSubtitle}>Market prices are available for Tomato, Potato, and Pepper.</Text>}
          {mutation.error && <Text accessibilityRole="alert" style={styles.dialogError}>{mutation.error.message}</Text>}
          {prediction && (
            <View style={styles.predictionBox}>
              <Text style={styles.predictionHeading}>Market Value Prediction</Text>
              {prediction.is_stale && <Text accessibilityRole="alert" style={styles.dialogError}>Price history is more than seven days old. This estimate is based on that historical data.</Text>}
              <PredictionRow label="Scope" value={prediction.scope || placeholder} />
              <PredictionRow label="Unit" value={prediction.unit || placeholder} />
              <PredictionRow label="Latest daily average" value={formatNumber(prediction.current_price, 2)} />
              <PredictionRow label="Predicted price" value={formatNumber(prediction.predicted_price, 2)} highlight />
              <PredictionRow label="Data as of" value={formatCalendarDate(prediction.data_as_of, { dateStyle: "medium" })} />
              <PredictionRow label="Prediction date" value={formatCalendarDate(prediction.prediction_date, { dateStyle: "medium" })} />
              <PredictionRow label="Typical error" value={typeof prediction.typical_error_percent === "number" && Number.isFinite(prediction.typical_error_percent)
                ? `${formatNumber(prediction.typical_error_percent, 2)}%` : placeholder} />
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}

function PredictionRow({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <View style={[styles.predictionRow, highlight && styles.highlightPredictionRow]}>
      <Text style={styles.predictionLabel}>{label}</Text>
      <Text style={[styles.predictionValue, highlight && styles.highlightPredictionValue]}>{value}</Text>
    </View>
  );
}

function DailyReportsSection({
  farmId,
  farmCrop,
  plantingDate,
  reports,
  isLoading,
  error,
  hasReportList,
  initialFilter,
  onRetry,
}: {
  farmId: string;
  farmCrop?: string;
  plantingDate?: string | null;
  reports: IrrigationReport[];
  isLoading: boolean;
  error: Error | null;
  hasReportList: boolean;
  initialFilter?: string;
  onRetry: () => void;
}) {
  const queryClient = useQueryClient();
  const userId = useAppStore((state) => state.auth.userId);
  const [requestedPage, setPage] = useState(0);
  const [showRange, setShowRange] = useState(false);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [rangeError, setRangeError] = useState<string | null>(null);
  const rangePending = useRef(false);
  const range = useMutation({
    mutationFn: ({ start, end }: { start: string; end: string }) => fetchFarmIrrigationBulk(farmId, start, end),
    onSuccess: (results) => {
      if (useAppStore.getState().auth.userId !== userId) return;
      for (const item of results) {
        if (item.status === "success") {
          queryClient.setQueryData(["farm-irrigation", userId, farmId, item.date], item.report);
        }
      }
    },
    onSettled: async () => {
      if (useAppStore.getState().auth.userId === userId) {
        await queryClient.invalidateQueries({ queryKey: ["farm-irrigation-reports", userId, farmId] });
      }
      rangePending.current = false;
    },
  });
  const generateRange = () => {
    if (rangePending.current) return;
    const start = startDate.trim();
    const end = endDate.trim();
    const error = validateReportRange(start, end);
    setRangeError(error);
    if (error) return;
    rangePending.current = true;
    setPage(0);
    range.mutate({ start, end });
  };
  const combinedReports = useMemo(() => {
    const rangeReports = range.data?.flatMap((item) => item.status === "success" ? [item.report] : []);
    const byDate = new Map([...reports, ...(rangeReports ?? [])].map((report) => [report.report_date, report]));
    return [...byDate.values()].sort((a, b) => a.report_date.localeCompare(b.report_date));
  }, [range.data, reports]);
  const lifecycle = getCropLifecycle(farmCrop);
  const cropLabel = formatCropName(farmCrop);
  const [filterOpen, setFilterOpen] = useState(false);
  const [selectedFilter, setSelectedFilter] = useState(initialFilter || "all");
  const fade = useMemo(() => new Animated.Value(1), []);
  const filterOptions = useMemo(() => {
    const stageOptions = lifecycle?.stages.map((stage) => ({ value: `stage:${stage.name}`, label: stage.name })) || [];
    return [{ value: "all", label: "All reports" }, ...stageOptions];
  }, [lifecycle]);
  const selectedOption = filterOptions.find((option) => option.value === selectedFilter) || filterOptions[0];
  const filteredReports = useMemo(() => {
    if (!lifecycle || selectedFilter === "all") return combinedReports;
    const stageName = selectedFilter.replace(/^stage:/, "");
    return combinedReports.filter((report) => {
      const expectedStage = getExpectedStageForDay(farmCrop, cropDayOnDate(plantingDate, report.report_date));
      return expectedStage?.name === stageName;
    });
  }, [combinedReports, farmCrop, lifecycle, plantingDate, selectedFilter]);
  const maxPage = Math.max(0, Math.ceil(filteredReports.length / DAYS_PER_PAGE) - 1);
  const page = Math.min(requestedPage, maxPage);
  const start = page * DAYS_PER_PAGE;
  const visibleReports = filteredReports.slice(start, start + DAYS_PER_PAGE);
  const selectedDate = visibleReports[0]?.report_date;

  useEffect(() => {
    fade.setValue(0.65);
    Animated.timing(fade, { toValue: 1, duration: 180, useNativeDriver: true }).start();
  }, [fade, selectedFilter]);

  const selectFilter = (value: string) => {
    setSelectedFilter(value);
    setFilterOpen(false);
    setPage(0);
  };

  const openReport = (report: IrrigationReport) => {
    if (!report.report_date) return;
    router.push({
      pathname: "/daily-report" as never,
      params: {
        farmId,
        reportDate: report.report_date,
        reportFilter: selectedFilter,
      },
    });
  };

  return (
    <Card style={styles.dailyCard}>
      <SectionHeader title="Daily Irrigation Reports" />
      <AppButton title={showRange ? "Hide date range" : "Generate reports for a date range"} variant="secondary" onPress={() => setShowRange((value) => !value)} />
      {showRange && (
        <View style={styles.dialogField}>
          <FieldInput label="Start date" placeholder="YYYY-MM-DD" value={startDate} onChangeText={setStartDate} editable={!range.isPending} />
          <FieldInput label="End date" placeholder="YYYY-MM-DD" value={endDate} onChangeText={setEndDate} editable={!range.isPending} />
          <AppButton title="Generate reports" loading={range.isPending} onPress={generateRange} />
          {(rangeError || range.error) && <Text accessibilityRole="alert" style={styles.dialogError}>{rangeError || range.error?.message}</Text>}
          {range.data?.filter((item) => item.status === "error").map((item) => (
            <Text key={item.date} style={styles.dialogError}>Report unavailable for {formatReportDate(item.date)}. {item.detail}</Text>
          ))}
        </View>
      )}
      <View style={styles.lifecycleBox}>
        <View style={styles.lifecycleHeader}>
          <View>
            <Text style={styles.lifecycleEyebrow}>Crop Lifecycle</Text>
            <Text style={styles.lifecycleTitle}>{cropLabel}</Text>
          </View>
          <Pressable style={styles.filterButton} onPress={() => setFilterOpen((value) => !value)} accessibilityRole="button" accessibilityLabel="Select report filter" aria-expanded={filterOpen}>
            <Text style={styles.filterButtonText} numberOfLines={1}>{selectedOption.label}</Text>
            <ChevronDown size={18} color={palette.primary} />
          </Pressable>
        </View>
        {filterOpen ? (
          <View style={styles.filterMenu} accessibilityRole="radiogroup">
            {filterOptions.map((option) => {
              const active = option.value === selectedFilter;
              return (
                <Pressable key={option.value} style={[styles.filterOption, active && styles.activeFilterOption]} accessibilityRole="radio" aria-checked={active} onPress={() => selectFilter(option.value)}>
                  <Text style={[styles.filterOptionText, active && styles.activeFilterOptionText]}>{option.label}</Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}
      </View>

      {error && (hasReportList || combinedReports.length > 0) && <RefreshNote>Could not refresh irrigation reports.</RefreshNote>}
      {isLoading ? (
        <View style={styles.dailyLoading}>
          <View style={styles.dailySkeleton} />
          <Text style={styles.dailyMuted}>Loading daily reports...</Text>
        </View>
      ) : error && !hasReportList && combinedReports.length === 0 ? (
        <View style={styles.dailyError}>
          <Text style={styles.errorTitle}>Unable to load irrigation reports.</Text>
          <Text style={styles.errorText}>Please try again.</Text>
          <AppButton title="Retry" onPress={onRetry} />
        </View>
      ) : combinedReports.length === 0 ? (
        <Text style={styles.dailyMuted}>No daily irrigation reports available.</Text>
      ) : filteredReports.length === 0 ? (
        <View style={styles.noDaysState}>
          <Illustration name="empty-farm" height={118} />
          <Text style={styles.noDaysTitle}>No days to show</Text>
          <Text style={styles.noDaysText}>Try a different lifecycle filter to view available irrigation report days.</Text>
        </View>
      ) : (
        <>
          <Animated.View style={[styles.dayNav, { opacity: fade }]}>
            <Pressable
              disabled={page === 0}
              onPress={() => setPage(Math.max(0, page - 1))}
              style={[styles.arrowButton, page === 0 && styles.disabledArrow]}
              accessibilityRole="button" accessibilityLabel="Previous report days"
            >
              <ChevronLeft size={20} color={page === 0 ? palette.caption : palette.primary} />
            </Pressable>
            <View style={styles.dayButtons}>
              {visibleReports.map((report) => {
                const active = report.report_date === selectedDate;
                return (
                  <Pressable key={`${report.farm_id}:${report.report_date}`} accessibilityRole="button" accessibilityLabel={`Open report for ${formatReportDate(report.report_date)}`} style={[styles.dayButton, active && styles.activeDayButton]} onPress={() => openReport(report)}>
                    <Text style={[styles.dayText, active && styles.activeDayText]}>{formatDayButtonLabel(report, plantingDate)}</Text>
                  </Pressable>
                );
              })}
            </View>
            <Pressable
              disabled={page >= maxPage}
              onPress={() => setPage(Math.min(maxPage, page + 1))}
              style={[styles.arrowButton, page >= maxPage && styles.disabledArrow]}
              accessibilityRole="button" accessibilityLabel="Next report days"
            >
              <ChevronRight size={20} color={page >= maxPage ? palette.caption : palette.primary} />
            </Pressable>
          </Animated.View>
          <Text style={styles.dailyMuted}>
            Showing {start + 1}-{Math.min(start + DAYS_PER_PAGE, filteredReports.length)} of {filteredReports.length} matching reports
          </Text>
        </>
      )}
    </Card>
  );
}

function DetailsSkeleton() {
  const [growth] = useState(() => new Animated.Value(0));

  useEffect(() => {
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(growth, { toValue: 1, duration: 1150, useNativeDriver: true }),
        Animated.delay(360),
        Animated.timing(growth, { toValue: 0, duration: 700, useNativeDriver: true }),
      ]),
    );
    animation.start();
    return () => animation.stop();
  }, [growth]);

  const scale = growth.interpolate({ inputRange: [0, 1], outputRange: [0.58, 1.04] });
  const rise = growth.interpolate({ inputRange: [0, 1], outputRange: [17, -3] });
  const leafTilt = growth.interpolate({ inputRange: [0, 1], outputRange: ["-5deg", "5deg"] });

  return (
    <Card style={styles.growingLoader}>
      <View style={styles.loaderScene}>
        <View style={styles.loaderSun} />
        <View style={styles.loaderGround} />
        <Animated.View style={[styles.growingPlant, { transform: [{ translateY: rise }, { scaleY: scale }] }]}>
          <Svg width={138} height={150} viewBox="0 0 138 150">
            <Path d="M69 130V48" stroke={palette.primaryDark} strokeWidth="9" strokeLinecap="round" />
            <Path d="M67 93C35 89 24 62 24 62c29-9 46 8 43 31z" fill="#46B45A" />
            <Path d="M72 76c29-15 46 2 46 2-17 25-40 22-46-2z" fill={palette.primary} />
            <Path d="M67 58C45 56 38 40 38 40c20-7 31 5 29 18z" fill="#83D56F" />
            <Circle cx="69" cy="45" r="8" fill="#F2B233" />
          </Svg>
        </Animated.View>
        <Animated.View style={[styles.loaderLeaf, { transform: [{ rotate: leafTilt }] }]} />
      </View>
      <Text style={styles.loaderTitle}>Your crop insights are growing</Text>
      <Text style={styles.loaderCopy}>Loading farm health, irrigation, and satellite information...</Text>
    </Card>
  );
}

function CropHealthScoreChart({ reports, plantingDate, isLoading }: { reports: IrrigationReport[]; plantingDate?: string | null; isLoading: boolean }) {
  const [activePoint, setActivePoint] = useState<HealthPoint | null>(null);
  const [viewportWidth, setViewportWidth] = useState(0);
  const chartScroll = useRef<ScrollView>(null);
  const points = useMemo(
    () =>
      reports
        .filter((report) => typeof report.satellite?.health_score === "number" && Number.isFinite(report.satellite.health_score))
        .map((report) => ({
          day: cropDayOnDate(plantingDate, report.report_date),
          date: report.report_date,
          score: Math.max(0, Math.min(100, Number(report.satellite?.health_score))),
        })),
    [plantingDate, reports],
  );

  if (isLoading) {
    return (
      <Card style={styles.chartCard}>
        <SectionHeader title="Crop Health Score" caption="Loading health trend..." />
        <View style={styles.chartSkeleton} />
      </Card>
    );
  }

  if (points.length === 0) {
    return (
      <Card style={styles.chartCard}>
        <SectionHeader title="Crop Health Score" caption="Health scores by report date." />
        <View style={styles.chartEmptyState}>
          <Illustration name="empty-farm" height={110} />
          <Text style={styles.noDaysTitle}>No crop health data available</Text>
          <Text style={styles.noDaysText}>Health score points will appear here when backend reports include crop health scores.</Text>
        </View>
      </Card>
    );
  }

  const height = 220;
  const padLeft = 42;
  const padRight = 24;
  const padTop = 24;
  const padBottom = 38;
  const targetSize = 44;
  const width = Math.max(viewportWidth || 320, padLeft + padRight + (points.length - 1) * targetSize);
  const chartWidth = width - padLeft - padRight;
  const chartHeight = height - padTop - padBottom;
  const xFor = (index: number) => padLeft + (points.length === 1 ? chartWidth / 2 : (index / (points.length - 1)) * chartWidth);
  const yFor = (score: number) => padTop + chartHeight - (score / 100) * chartHeight;
  const polylinePoints = points.map((point, index) => `${xFor(index)},${yFor(point.score)}`).join(" ");
  const labelIndexes = getLabelIndexes(points.length);

  return (
    <Card style={styles.chartCard}>
      <SectionHeader title="Crop Health Score" caption="Health scores by report date." />
      <View style={styles.legendRow}>
        <View style={styles.legendLine} />
        <Text style={styles.legendText}>Crop Health Score</Text>
      </View>
      <View style={styles.chartWrap} onLayout={({ nativeEvent }) => setViewportWidth(nativeEvent.layout.width - 2)}>
        <ScrollView ref={chartScroll} horizontal onContentSizeChange={() => chartScroll.current?.scrollToEnd({ animated: false })} scrollEnabled={width > viewportWidth} showsHorizontalScrollIndicator={width > viewportWidth}>
          <View style={{ width, height }}>
            <Svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} pointerEvents="none">
              {[0, 50, 100].map((tick) => {
                const y = yFor(tick);
                return (
                  <G key={tick}>
                    <Line x1={padLeft} x2={width - padRight} y1={y} y2={y} stroke="#E8EFE5" strokeWidth="1" />
                    <SvgText x={padLeft - 10} y={y + 4} fontSize="10" fill={palette.caption} textAnchor="end">
                      {tick}
                    </SvgText>
                  </G>
                );
              })}
              <Line x1={padLeft} x2={padLeft} y1={padTop} y2={height - padBottom} stroke="#DDEBDD" strokeWidth="1.2" />
              <Line x1={padLeft} x2={width - padRight} y1={height - padBottom} y2={height - padBottom} stroke="#DDEBDD" strokeWidth="1.2" />
              <Polyline points={polylinePoints} fill="none" stroke={palette.primary} strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
              {points.map((point, index) => {
                const x = xFor(index);
                const y = yFor(point.score);
                return (
                  <Circle
                    key={`${point.day}-${point.date}-${index}`}
                    cx={x}
                    cy={y}
                    r="5.5"
                    fill="#FFFFFF"
                    stroke={palette.primary}
                    strokeWidth="3"
                  />
                );
              })}
              {labelIndexes.map((index) => (
                <SvgText key={index} x={xFor(index)} y={height - 14} fontSize="10" fill={palette.caption} textAnchor="middle">
                  {points[index].day === null || points[index].day === undefined ? formatReportDate(points[index].date) : `Day ${points[index].day}`}
                </SvgText>
              ))}
            </Svg>
            {points.map((point, index) => (
              <Pressable key={`${point.date}-${index}`} accessibilityRole="button"
                accessibilityLabel={`${formatReportDate(point.date)}, health score ${formatNumber(point.score, 0)} out of 100`}
                onPress={() => setActivePoint(point)} onHoverIn={() => setActivePoint(point)} onHoverOut={() => setActivePoint(null)}
                style={{ position: "absolute", width: targetSize, height: targetSize,
                  left: xFor(index) - targetSize / 2, top: yFor(point.score) - targetSize / 2 }} />
            ))}
          </View>
        </ScrollView>
        {activePoint ? (
          <View pointerEvents="none" style={styles.chartTooltip}>
            <Text style={styles.tooltipTitle}>{activePoint.day === null || activePoint.day === undefined ? "Crop day unavailable" : `Day ${activePoint.day}`}</Text>
            <Text style={styles.tooltipText}>{formatNumber(activePoint.score, 0)} health score</Text>
            <Text style={styles.tooltipText}>{formatReportDate(activePoint.date)}</Text>
          </View>
        ) : null}
      </View>
    </Card>
  );
}

function InfoRow({ label, value, icon }: { label: string; value: string; icon?: React.ReactNode }) {
  return (
    <View style={styles.infoRow}>
      <Text style={styles.infoLabel}>{label}</Text>
      <View style={styles.infoValueWrap}>
        {icon}
        <Text style={styles.infoValue} numberOfLines={2}>{value}</Text>
      </View>
    </View>
  );
}

const formatNumber = (value?: number | null, digits = 1) =>
  typeof value === "number" && Number.isFinite(value) ? value.toFixed(digits).replace(/\.0$/, "") : placeholder;

function formatLocation(location?: { latitude: number; longitude: number }) {
  if (!location || !Number.isFinite(location.latitude) || !Number.isFinite(location.longitude)) return placeholder;
  return `${location.latitude.toFixed(4)}, ${location.longitude.toFixed(4)}`;
}

const formatReportDate = (value?: string | null) => formatCalendarDate(value, { day: "2-digit", month: "short" });

const formatDayButtonLabel = (report: IrrigationReport, plantingDate?: string | null) => {
  const day = cropDayOnDate(plantingDate, report.report_date);
  return day === null ? formatReportDate(report.report_date) : `Day ${day}`;
};

function mergeCurrentReport(reports: IrrigationReport[] = [], current?: IrrigationReport) {
  const all = current ? [...reports, current] : reports;
  const byDate = new Map(all.filter((report) => report.report_date).map((report) => [`${report.farm_id}:${report.report_date}`, report]));
  return [...byDate.values()].sort((a, b) => a.report_date.localeCompare(b.report_date));
}

const getLabelIndexes = (count: number) => {
  if (count <= 5) return Array.from({ length: count }, (_, index) => index);
  const middle = Math.floor((count - 1) / 2);
  return Array.from(new Set([0, middle, count - 1]));
};

const styles = StyleSheet.create({
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  backButton: {
    width: 44,
    height: 44,
    borderRadius: 14,
    backgroundColor: "rgba(255, 255, 255, 0.66)",
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.74)",
    alignItems: "center",
    justifyContent: "center",
  },
  notificationButton: {
    width: 44,
    height: 44,
    borderRadius: 14,
    backgroundColor: "rgba(255, 255, 255, 0.66)",
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.74)",
    alignItems: "center",
    justifyContent: "center",
  },
  notificationBadge: {
    position: "absolute",
    top: -4,
    right: -4,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: "#D94C3D",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 3,
  },
  notificationBadgeText: { color: "#FFFFFF", fontSize: 10, fontWeight: "900" },
  headerText: {
    flex: 1,
  },
  title: {
    color: palette.text,
    fontSize: 24,
    fontWeight: "900",
  },
  subtitle: {
    color: palette.muted,
    fontWeight: "700",
    marginTop: 2,
  },
  card: {
    gap: 12,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(21, 36, 20, 0.42)",
    alignItems: "center",
    justifyContent: "center",
    padding: 18,
  },
  harvestDialog: {
    width: "100%",
    maxWidth: 430,
    borderRadius: 26,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#D7EBD2",
    paddingHorizontal: 22,
    paddingTop: 48,
    paddingBottom: 20,
    alignItems: "center",
    gap: 12,
    overflow: "hidden",
  },
  confettiLayer: { ...StyleSheet.absoluteFill },
  confetti: { position: "absolute", top: 18, width: 9, height: 16, borderRadius: 3 },
  harvestKicker: { color: palette.primary, fontSize: 11, fontWeight: "900", letterSpacing: 1.2 },
  harvestTitle: { color: palette.text, fontSize: 27, fontWeight: "900", textAlign: "center" },
  harvestCopy: { color: palette.muted, textAlign: "center", fontSize: 14, fontWeight: "600", lineHeight: 21 },
  harvestScene: { width: "100%", height: 116, flexDirection: "row", justifyContent: "center", alignItems: "flex-end", gap: 2, backgroundColor: "#F0FAEC", borderRadius: 19, paddingHorizontal: 10 },
  farmerMotion: { marginBottom: 5 },
  marketDialog: {
    width: "100%",
    maxWidth: 430,
    borderRadius: 22,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: palette.border,
    paddingHorizontal: 18,
    paddingTop: 56,
    paddingBottom: 18,
    gap: 13,
  },
  carbonDialog: {
    maxHeight: "96%",
    width: "100%",
    maxWidth: 430,
    borderRadius: 22,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: palette.border,
    paddingHorizontal: 18,
    paddingTop: 48,
    paddingBottom: 18,
    gap: 16,
  },
  carbonForm: { gap: 14, paddingBottom: 4 },
  practiceChoices: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  practiceChoice: { paddingHorizontal: 9, minHeight: 44, justifyContent: "center", borderRadius: 10, borderWidth: 1, borderColor: palette.border },
  carbonDialogHeader: {
    alignItems: "center",
    gap: 7,
  },
  carbonIconWrap: {
    width: 46,
    height: 46,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: palette.lightGreen,
    borderWidth: 1,
    borderColor: "#D8ECD6",
  },
  carbonResult: {
    gap: 12,
  },
  carbonScoreCard: {
    alignItems: "center",
    borderRadius: 20,
    paddingVertical: 18,
    paddingHorizontal: 14,
    backgroundColor: "#F1F8EF",
    borderWidth: 1,
    borderColor: "#D5EAD2",
    gap: 4,
  },
  carbonScoreLabel: {
    color: palette.caption,
    fontSize: 11,
    fontWeight: "900",
    letterSpacing: 0.7,
  },
  carbonScoreValue: {
    color: palette.primary,
    fontSize: 36,
    fontWeight: "900",
    lineHeight: 42,
  },
  carbonScoreUnit: {
    color: palette.muted,
    fontSize: 13,
    fontWeight: "800",
  },
  carbonStatusPill: {
    marginTop: 7,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#D5EAD2",
  },
  carbonStatusText: {
    color: palette.primary,
    fontSize: 12,
    fontWeight: "900",
  },
  carbonMetrics: {
    gap: 8,
  },
  carbonMetric: {
    minHeight: 51,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#E1ECE0",
    paddingHorizontal: 12,
    paddingVertical: 9,
    backgroundColor: "#FBFEFA",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  carbonMetricHighlight: {
    backgroundColor: palette.lightGreen,
    borderColor: "#CBE7C8",
  },
  carbonMetricLabel: {
    color: palette.caption,
    fontSize: 12,
    fontWeight: "800",
    flex: 1,
  },
  carbonMetricValue: {
    color: palette.text,
    fontSize: 15,
    fontWeight: "900",
    textAlign: "right",
  },
  carbonMetricValueHighlight: {
    color: palette.primary,
  },
  carbonMetricUnit: {
    color: palette.muted,
    fontSize: 11,
    fontWeight: "800",
  },
  carbonNotice: {
    color: palette.caption,
    fontSize: 11,
    lineHeight: 16,
    textAlign: "center",
    paddingHorizontal: 10,
  },
  dialogCloseButton: {
    position: "absolute",
    top: 14,
    left: 14,
    width: 44,
    height: 44,
    borderRadius: 14,
    backgroundColor: palette.lightGreen,
    borderWidth: 1,
    borderColor: "#D8ECD6",
    alignItems: "center",
    justifyContent: "center",
  },
  dialogTitle: {
    color: palette.text,
    fontSize: 21,
    fontWeight: "900",
    textAlign: "center",
  },
  dialogSubtitle: {
    color: palette.muted,
    fontSize: 14,
    fontWeight: "800",
    textAlign: "center",
  },
  dialogField: {
    gap: 7,
  },
  dialogLabel: {
    color: palette.text,
    fontSize: 13,
    fontWeight: "800",
  },
  dialogError: {
    color: palette.danger,
    fontSize: 12,
    fontWeight: "700",
    textAlign: "center",
  },
  predictionBox: {
    borderRadius: 16,
    backgroundColor: "#F3F8F0",
    borderWidth: 1,
    borderColor: "#DDEEDD",
    padding: 12,
    gap: 8,
  },
  predictionHeading: {
    color: palette.text,
    fontSize: 16,
    fontWeight: "900",
    marginBottom: 2,
  },
  predictionRow: {
    minHeight: 42,
    borderRadius: 13,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "rgba(221, 238, 221, 0.9)",
    paddingHorizontal: 12,
    paddingVertical: 9,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  highlightPredictionRow: {
    backgroundColor: palette.lightGreen,
    borderColor: "#CBE7C8",
  },
  predictionLabel: {
    color: palette.caption,
    fontSize: 12,
    fontWeight: "800",
    flex: 1,
  },
  predictionValue: {
    color: palette.text,
    fontSize: 14,
    fontWeight: "900",
    flex: 1,
    textAlign: "right",
  },
  highlightPredictionValue: {
    color: palette.primary,
    fontSize: 16,
  },
  healthCard: {
    gap: 14,
  },
  ndviHero: {
    flexDirection: "row",
    gap: 10,
    flexWrap: "wrap",
  },
  centerCard: {
    gap: 14,
    alignItems: "center",
  },
  errorTitle: {
    color: palette.text,
    fontSize: 20,
    fontWeight: "900",
  },
  errorText: {
    color: palette.muted,
    textAlign: "center",
    lineHeight: 21,
  },
  infoRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 14,
    borderBottomWidth: 1,
    borderBottomColor: "rgba(255, 255, 255, 0.54)",
    paddingBottom: 10,
  },
  infoLabel: {
    color: palette.caption,
    fontWeight: "800",
    flex: 0.9,
  },
  infoValueWrap: {
    flex: 1.3,
    flexDirection: "row",
    justifyContent: "flex-end",
    alignItems: "center",
    gap: 6,
  },
  infoValue: {
    color: palette.text,
    fontWeight: "900",
    textAlign: "right",
    flexShrink: 1,
  },
  progressWrap: {
    gap: 8,
  },
  progressTop: {
    flexDirection: "row",
    justifyContent: "space-between",
  },
  progressValue: {
    color: palette.text,
    fontWeight: "900",
  },
  progressTrack: {
    height: 12,
    borderRadius: 999,
    backgroundColor: "rgba(255, 255, 255, 0.48)",
    overflow: "hidden",
  },
  progressFill: {
    height: 12,
    borderRadius: 999,
  },
  twoCol: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
  },
  metric: {
    flex: 1,
    minWidth: 140,
    minHeight: 92,
    borderRadius: 16,
    backgroundColor: "rgba(255, 255, 255, 0.46)",
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.62)",
    padding: 12,
    gap: 5,
  },
  metricIcon: {
    minHeight: 18,
  },
  metricLabel: {
    color: palette.caption,
    fontSize: 12,
    fontWeight: "800",
  },
  metricValue: {
    color: palette.text,
    fontSize: 16,
    fontWeight: "900",
  },
  recommendationCard: {
    gap: 8,
    backgroundColor: "#FFF9E8",
    borderColor: "#F0D89B",
  },
  recommendationLabel: {
    color: palette.warning,
    fontSize: 13,
    fontWeight: "900",
    textTransform: "uppercase",
  },
  recommendationText: {
    color: palette.text,
    fontSize: 18,
    lineHeight: 26,
    fontWeight: "900",
  },
  imageZoom: {
    height: 230,
    borderRadius: 16,
    backgroundColor: "#EDF4EA",
    minWidth: "100%",
  },
  imageZoomContent: {
    minHeight: 230,
  },
  satelliteImage: {
    width: "100%",
    height: 230,
    borderRadius: 16,
  },
  imagePlaceholder: {
    height: 190,
    borderRadius: 16,
    backgroundColor: "#EDF4EA",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  placeholderText: {
    color: palette.caption,
    fontWeight: "800",
  },
  statusPill: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  statusDot: {
    width: 9,
    height: 9,
    borderRadius: 999,
  },
  statusText: {
    fontWeight: "900",
  },
  skeletonStack: {
    gap: 14,
  },
  skeletonCard: {
    gap: 14,
  },
  growingLoader: {
    alignItems: "center",
    gap: 9,
    paddingVertical: 26,
    overflow: "hidden",
  },
  loaderScene: {
    width: 230,
    height: 164,
    borderRadius: 24,
    backgroundColor: "#F1FAED",
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "flex-end",
  },
  loaderSun: {
    position: "absolute",
    top: 22,
    right: 34,
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: "#F8D36B",
  },
  loaderGround: {
    position: "absolute",
    bottom: -20,
    width: 280,
    height: 64,
    borderRadius: 140,
    backgroundColor: "#8C5A36",
  },
  growingPlant: {
    zIndex: 2,
    marginBottom: -10,
  },
  loaderLeaf: {
    position: "absolute",
    left: 41,
    top: 74,
    width: 22,
    height: 36,
    borderTopLeftRadius: 22,
    borderBottomRightRadius: 22,
    backgroundColor: "#89D979",
  },
  loaderTitle: {
    color: palette.text,
    fontSize: 18,
    fontWeight: "900",
    textAlign: "center",
  },
  loaderCopy: {
    color: palette.muted,
    fontSize: 13,
    fontWeight: "600",
    textAlign: "center",
    lineHeight: 19,
    maxWidth: 300,
  },
  skeleton: {
    backgroundColor: "#E6EFE1",
    borderRadius: 10,
  },
  skeletonTitle: {
    width: "52%",
    height: 20,
  },
  skeletonLine: {
    width: "90%",
    height: 15,
  },
  skeletonLineShort: {
    width: "62%",
    height: 15,
  },
  dailyCard: {
    gap: 14,
  },
  lifecycleBox: {
    borderRadius: 20,
    backgroundColor: palette.mint,
    borderWidth: 1,
    borderColor: "#DDEEDD",
    padding: 12,
    gap: 10,
  },
  lifecycleHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    flexWrap: "wrap",
  },
  lifecycleEyebrow: {
    color: palette.caption,
    fontSize: 11,
    fontWeight: "900",
    textTransform: "uppercase",
  },
  lifecycleTitle: {
    color: palette.text,
    fontSize: 17,
    fontWeight: "900",
  },
  filterButton: {
    minHeight: 44,
    maxWidth: "100%",
    borderRadius: 999,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: palette.border,
    paddingHorizontal: 13,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  filterButtonText: {
    color: palette.primary,
    fontSize: 13,
    fontWeight: "900",
    maxWidth: 190,
  },
  filterMenu: {
    borderRadius: 18,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: palette.border,
    padding: 6,
    gap: 4,
  },
  filterOption: {
    minHeight: 44,
    borderRadius: 14,
    paddingHorizontal: 12,
    justifyContent: "center",
  },
  activeFilterOption: {
    backgroundColor: palette.primary,
  },
  filterOptionText: {
    color: palette.text,
    fontSize: 13,
    fontWeight: "800",
  },
  activeFilterOptionText: {
    color: "#FFFFFF",
  },
  dayNav: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: 8,
  },
  dayButtons: {
    flex: 1,
    flexDirection: "row",
    gap: 8,
    flexWrap: "wrap",
    justifyContent: "center",
  },
  arrowButton: {
    width: 44,
    minHeight: 50,
    borderRadius: 16,
    backgroundColor: palette.lightGreen,
    alignItems: "center",
    justifyContent: "center",
  },
  disabledArrow: {
    backgroundColor: "#F1F1F1",
    opacity: 0.65,
  },
  dayButton: {
    flexGrow: 1,
    flexBasis: 76,
    minWidth: 68,
    maxWidth: 118,
    minHeight: 50,
    borderRadius: 17,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: palette.border,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 12,
  },
  activeDayButton: {
    backgroundColor: palette.primary,
    borderColor: palette.primary,
  },
  dayText: {
    color: palette.text,
    fontSize: 14,
    fontWeight: "900",
  },
  activeDayText: {
    color: "#FFFFFF",
  },
  dailyMuted: {
    color: palette.muted,
    fontSize: 12,
    fontWeight: "700",
    lineHeight: 18,
  },
  dailyLoading: {
    gap: 10,
  },
  dailySkeleton: {
    height: 54,
    borderRadius: 18,
    backgroundColor: "#E6EFE1",
  },
  dailyError: {
    gap: 10,
    alignItems: "flex-start",
  },
  noDaysState: {
    minHeight: 230,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: 22,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: palette.border,
    padding: 16,
  },
  noDaysTitle: {
    color: palette.text,
    fontSize: 20,
    fontWeight: "900",
    textAlign: "center",
  },
  noDaysText: {
    color: palette.muted,
    fontSize: 13,
    lineHeight: 19,
    fontWeight: "700",
    textAlign: "center",
  },
  chartCard: {
    gap: 12,
  },
  chartWrap: {
    minHeight: 230,
    borderRadius: 22,
    backgroundColor: "#FBFEFA",
    borderWidth: 1,
    borderColor: "#E6EFE4",
    overflow: "hidden",
    position: "relative",
    paddingTop: 6,
  },
  chartSkeleton: {
    height: 220,
    borderRadius: 22,
    backgroundColor: "#E6EFE1",
  },
  chartEmptyState: {
    minHeight: 220,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: 22,
    backgroundColor: "#FBFEFA",
    borderWidth: 1,
    borderColor: "#E6EFE4",
    padding: 16,
  },
  legendRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
  },
  legendLine: {
    width: 28,
    height: 4,
    borderRadius: 999,
    backgroundColor: palette.primary,
  },
  legendText: {
    color: palette.text,
    fontSize: 12,
    fontWeight: "900",
  },
  chartTooltip: {
    position: "absolute",
    top: 12,
    right: 12,
    borderRadius: 16,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: palette.border,
    paddingHorizontal: 12,
    paddingVertical: 9,
    gap: 2,
  },
  tooltipTitle: {
    color: palette.primary,
    fontSize: 13,
    fontWeight: "900",
  },
  tooltipText: {
    color: palette.muted,
    fontSize: 11,
    fontWeight: "800",
  },
});
