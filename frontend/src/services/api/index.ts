import type { AccountRole, CropPredictionInput, CropPredictionResult, Farm, FarmFormValues, IrrigationReport } from "@/types/domain";

import { create } from "axios";
import { Platform } from "react-native";

import { apiClient, getApiBaseUrl } from "./client";

export type MarketPredictionPayload = {
  crop: string;
  market: string;
  variety: string;
};

export type MarketPredictionResult = {
  crop: string;
  market: string;
  variety: string;
  current_price: number;
  predicted_price: number;
  prediction_date: string;
};

export type CarbonCreditPayload = {
  farm_id: string;
  crop: string;
  farm_area: number;
  area_unit: string;
  irrigation_method: string;
  fertilizer_type: string;
  tillage_practice: string;
  residue_management: string;
  fertilizer_quantity_kg: number;
  water_usage_liters_per_day: number;
};

export type CarbonCreditResult = {
  farm_id?: string;
  crop: string;
  farm_area: number;
  area_unit: string;
  baseline_emission_tco2e: number;
  project_emission_tco2e: number;
  estimated_co2e_reduction_tco2e: number;
  estimated_carbon_credit_potential: number;
  unit: string;
  carbon_status: string;
};

export const sendOtpToPhone = async (payload: { phone: string; role: AccountRole; name?: string }) => {
  const { data } = await apiClient.post<{ test_otp?: string }>("/auth/send-otp", payload);
  return data;
};

type AccountIdentity = { userId: string; phone: string; name: string; role: AccountRole };

export const fetchCurrentAccount = async () =>
  (await apiClient.get<AccountIdentity>("/auth/me")).data;

export type ChatFarmer = { id: string; name: string };
export type ChatConversation = {
  id: string; kind: "direct" | "group"; name: string; member_count: number;
  members: { id: string; name: string }[]; last_message: string; last_message_at: string; unread_count: number;
};
export type ChatMessage = {
  id: string; sender_id: string; sender_name: string; text?: string | null;
  media?: { url: string; mime_type: string; file_name: string } | null;
  location?: { latitude: number; longitude: number; label?: string | null } | null;
  created_at: string;
};

export const fetchChatUnreadCount = async (): Promise<number> =>
  Number((await apiClient.get("/conversations/unread-count")).data?.count || 0);
export const fetchConversations = async (): Promise<ChatConversation[]> =>
  (await apiClient.get("/conversations")).data?.conversations || [];
export const fetchChatFarmers = async (): Promise<ChatFarmer[]> =>
  (await apiClient.get("/conversations/farmers")).data?.farmers || [];
export const createDirectConversation = async (participant_id: string): Promise<ChatConversation> =>
  (await apiClient.post("/conversations/direct", { participant_id })).data;
export const createGroupConversation = async (name: string, participant_ids: string[]): Promise<ChatConversation> =>
  (await apiClient.post("/conversations/group", { name, participant_ids })).data;
export const fetchChatMessages = async (conversationId: string): Promise<ChatMessage[]> =>
  (await apiClient.get(`/conversations/${conversationId}/messages`)).data?.messages || [];
export const sendChatMessage = async (conversationId: string, payload: {
  text?: string; media?: { data: string; mime_type: string; file_name: string }; location?: { latitude: number; longitude: number; label?: string };
}): Promise<ChatMessage> => (await apiClient.post(`/conversations/${conversationId}/messages`, payload)).data;

export const verifyOtpWithBackend = async (payload: { phone: string; otp: string }) => {
  const { data } = await apiClient.post<AccountIdentity & { access_token: string }>("/auth/verify-otp", payload);
  return { userId: data.userId, accessToken: data.access_token, phone: data.phone, name: data.name, role: data.role };
};

