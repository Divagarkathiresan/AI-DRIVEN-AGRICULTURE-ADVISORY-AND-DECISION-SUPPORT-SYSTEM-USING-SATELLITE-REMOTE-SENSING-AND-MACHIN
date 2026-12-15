import { useState } from "react";
import { Image, Text, View } from "react-native";
import { router } from "expo-router";
import * as ImagePicker from "expo-image-picker";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { AppScreen } from "@/components/screen";
import { AppButton, Card, FieldInput, SectionHeader } from "@/components/ui";
import { useToast } from "@/components/toast";
import {
  ChoiceRow, LoadState, OrderList, PageControls, formatPrice, parseAmount, supplyQuery, supplyStyles,
} from "@/components/supply-chain/shared";
import { createListing, getListings, removeListing, updateListing, type Listing, type ListingFields } from "@/services/api/supplyChain";
import { useAppStore } from "@/store/appStore";

type FarmerTab = "listings" | "orders" | "history";
const farmerTabs: { value: FarmerTab; label: string }[] = [
  { value: "listings", label: "Listings" }, { value: "orders", label: "Incoming orders" }, { value: "history", label: "Sales history" },
];
const textFields = [
  ["crop_name", "Crop name"], ["variety", "Variety"], ["description", "Description"], ["quality", "Quality"],
  ["unit", "Unit (e.g. kg)"], ["location", "Location"],
] as const;
const emptyListing = {
  crop_name: "", variety: "", description: "", quality: "", unit: "", location: "", quantity: 0, price: 0, available: true,
};

export function SupplyChainScreen() {
  const [tab, setTab] = useState<FarmerTab>("listings");
  return (
    <AppScreen withNav>
      <AppButton title="Farmer dashboard" variant="ghost" onPress={() => router.replace("/homepage")} />
      <SectionHeader title="Supply Chain Management" />
      <ChoiceRow value={tab} onChange={setTab} options={farmerTabs} />
      {tab === "listings" ? <FarmerListings /> : <OrderList key={tab} farmer history={tab === "history"} />}
    </AppScreen>
  );
}

function FarmerListings() {
  const userId = useAppStore((state) => state.auth.userId);
  const queryClient = useQueryClient();
  const toast = useToast();
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Listing | "new" | null>(null);
  const [confirmRemoval, setConfirmRemoval] = useState<string | null>(null);
  const queryKey = [...supplyQuery(userId), "listings"];
  const listings = useQuery({ queryKey: [...queryKey, page], queryFn: () => getListings(page) });
  const remove = useMutation({
    mutationFn: removeListing,
    onSuccess: () => {
      setConfirmRemoval(null);
      toast.show("Listing removed.", "success");
    },
    onError: (error) => toast.show(error.message, "error"),
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  });
  if (editing) {
    return (
      <ListingEditor listing={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} onSaved={() => {
        setEditing(null);
        if (editing === "new") setPage(1);
      }} />
    );
  }
  return (
    <>
      <AppButton title="Create listing" onPress={() => setEditing("new")} />
      <LoadState loading={listings.isPending} error={listings.error} retry={() => listings.refetch()}>
        <AppButton title="Refresh listings" variant="secondary" loading={listings.isFetching} onPress={() => listings.refetch()} />
        {listings.data?.items.length === 0 && <Text style={supplyStyles.info}>No listings on this page.</Text>}
        {listings.data?.items.map((listing) => (
          <Card key={listing.id} style={supplyStyles.card}>
            <SectionHeader title={`${listing.crop_name} · ${listing.variety}`} caption={`${listing.quality} · ${listing.location}`} />
            <Text style={supplyStyles.strong}>{formatPrice(listing.price)} per {listing.unit}</Text>
            <Text style={supplyStyles.info}>
              {listing.quantity} {listing.unit} in stock · {listing.available ? (listing.quantity > 0 ? "Listed" : "Out of stock") : "Hidden"}
            </Text>
            <Text style={supplyStyles.info}>{listing.description}</Text>
            <View style={supplyStyles.row}>
              {confirmRemoval === listing.id ? (
                <>
                  <AppButton title="Confirm removal" loading={remove.isPending} onPress={() => remove.mutate(listing.id)} />
                  <AppButton title="Keep listing" variant="ghost" onPress={() => setConfirmRemoval(null)} />
                </>
              ) : (
                <>
                  <AppButton title="Edit listing" variant="secondary" onPress={() => setEditing(listing)} />
                  <AppButton title="Remove" variant="ghost" onPress={() => setConfirmRemoval(listing.id)} />
                </>
              )}
            </View>
          </Card>
        ))}
        <PageControls page={page} more={listings.data?.has_more} setPage={setPage} />
      </LoadState>
    </>
  );
}

