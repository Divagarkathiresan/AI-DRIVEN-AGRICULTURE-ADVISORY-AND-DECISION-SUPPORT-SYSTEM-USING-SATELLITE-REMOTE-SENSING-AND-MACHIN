import { apiClient, bindRequestToSession, UPLOAD_TIMEOUT_MS } from "./client";

export type ListingFields = {
  crop_name: string;
  variety: string;
  description: string;
  quality: string;
  unit: string;
  location: string;
  quantity: number;
  price: number;
  available: boolean;
};

export type Listing = ListingFields & { id: string; version: number };
export type FarmerListing = Listing & { reserved?: number };
export type ListingDetail = Listing & { image: string; farmer: { name: string; location: string } };
export type PriceSuggestionRequest = Pick<ListingFields, "crop_name" | "variety" | "quality" | "quantity" | "unit" | "location"> & {
  farm_id: string;
};
export type PriceSuggestion = { price: number };
export type EquipmentFields = {
  equipment_type: string;
  price: number;
  rental_unit: "hour" | "day";
  location: string;
  start_at: string;
  end_at: string;
};
export type EquipmentAction = "request" | "approve" | "decline" | "return" | "cancel" | "revoke";
export type EquipmentStatus = "available" | "requested" | "lent" | "revoked" | "expired";
type EquipmentParty = { id: string; name: string };
export type EquipmentListing = Omit<EquipmentFields, "start_at" | "end_at"> & {
  id: string;
  status: EquipmentStatus;
  overdue: boolean;
  start_at: string | null;
  end_at: string | null;
  requested_by: EquipmentParty | null;
  lent_to: EquipmentParty | null;
  images: string[];
  created_at: string;
  updated_at: string;
  farmer_name?: string;
};
export type Profile = { name: string; phone: string; location: string };
export type OrderStatus = "Pending" | "Accepted" | "Processing" | "Completed" | "Rejected" | "Cancelled";
export type OrderNotification = {
  id: string;
  order_id: string;
  status: OrderStatus;
  title: string;
  message: string;
  read: boolean;
  created_at: string;
};
export type Order = {
  id: string;
  crop_name: string;
  variety: string;
  quantity: number;
  unit: string;
  unit_price: number;
  total_price: number;
  status: OrderStatus;
  buyer: Profile;
  farmer: Profile;
  location: string;
  delivery_address: string;
  history: { status: OrderStatus; at: string }[];
};

export type Filters = {
  crop: string;
  quality: string;
  location: string;
  min_price: string;
  max_price: string;
  sort: "newest" | "crop" | "price" | "quality" | "location";
  direction: "asc" | "desc";
};

type Page<T> = { items: T[]; has_more: boolean };
export type OrderRequest = {
  listing_id: string;
  quantity: number;
  expected_price: number;
  expected_unit: string;
  expected_crop_name?: string;
  expected_variety?: string;
  expected_quality?: string;
  delivery_address: string;
  request_id: string;
};
const base = "/supply-chain";

export const getListings = async (page: number) =>
  (await apiClient.get<Page<FarmerListing>>(`${base}/listings`, { params: { page } })).data;

export const createListing = async (fields: ListingFields & { image: string }) =>
  (await apiClient.post<FarmerListing>(`${base}/listings`, fields, { timeout: UPLOAD_TIMEOUT_MS })).data;

export const updateListing = async (id: string, fields: ListingFields & { version: number; image?: string }) =>
  (await apiClient.put<FarmerListing>(`${base}/listings/${id}`, fields, { timeout: UPLOAD_TIMEOUT_MS })).data;

export const removeListing = async (id: string) => apiClient.delete(`${base}/listings/${id}`);

export const suggestListingPrice = async (payload: PriceSuggestionRequest) =>
  (await apiClient.post<PriceSuggestion>(`${base}/price-suggestion`, payload, { timeout: 40_000 })).data;

export const getEquipmentListings = async (page: number) =>
  (await apiClient.get<Page<EquipmentListing>>(`${base}/equipment`, { params: { page } })).data;

export const getEquipmentLentToMe = async (page: number) =>
  (await apiClient.get<Page<EquipmentListing>>(`${base}/equipment/lent-to-me`, { params: { page } })).data;

export const createEquipmentListing = async (payload: EquipmentFields & { images: string[] }) =>
  (await apiClient.post<EquipmentListing>(`${base}/equipment`, payload, { timeout: UPLOAD_TIMEOUT_MS })).data;

export const changeEquipmentStatus = async (id: string, action: EquipmentAction, borrowerId?: string) =>
  (await apiClient.patch<EquipmentListing>(`${base}/equipment/${id}/${action}`, borrowerId ? { borrower_id: borrowerId } : undefined)).data;

export const removeAllEquipmentListings = async () =>
  (await apiClient.delete<{ deleted: number; skipped: number }>(`${base}/equipment`)).data;

export const browseEquipmentListings = async (filters: { equipment_type: string; location: string }, page: number) =>
  (await apiClient.get<Page<EquipmentListing>>(`${base}/equipment/available`, { params: { ...filters, page } })).data;

export const browseListings = async (filters: Filters, page: number) => {
  const params = { ...filters, min_price: filters.min_price || undefined, max_price: filters.max_price || undefined, page };
  return (await apiClient.get<Page<Listing>>(`${base}/marketplace`, { params })).data;
};

export const getListingDetail = async (id: string) =>
  (await apiClient.get<ListingDetail>(`${base}/marketplace/${id}`)).data;

export const getOrders = async (history: boolean, page: number) =>
  (await apiClient.get<Page<Order>>(`${base}/orders`, { params: { history, page } })).data;

export const getOrderNotifications = async (page = 1) =>
  (await apiClient.get<Page<OrderNotification> & { unread_count: number }>(`${base}/notifications`, { params: { page } })).data;

export const markOrderNotificationsRead = async (ids: string[]) =>
  apiClient.patch(`${base}/notifications/read`, { ids });

export const clearOrderNotifications = async () =>
  apiClient.delete(`${base}/notifications`);

export const placeOrder = async (order: OrderRequest, accessToken: string) =>
  (await apiClient.post<Order>(`${base}/orders`, order, bindRequestToSession(accessToken))).data;

export const changeOrderStatus = async (id: string, status: OrderStatus) =>
  (await apiClient.patch<Order>(`${base}/orders/${id}/status`, { status })).data;

export const getBuyerProfile = async () =>
  (await apiClient.get<Profile>("/buyer/profile")).data;

export const updateBuyerProfile = async (profile: Omit<Profile, "phone">) =>
  (await apiClient.patch<Profile>("/buyer/profile", profile)).data;