export const predictCrop = async (payload: CropPredictionInput): Promise<CropPredictionResult> => {
  const { data } = await apiClient.post("/predict", payload);
  const crop = data.recommended_crop;
  return {
    recommended_crop: crop,
    confidence: data.confidence ?? 0.92,
    suitable_soil: data.suitable_soil ?? "Balanced loamy soil with stable pH",
    suitable_temperature: data.suitable_temperature ?? `${payload.temperature.toFixed(1)} deg C observed`,
    suitable_rainfall: data.suitable_rainfall ?? `${payload.rainfall.toFixed(0)} mm rainfall profile`,
    reasons: data.reasons ?? [
      "The entered NPK values align with the model's crop profile.",
      "Humidity, temperature, and rainfall are compatible with this recommendation.",
      "Soil pH is within a practical range for the predicted crop.",
    ],
  };
};

export const predictMarketPrice = async (payload: MarketPredictionPayload): Promise<MarketPredictionResult> => {
  const { data } = await apiClient.post("/market/predict", payload);
  return {
    crop: data?.crop ?? payload.crop,
    market: data?.market ?? payload.market,
    variety: data?.variety ?? payload.variety,
    current_price: Number(data?.current_price ?? 0),
    predicted_price: Number(data?.predicted_price ?? 0),
    prediction_date: data?.prediction_date ?? new Date().toISOString().slice(0, 10),
  };
};

export const calculateCarbonCredit = async (payload: CarbonCreditPayload): Promise<CarbonCreditResult> => {
  const { data } = await apiClient.post("/carbon-credit", payload);
  return {
    farm_id: data?.farm_id ?? payload.farm_id,
    crop: data?.crop ?? payload.crop,
    farm_area: Number(data?.farm_area ?? payload.farm_area),
    area_unit: data?.area_unit ?? payload.area_unit,
    baseline_emission_tco2e: Number(data?.baseline_emission_tco2e ?? 0),
    project_emission_tco2e: Number(data?.project_emission_tco2e ?? 0),
    estimated_co2e_reduction_tco2e: Number(data?.estimated_co2e_reduction_tco2e ?? 0),
    estimated_carbon_credit_potential: Number(data?.estimated_carbon_credit_potential ?? 0),
    unit: data?.unit ?? "tCO2e",
    carbon_status: data?.carbon_status ?? "Estimated",
  };
};

export const createFarm = async (payload: FarmFormValues): Promise<Farm> => {
  const backendPayload = {
    user_id: payload.user_id,
    farm_name: payload.farm_name,
    crop_name: payload.crop_name,
    area: payload.area,
    // The API's Farm schema expects map coordinates inside `location`.
    // Keep this explicit so a map tap is always sent as numeric latitude
    // and longitude, rather than relying on text-input values.
    location: {
      latitude: Number(payload.location.latitude),
      longitude: Number(payload.location.longitude),
    },
    planting_date: payload.planting_date || null,
    soil_type: payload.soil_type || null,
    irrigation_type: payload.irrigation_type || null,
    description: payload.description || null,
  };
  const { data } = await apiClient.post("/farm", backendPayload);
  return {
    ...payload,
    id: data?.farm_id,
    _id: data?.farm_id,
    status: "Active",
  };
};

const normalizeFarm = (farm: Farm): Farm => ({
  ...farm,
  id: farm.id || farm._id,
  _id: farm._id || farm.id,
  status: farm.status || "Active",
});

export const fetchFarms = async (): Promise<Farm[]> => {
  const { data } = await apiClient.get("/farms");
  return (data?.farms || []).map(normalizeFarm);
};

export const fetchFarmIrrigationReport = async (farmId: string, reportDate?: string): Promise<IrrigationReport> => {
  try {
    const { data } = await apiClient.get(`/farm/${farmId}/irrigation`, {
      params: reportDate ? { report_date: reportDate } : undefined,
    });
    return data;
  } catch (error: any) {
    if (String(error?.message || "").toLowerCase().includes("no satellite image")) {
      return {
        farm_id: farmId,
        report_date: new Date().toISOString().slice(0, 10),
        crop_name: "",
        satellite: {
          average_ndvi: null,
          health_score: null,
          healthy_area: null,
          status: "Satellite data unavailable",
          satellite_image_url: null,
          ndvi_image_url: null,
          recommendation: "Satellite data is unavailable for this farm right now. Try again after new imagery is available.",
        },
        soil_moisture: {
          soil_moisture_score: null,
          soil_moisture_level: "Unavailable",
        },
        recommendation: {
          irrigation_status: "Unavailable",
          recommendation: "Satellite data is unavailable for this farm right now. Try again after new imagery is available.",
          best_irrigation_time: null,
          soil_moisture_level: "Unavailable",
          soil_moisture_score: null,
          estimated_water_required_liters: null,
          estimated_water_saved_liters: null,
          generated_at: null,
        },
      };
    }
    throw error;
  }
};