function ListingEditor({ listing, onClose, onSaved }: { listing?: Listing; onClose: () => void; onSaved: () => void }) {
  const [fields, setFields] = useState<ListingFields>(listing ?? emptyListing);
  const [quantity, setQuantity] = useState(listing ? String(listing.quantity) : "");
  const [price, setPrice] = useState(listing ? String(listing.price) : "");
  const [image, setImage] = useState<{ base64: string; uri: string }>();
  const [error, setError] = useState("");
  const userId = useAppStore((state) => state.auth.userId);
  const queryClient = useQueryClient();
  const toast = useToast();
  const save = useMutation({
    mutationFn: ({ values, photo }: { values: ListingFields; photo?: string }) =>
      listing ? updateListing(listing.id, { ...values, image: photo, version: listing.version })
        : createListing({ ...values, image: photo ?? "" }),
    onSuccess: () => {
      toast.show("Listing saved.", "success");
      onSaved();
    },
    onError: (failure) => setError(failure.message),
    onSettled: () => queryClient.invalidateQueries({ queryKey: [...supplyQuery(userId), "listings"] }),
  });

  const pickImage = async () => {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], base64: true, quality: 0.75 });
      if (result.canceled) return;
      const asset = result.assets[0];
      if (!asset.base64 || asset.base64.length > 4 * Math.ceil((2 * 1024 * 1024) / 3)
          || asset.width * asset.height > 12_000_000) {
        setError("Choose a JPEG, PNG, or WebP image up to 2 MB and 12 megapixels.");
        return;
      }
      setImage({ uri: asset.uri, base64: asset.base64 });
      setError("");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Unable to select an image.");
    }
  };

  const submit = () => {
    const values = { ...fields, quantity: parseAmount(quantity, 3), price: parseAmount(price, 2) };
    for (const [field, label] of textFields) {
      values[field] = values[field].trim();
      if (!values[field]) return setError(`${label} is required.`);
    }
    if (!Number.isFinite(values.quantity)) return setError("Enter stock from 0 to 1,000,000 with up to 3 decimal places.");
    if (!Number.isFinite(values.price) || values.price <= 0) return setError("Enter a positive price with up to 2 decimal places.");
    if (!listing && !image) return setError("Choose a crop image.");
    setError("");
    const { crop_name, variety, description, quality, unit, location, quantity: stock, price: unitPrice, available } = values;
    save.mutate({ values: { crop_name, variety, description, quality, unit, location, quantity: stock, price: unitPrice, available }, photo: image?.base64 });
  };

  return (
    <Card style={supplyStyles.card}>
      <SectionHeader title={listing ? "Edit listing" : "Create listing"} />
      {textFields.map(([field, label]) => (
        <FieldInput key={field} label={label} accessibilityLabel={label} value={fields[field]} multiline={field === "description"}
          maxLength={field === "description" ? 2000 : 120} onChangeText={(value) => setFields({ ...fields, [field]: value })} />
      ))}
      <FieldInput label="Available stock" accessibilityLabel="Available stock" value={quantity} onChangeText={setQuantity} keyboardType="decimal-pad" />
      <FieldInput label="Price per unit (INR)" accessibilityLabel="Price per unit (INR)" value={price} onChangeText={setPrice} keyboardType="decimal-pad" />
      <ChoiceRow value={fields.available ? "listed" : "hidden"} onChange={(value) => setFields({ ...fields, available: value === "listed" })}
        options={[{ value: "listed", label: "Listed" }, { value: "hidden", label: "Hidden" }]} />
      {image && <Image source={{ uri: image.uri }} style={supplyStyles.image} accessibilityLabel="Selected crop image" />}
      <AppButton title={listing || image ? "Replace crop image" : "Choose crop image"} variant="secondary" onPress={pickImage} />
      {!!error && <Text accessibilityRole="alert" style={supplyStyles.error}>{error}</Text>}
      <AppButton title="Save listing" loading={save.isPending} onPress={submit} />
      <AppButton title="Back to listings" variant="ghost" onPress={onClose} />
    </Card>
  );
}
