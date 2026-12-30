import Constants from "expo-constants";
import { Platform } from "react-native";
import axios, { create, isAxiosError, type AxiosRequestConfig, type AxiosResponse } from "axios";

import { useAppStore } from "@/store/appStore";
import { canRetryRequest, resolveImageUrl, retryAfterSeconds } from "@/utils/apiRules";
import { sessionExpiredMessage } from "@/utils/authSession";

const configuredBaseUrl = process.env.EXPO_PUBLIC_API_BASE_URL?.trim();

function isHttpsBaseUrl(value?: string) {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && Boolean(url.hostname) && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

export const apiConfigurationError = !__DEV__ && !isHttpsBaseUrl(configuredBaseUrl)
  ? "This release needs an HTTPS EXPO_PUBLIC_API_BASE_URL. Contact the app administrator."
  : null;

function getApiBaseUrl() {
  if (apiConfigurationError) return "";
  if (configuredBaseUrl) return configuredBaseUrl.replace(/\/+$/, "");
  if (Platform.OS === "web") return "http://127.0.0.1:8000";
  const host = Constants.expoConfig?.hostUri?.split(":")[0];
  if (host) return `http://${host}:8000`;
  return Platform.OS === "android" ? "http://10.0.2.2:8000" : "http://127.0.0.1:8000";
}

export const API_BASE_URL = getApiBaseUrl();
export const backendImageUrl = (path?: string | null) => resolveImageUrl(API_BASE_URL, path, __DEV__);

export class ApiError extends Error {
  readonly status?: number;
  readonly retryAfterSeconds?: number;
  readonly timedOut: boolean;

  constructor(message: string, status?: number, retryAfter?: number, timedOut = false) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.retryAfterSeconds = retryAfter;
    this.timedOut = timedOut;
  }
}

export const UPLOAD_TIMEOUT_MS = 90_000;

export const apiClient = create({ baseURL: API_BASE_URL, timeout: 12000 });

export async function revokeAuthSession(accessToken: string) {
  if (!API_BASE_URL) return;
  await axios.post(`${API_BASE_URL}/auth/logout`, undefined, {
    headers: { Authorization: `Bearer ${accessToken}` }, timeout: 5000,
  });
}

type RequestMetadata = { retryCount?: number; sessionToken?: string };
type RequestError = { response?: AxiosResponse; code?: string };

export function bindRequestToSession(accessToken: string): AxiosRequestConfig & RequestMetadata {
  return { sessionToken: accessToken };
}

function waitMessage(retryAfter?: number) {
  if (!retryAfter) return "Please try again shortly.";
  const inMinutes = retryAfter >= 60;
  const amount = inMinutes ? Math.ceil(retryAfter / 60) : retryAfter;
  const unit = inMinutes ? "minute" : "second";
  return `Try again in ${amount} ${unit}${amount === 1 ? "" : "s"}.`;
}

function isTimeout({ response, code }: RequestError) {
  return code === "ECONNABORTED" || code === "ETIMEDOUT" || response?.status === 504;
}

function getErrorMessage({ response, code }: RequestError, retryAfter?: number) {
  const status = response?.status;
  if (status === 429) return `Too many requests. ${waitMessage(retryAfter)}`;
  if (isTimeout({ response, code })) return "The request timed out. Please try again.";
  if (!status) return "Unable to reach the server. Check your connection and try again.";
  if (status >= 500) return "The service is temporarily unavailable. Please try again later.";

  const readable = (value: unknown) => {
    if (typeof value !== "string") return undefined;
    const message = value.trim();
    return message && !/\w+:\/\/|<\/?[a-z][^>]*>|^[{\[]/i.test(message) ? message : undefined;
  };
  const detail = response.data?.detail;
  if (Array.isArray(detail)) {
    const messages = detail.flatMap((item) => {
      const message = readable(item?.msg);
      if (!message) return [];
      const field = Array.isArray(item.loc) ? item.loc.slice(1).join(" ").replace(/_/g, " ") : "";
      return [field ? `${field}: ${message.replace(/^Value error, /i, "")}` : message];
    });
    if (messages.length) return messages.join("\n");
  }
  return readable(detail) || readable(response.data?.message) || "The server could not complete this request.";
}

apiClient.interceptors.request.use((config) => {
  if (apiConfigurationError) throw new ApiError(apiConfigurationError);
  const metadata = config as typeof config & RequestMetadata;
  const state = useAppStore.getState();
  const token = state.auth.accessToken;
  if (metadata.sessionToken !== undefined && metadata.sessionToken !== token) {
    throw new ApiError("Your session changed. Please try again.");
  }
  metadata.sessionToken = token;
  if (token) config.headers.set("Authorization", `Bearer ${token}`);
  if (config.data instanceof FormData) config.headers.setContentType(false);
  return config;
});

apiClient.interceptors.response.use(
  (response) => response,
  async (error: unknown) => {
    if (!isAxiosError(error)) throw error;
    const status = error.response?.status;
    const config = error.config as (typeof error.config & RequestMetadata) | undefined;
    if (status === 401 && config?.sessionToken) {
      void useAppStore.getState().expireSession(config.sessionToken).catch(() => undefined);
      throw new ApiError(sessionExpiredMessage, status);
    }

    if (config && !config.signal?.aborted && error.code !== "ERR_CANCELED"
      && (!status || status >= 500) && !config.retryCount
      && canRetryRequest(config.method, config.url, config.headers.get("Idempotency-Key"), config.data)) {
      config.retryCount = 1;
      await new Promise((resolve) => setTimeout(resolve, 500));
      return apiClient(config);
    }

    const retryAfter = retryAfterSeconds(error.response?.headers["retry-after"]);
    if (status === 503 && config?.url === "/disease/predict") {
      throw new ApiError(`Disease detection is temporarily unavailable. ${waitMessage(retryAfter)}`, status, retryAfter);
    }
    throw new ApiError(getErrorMessage(error, retryAfter), status, retryAfter, isTimeout(error));
  },
);
