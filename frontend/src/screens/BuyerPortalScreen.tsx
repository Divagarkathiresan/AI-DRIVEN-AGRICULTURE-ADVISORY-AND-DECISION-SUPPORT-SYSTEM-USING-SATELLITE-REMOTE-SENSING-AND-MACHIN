import { useRef, useState } from "react";
import { Image, Text, View } from "react-native";
import { router } from "expo-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { AppScreen } from "@/components/screen";
import { useToast } from "@/components/toast";
import { AppButton, Card, FieldInput, SectionHeader } from "@/components/ui";
import {
  ChoiceRow, LoadState, OrderList, PageControls, formatPrice, parseAmount, supplyQuery, supplyStyles,
} from "@/components/supply-chain/shared";
import {
  browseListings, getBuyerProfile, getListingDetail, placeOrder, updateBuyerProfile, type Filters, type Profile,
} from "@/services/api/supplyChain";
import { useAppStore } from "@/store/appStore";

type BuyerTab = "market" | "orders" | "history" | "profile";
const buyerTabs: { value: BuyerTab; label: string }[] = [
  { value: "market", label: "Marketplace" }, { value: "orders", label: "My orders" },
  { value: "history", label: "History" }, { value: "profile", label: "Profile" },
];
const initialFilters: Filters = { crop: "", quality: "", location: "", min_price: "", max_price: "", sort: "newest", direction: "desc" };
const filterFields = [
  ["crop", "Crop or variety"], ["quality", "Quality"], ["location", "Location"],
  ["min_price", "Minimum price (INR)"], ["max_price", "Maximum price (INR)"],
] as const;

export function BuyerPortalScreen() {
  const [tab, setTab] = useState<BuyerTab>("market");
  const logout = useAppStore((state) => state.logout);
  const toast = useToast();
  const onLogout = async () => {
    try {
      await logout();
      router.replace("/login");
    } catch (error) {
      toast.show(error instanceof Error ? error.message : "Unable to log out.", "error");
    }
  };

  return (
    <AppScreen>
      <SectionHeader title="Buyer Portal" />
      <ChoiceRow value={tab} onChange={setTab} options={buyerTabs} />
      {tab === "market" && <Marketplace onOrder={() => setTab("orders")} />}
      {(tab === "orders" || tab === "history") && <OrderList key={tab} farmer={false} history={tab === "history"} />}
      {tab === "profile" && <BuyerProfile onLogout={onLogout} />}
    </AppScreen>
  );
}

function Marketplace({ onOrder }: { onOrder: () => void }) {
  const userId = useAppStore((state) => state.auth.userId);
  const [draft, setDraft] = useState(initialFilters);
  const [filters, setFilters] = useState(initialFilters);
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<string>();
  const [error, setError] = useState("");
  const market = useQuery({
    queryKey: [...supplyQuery(userId), "market", filters, page],
    queryFn: () => browseListings(filters, page),
  });

  const apply = () => {
    const min = draft.min_price.trim() ? parseAmount(draft.min_price, 2) : 0;
    const max = draft.max_price.trim() ? parseAmount(draft.max_price, 2) : 1_000_000;
    if (!Number.isFinite(min) || !Number.isFinite(max) || min < 0 || max <= 0 || min > max) {
      setError("Enter a valid price range up to ₹10,00,000.");
      return;
    }
    setError("");
    setPage(1);
    setFilters({ ...draft, min_price: min ? String(min) : "", max_price: draft.max_price.trim() ? String(max) : "" });
  };

  if (selectedId) return <ListingDetails id={selectedId} onBack={() => setSelectedId(undefined)} onOrder={onOrder} />;
  return (
    <>
      <Card style={supplyStyles.card}>
        <SectionHeader title="Find crops" />
        {filterFields.map(([field, label]) => (
          <FieldInput key={field} label={label} accessibilityLabel={label} value={draft[field]} maxLength={120}
            keyboardType={field.endsWith("price") ? "decimal-pad" : "default"}
            onChangeText={(value) => setDraft({ ...draft, [field]: value })} />
        ))}
        <SectionHeader title="Sort by" />
        <ChoiceRow value={draft.sort} onChange={(sort) => setDraft({ ...draft, sort, direction: sort === "newest" ? "desc" : "asc" })}
          options={[
            { value: "newest", label: "Date added" }, { value: "crop", label: "Crop" }, { value: "price", label: "Price" },
            { value: "quality", label: "Quality" }, { value: "location", label: "Location" },
          ]} />
        <ChoiceRow value={draft.direction} onChange={(direction) => setDraft({ ...draft, direction })}
          options={[{ value: "asc", label: "Ascending" }, { value: "desc", label: "Descending" }]} />
        {!!error && <Text accessibilityRole="alert" style={supplyStyles.error}>{error}</Text>}
        <View style={supplyStyles.row}>
          <AppButton title="Apply filters" onPress={apply} />
          <AppButton title="Clear filters" variant="ghost" onPress={() => {
            setDraft(initialFilters);
            setFilters(initialFilters);
            setPage(1);
            setError("");
          }} />
        </View>
      </Card>
      <LoadState loading={market.isPending} error={market.error} retry={() => market.refetch()}>
        {market.data?.items.length === 0 && <Text style={supplyStyles.info}>No available crops match these filters.</Text>}
        {market.data?.items.map((listing) => (
          <Card key={listing.id} style={supplyStyles.card}>
            <SectionHeader title={`${listing.crop_name} · ${listing.variety}`} caption={`${listing.quality} · ${listing.location}`} />
            <Text style={supplyStyles.strong}>{formatPrice(listing.price)} per {listing.unit}</Text>
            <Text style={supplyStyles.info}>{listing.quantity} {listing.unit} available</Text>
            <AppButton title="View crop" variant="secondary" onPress={() => setSelectedId(listing.id)} />
          </Card>
        ))}
        <PageControls page={page} more={market.data?.has_more} setPage={setPage} />
      </LoadState>
    </>
  );
}

