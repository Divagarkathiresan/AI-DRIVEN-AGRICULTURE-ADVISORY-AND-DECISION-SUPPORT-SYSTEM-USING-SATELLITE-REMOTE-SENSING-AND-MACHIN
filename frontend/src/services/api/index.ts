import { Platform } from "react-native";

import type { AccountRole, AreaUnit, CropPredictionInput, CropPredictionResult, Farm, FarmFormValues, IrrigationReport } from "@/types/domain";
import { retryAfterSeconds } from "@/utils/apiRules";
import { validateReportRange } from "@/utils/farmDates";

import { apiClient, ApiError } from "./client";

export type MarketPredictionResult = {
  crop: string;
  scope: string;
  unit: string;
  current_price: number;
  predicted_price: number;
  prediction_date: string;
  data_as_of: string;
  is_stale: boolean;
  typical_error_percent: number;
};

export const carbonPractices = {
  irrigation_method: ["Flood", "Sprinkler", "Drip"],
  fertilizer_type: ["Chemical", "Organic", "Organic + Chemical"],
  tillage_practice: ["Conventional", "Reduced", "Zero"],
  residue_management: ["Burned", "Removed", "Retained"],
} as const;

export type CarbonPracticeInputs = {
  [Field in keyof typeof carbonPractices]: typeof carbonPractices[Field][number];
};

export type CarbonCreditPayload = CarbonPracticeInputs & {
  farm_id: string;
  crop: string;
  farm_area: number;
  area_unit: AreaUnit;
  fertilizer_quantity_kg: number;
  water_usage_liters_per_day: number;
};

export type CarbonCreditResult = {
  farm_id: string;
  crop: string;
  farm_area: number;
  area_unit: AreaUnit;
  baseline_emission_tco2e: number;
  project_emission_tco2e: number;
  estimated_co2e_reduction_tco2e: number;
  estimated_carbon_credit_potential: number;
  unit: string;
  carbon_status: string;
};

export async function sendOtpToPhone(payload: { phone: string; role: AccountRole; name?: string }) {
  const { data, headers } = await apiClient.post<{ test_otp?: string }>("/auth/send-otp", payload);
  return { ...data, retryAfter: retryAfterSeconds(headers["retry-after"]) ?? 60 };
}

type AccountIdentity = { userId: string; phone: string; name: string; role: AccountRole };

export const fetchCurrentAccount = async () =>
  (await apiClient.get<AccountIdentity & { discovery_enabled: boolean }>("/auth/me")).data;

export const updateFarmerDiscovery = async (enabled: boolean) =>
  (await apiClient.patch<{ discovery_enabled: boolean }>("/auth/discovery", { enabled })).data;

export const verifyOtpWithBackend = async (payload: { phone: string; otp: string; name?: string; role?: AccountRole }) => {
  const { data } = await apiClient.post<AccountIdentity & { access_token: string }>("/auth/verify-otp", payload);
  return { userId: data.userId, accessToken: data.access_token, phone: data.phone, name: data.name, role: data.role, receivedAt: Date.now() };
};

export const predictCrop = async (payload: CropPredictionInput): Promise<CropPredictionResult> => {
  const { data } = await apiClient.post<CropPredictionResult>("/predict", payload);
  return { recommended_crop: data.recommended_crop, confidence: data.confidence };
};

export const predictMarketPrice = async (payload: { crop: string }) =>
  (await apiClient.post<MarketPredictionResult>("/market/predict", payload)).data;

export const calculateCarbonCredit = async (payload: CarbonCreditPayload) =>
  (await apiClient.post<CarbonCreditResult>("/carbon-credit", payload)).data;

export async function createFarm({ payload, idempotencyKey }: { payload: FarmFormValues; idempotencyKey: string }) {
  const { data } = await apiClient.post<{ farm_id: string }>("/farm", {
    ...payload,
    planting_date: payload.planting_date || null,
    soil_type: payload.soil_type || null,
    irrigation_type: payload.irrigation_type || null,
    description: payload.description || null,
  }, { headers: { "Idempotency-Key": idempotencyKey } });
  return data.farm_id;
}

export const fetchFarms = async (signal?: AbortSignal): Promise<Farm[]> => {
  const { data } = await apiClient.get<{ farms: Farm[] }>("/farms", { signal });
  return data.farms;
};

export const REPORT_REFRESH_MS = 50 * 60 * 1000;

export async function fetchFarmIrrigationReport(farmId: string, reportDate: string, signal?: AbortSignal) {
  const error = validateReportRange(reportDate);
  if (error) throw new ApiError(error);
  return (await apiClient.get<IrrigationReport>(`/farm/${encodeURIComponent(farmId)}/irrigation`, {
    params: { report_date: reportDate },
    timeout: 75_000,
    signal,
  })).data;
}

export async function fetchFarmIrrigationReports(farmId: string, signal?: AbortSignal) {
  const { data } = await apiClient.get<{ reports: IrrigationReport[] }>(`/farm/${encodeURIComponent(farmId)}/irrigation/reports`, {
    timeout: 60_000,
    signal,
  });
  const byDate = new Map(data.reports.filter((report) => report.farm_id === farmId && report.report_date)
    .map((report) => [report.report_date, report]));
  return [...byDate.values()].sort((a, b) => a.report_date.localeCompare(b.report_date));
}

type BulkReport = { date: string } & (
  { status: "success"; report: IrrigationReport } | { status: "error"; detail: string }
);

export async function fetchFarmIrrigationBulk(farmId: string, start: string, end: string) {
  const error = validateReportRange(start, end);
  if (error) throw new ApiError(error);
  return (await apiClient.get<{ results: BulkReport[] }>(`/farm/${encodeURIComponent(farmId)}/irrigation/bulk`, {
    params: { start_date: start, end_date: end },
    timeout: 90_000,
  })).data.results;
}

export type DiseasePredictionResult = {
  status: "ok" | "unable_to_assess";
  message?: string | null;
  reliability_notice?: string | null;
  predicted_class?: string;
  crop?: string;
  disease?: string;
  confidence?: number;
  risk_level?: string | null;
  risk_assessment?: {
    risk_level?: string;
    base_risk?: string;
    confidence?: number;
    recommendations?: string[];
  };
  disease_info?: {
    description?: string;
    symptoms?: string[];
    solutions?: string[];
    prevention?: string[];
  };
  explanation?: {
    explanation_image?: string | null;
  } | null;
};

export async function predictDisease(payload: {
  uri: string;
  fileName?: string | null;
  mimeType?: string | null;
  file?: File;
}): Promise<DiseasePredictionResult> {
  const formData = new FormData();
  formData.append("include_explanation", "true");
  const fileName = payload.fileName || "leaf-image.jpg";
  const mimeType = payload.mimeType || "image/jpeg";
  if (Platform.OS === "web") {
    const image = payload.file ?? await (await fetch(payload.uri)).blob();
    formData.append("file", image, fileName);
  } else {
    formData.append("file", { uri: payload.uri, name: fileName, type: mimeType } as never);
  }
  return (await apiClient.post<DiseasePredictionResult>("/disease/predict", formData, { timeout: 75_000 })).data;
}