export const fetchFarmIrrigationReports = async (farmId: string): Promise<IrrigationReport[]> => {
  const { data } = await apiClient.get(`/farm/${farmId}/irrigation/reports`);
  const reports = Array.isArray(data) ? data : data?.reports || data?.irrigation_reports || [];
  return keepLastReportByDate(reports).sort((a: IrrigationReport, b: IrrigationReport) => {
    const dayA = typeof a.crop_day === "number" ? a.crop_day : Number.MAX_SAFE_INTEGER;
    const dayB = typeof b.crop_day === "number" ? b.crop_day : Number.MAX_SAFE_INTEGER;
    return dayA - dayB;
  });
};

const keepLastReportByDate = (reports: IrrigationReport[]) => {
  const reportsByDate = new Map<string, IrrigationReport>();
  const reportsWithoutDate: IrrigationReport[] = [];

  reports.forEach((report) => {
    if (report.report_date) {
      reportsByDate.set(report.report_date, report);
      return;
    }
    reportsWithoutDate.push(report);
  });

  return [...reportsByDate.values(), ...reportsWithoutDate];
};

export type DiseasePredictionResult = {
  predicted_class?: string;
  crop?: string;
  disease?: string;
  confidence?: number;
  risk_level?: string;
  class_probabilities?: Record<string, number>;
  risk_assessment?: {
    risk_level?: string;
    base_risk?: string;
    confidence?: number;
    disease_severity?: string;
    risk_factors?: string[];
    risk_multiplier?: number;
    assessment_timestamp?: string;
    recommendations?: string[];
  };
  disease_info?: {
    description?: string;
    symptoms?: string[];
    solutions?: string[];
    prevention?: string[];
  };
  prediction_timestamp?: string;
  explanation?: {
    explanation_image?: string;
    predicted_class?: string;
    confidence?: number;
    error?: string;
    save_path?: string;
  };
};

export const DISEASE_API_BASE_URL = process.env.EXPO_PUBLIC_DISEASE_API_BASE_URL || getApiBaseUrl(8000);
const DISEASE_PREDICT_PATH = process.env.EXPO_PUBLIC_DISEASE_PREDICT_PATH || "/disease/predict";

const diseaseApiClient = create({
  baseURL: DISEASE_API_BASE_URL,
  timeout: 60000,
});

export const predictDisease = async (payload: {
  uri: string;
  fileName?: string | null;
  mimeType?: string | null;
  includeExplanation?: boolean;
}): Promise<DiseasePredictionResult> => {
  const formData = new FormData();
  formData.append("include_explanation", String(payload.includeExplanation ?? true));

  const fileName = payload.fileName || "leaf-image.jpg";
  const mimeType = payload.mimeType || "image/jpeg";

  if (Platform.OS === "web") {
    const imageResponse = await fetch(payload.uri);
    const imageBlob = await imageResponse.blob();
    const imageFile = new File([imageBlob], fileName, { type: imageBlob.type || mimeType });
    formData.append("file", imageFile);
  } else {
    formData.append("file", {
      uri: payload.uri,
      name: fileName,
      type: mimeType,
    } as never);
  }

  const client = DISEASE_API_BASE_URL === getApiBaseUrl(8000) ? apiClient : diseaseApiClient;
  // Do not set Content-Type here. Axios must generate the multipart boundary;
  // setting it manually can make React Native send a part whose contents cannot
  // be reconstructed correctly by the API.
  const { data } = await client.post(DISEASE_PREDICT_PATH, formData);

  return data;
};