function ListingDetails({ id, onBack, onOrder }: { id: string; onBack: () => void; onOrder: () => void }) {
  const userId = useAppStore((state) => state.auth.userId);
  const queryClient = useQueryClient();
  const toast = useToast();
  const [quantity, setQuantity] = useState("");
  const [error, setError] = useState("");
  const request = useRef<{ terms: string; id: string } | null>(null);
  const detail = useQuery({ queryKey: [...supplyQuery(userId), "detail", id], queryFn: () => getListingDetail(id) });
  const purchase = useMutation({
    mutationFn: placeOrder,
    onSuccess: (order) => {
      toast.show(`Order placed for ${formatPrice(order.total_price)}.`, "success");
      onOrder();
    },
    onError: (failure) => setError(failure.message),
    onSettled: () => queryClient.invalidateQueries({ queryKey: supplyQuery(userId) }),
  });
  const listing = detail.data;
  const amount = parseAmount(quantity, 3);
  const units = Number.isFinite(amount) ? Math.round(amount * 1000) : 0;
  const priceMinor = listing ? Math.round(listing.price * 100) : 0;
  const totalMinor = priceMinor * Math.floor(units / 1000) + Math.floor((priceMinor * (units % 1000) + 500) / 1000);

  const submit = () => {
    if (!listing || purchase.isPending) return;
    if (units <= 0 || amount > listing.quantity) {
      setError(`Enter a quantity up to ${listing.quantity} ${listing.unit} with at most 3 decimal places.`);
      return;
    }
    const terms = JSON.stringify([amount, listing.price, listing.unit]);
    if (request.current?.terms !== terms) {
      request.current = { terms, id: `order_${Date.now()}_${Math.random().toString(36).slice(2)}` };
    }
    setError("");
    purchase.mutate({
      listing_id: id, quantity: amount, expected_price: listing.price, expected_unit: listing.unit, request_id: request.current.id,
    });
  };

  return (
    <>
      <AppButton title="Back to marketplace" variant="ghost" onPress={onBack} />
      <LoadState loading={detail.isPending} error={detail.error} retry={() => detail.refetch()}>
        {listing && (
          <Card style={supplyStyles.card}>
            <Image source={{ uri: listing.image }} style={supplyStyles.image} accessibilityLabel={`${listing.crop_name} crop image`} />
            <SectionHeader title={`${listing.crop_name} · ${listing.variety}`} caption={`${listing.quality} · ${listing.location}`} />
            <Text style={supplyStyles.info}>{listing.description}</Text>
            <Text style={supplyStyles.info}>Farmer · {listing.farmer.name || "Name unavailable"} · {listing.farmer.location}</Text>
            <Text style={supplyStyles.strong}>{formatPrice(listing.price)} per {listing.unit}</Text>
            <Text style={supplyStyles.info}>{listing.quantity} {listing.unit} available</Text>
            <FieldInput label={`Purchase quantity (${listing.unit})`} accessibilityLabel="Purchase quantity" value={quantity}
              onChangeText={setQuantity} keyboardType="decimal-pad" />
            <Text style={supplyStyles.strong}>Total {formatPrice(totalMinor / 100)}</Text>
            <AppButton title="Place order" loading={purchase.isPending} onPress={submit} />
          </Card>
        )}
      </LoadState>
      {!!error && <Text accessibilityRole="alert" style={supplyStyles.error}>{error}</Text>}
    </>
  );
}

function BuyerProfile({ onLogout }: { onLogout: () => void }) {
  const userId = useAppStore((state) => state.auth.userId);
  const queryKey = [...supplyQuery(userId), "profile"];
  const profile = useQuery({ queryKey, queryFn: getBuyerProfile });
  return (
    <>
      <LoadState loading={profile.isPending} error={profile.error} retry={() => profile.refetch()}>
        {profile.data && <ProfileEditor profile={profile.data} queryKey={queryKey} />}
      </LoadState>
      <AppButton title="Log out" variant="ghost" onPress={onLogout} />
    </>
  );
}

function ProfileEditor({ profile, queryKey }: { profile: Profile; queryKey: string[] }) {
  const [name, setName] = useState(profile.name);
  const [location, setLocation] = useState(profile.location);
  const [error, setError] = useState("");
  const toast = useToast();
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: updateBuyerProfile,
    onSuccess: (result) => {
      queryClient.setQueryData(queryKey, result);
      setName(result.name);
      setLocation(result.location);
      toast.show("Profile saved.", "success");
    },
    onError: (failure) => setError(failure.message),
  });
  return (
    <Card style={supplyStyles.card}>
      <SectionHeader title="Buyer profile" caption={`Verified phone · ${profile.phone}`} />
      <FieldInput label="Name" accessibilityLabel="Name" value={name} onChangeText={setName} maxLength={100} />
      <FieldInput label="Location" accessibilityLabel="Location" value={location} onChangeText={setLocation} maxLength={120} />
      {!!error && <Text accessibilityRole="alert" style={supplyStyles.error}>{error}</Text>}
      <AppButton title="Save profile" loading={save.isPending} onPress={() => {
        if (name.trim().length < 2) {
          setError("Enter your full name.");
          return;
        }
        setError("");
        save.mutate({ name: name.trim(), location: location.trim() });
      }} />
    </Card>
  );
}
