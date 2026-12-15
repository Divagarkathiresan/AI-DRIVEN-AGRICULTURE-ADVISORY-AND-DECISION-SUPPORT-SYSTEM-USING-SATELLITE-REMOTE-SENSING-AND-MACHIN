import { apiClient } from "./client";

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
export type ListingDetail = Listing & { image: string; farmer: { name: string; location: string } };
export type Profile = { name: string; phone: string; location: string };
export type OrderStatus = "Pending" | "Accepted" | "Processing" | "Completed" | "Rejected" | "Cancelled";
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
type OrderRequest = {
  listing_id: string;
  quantity: number;
  expected_price: number;
  expected_unit: string;
  request_id: string;
};
const base = "/supply-chain";

export const getListings = async (page: number) =>
  (await apiClient.get<Page<Listing>>(`${base}/listings`, { params: { page } })).data;

export const createListing = async (fields: ListingFields & { image: string }) =>
  (await apiClient.post<Listing>(`${base}/listings`, fields)).data;

export const updateListing = async (id: string, fields: ListingFields & { version: number; image?: string }) =>
  (await apiClient.put<Listing>(`${base}/listings/${id}`, fields)).data;

export const removeListing = async (id: string) => apiClient.delete(`${base}/listings/${id}`);

export const browseListings = async (filters: Filters, page: number) => {
  const params = { ...filters, min_price: filters.min_price || undefined, max_price: filters.max_price || undefined, page };
  return (await apiClient.get<Page<Listing>>(`${base}/marketplace`, { params })).data;
};

export const getListingDetail = async (id: string) =>
  (await apiClient.get<ListingDetail>(`${base}/marketplace/${id}`)).data;

export const getOrders = async (history: boolean, page: number) =>
  (await apiClient.get<Page<Order>>(`${base}/orders`, { params: { history, page } })).data;

export const placeOrder = async (order: OrderRequest) =>
  (await apiClient.post<Order>(`${base}/orders`, order)).data;

export const changeOrderStatus = async (id: string, status: OrderStatus) =>
  (await apiClient.patch<Order>(`${base}/orders/${id}/status`, { status })).data;

export const getBuyerProfile = async () =>
  (await apiClient.get<Profile>("/buyer/profile")).data;

export const updateBuyerProfile = async (profile: Omit<Profile, "phone">) =>
  (await apiClient.patch<Profile>("/buyer/profile", profile)).data;
