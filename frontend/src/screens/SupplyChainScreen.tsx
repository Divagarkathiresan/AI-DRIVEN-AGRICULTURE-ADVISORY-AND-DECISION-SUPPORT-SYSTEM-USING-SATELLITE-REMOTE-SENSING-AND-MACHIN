import { useMemo, useState } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import * as ImagePicker from "expo-image-picker";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown } from "lucide-react-native";

import { AppScreen } from "@/components/screen";
import { AppButton, Card, FieldInput, SectionHeader } from "@/components/ui";
import { useToast } from "@/components/toast";
import {
  ChoiceRow, LoadState, OrderList, PageControls, formatPrice, parseAmount, supplyQuery, supplyStyles,
} from "@/components/supply-chain/shared";
import { createListing, getListings, removeListing, updateListing, type Listing, type ListingFields } from "@/services/api/supplyChain";
import { useAppStore } from "@/store/appStore";
import { useFarmerFarms } from "@/hooks/use-farmer-data";
import { palette } from "@/theme/agriculture";

type FarmerTab = "listings" | "orders" | "history";
const farmerTabs: { value: FarmerTab; label: string }[] = [
  { value: "listings", label: "Listings" }, { value: "orders", label: "Incoming orders" }, { value: "history", label: "Sales history" },
];
const textFields = [
  ["crop_name", "Farm yield"], ["variety", "Variety"], ["description", "Description"], ["quality", "Quality"],
  ["unit", "Unit (e.g. kg)"], ["location", "Location"],
] as const;
const listingFields = [
  ["variety", "Variety"], ["description", "Description"], ["unit", "Unit (e.g. kg)"], ["location", "Location"],
] as const;
const qualityOptions = [
  { value: "Good", label: "Good" },
  { value: "Better", label: "Better" },
] as const;
const emptyListing = {
  crop_name: "", variety: "", description: "", quality: "", unit: "", location: "", quantity: 0, price: 0, available: true,
};

export function SupplyChainScreen() {
  const [tab, setTab] = useState<FarmerTab>("listings");
  return (
    <AppScreen withNav>
      <AppButton title="Farmer dashboard" variant="ghost" onPress={() => router.replace("/homepage")} />
      <SectionHeader title="Crop listings" caption="Create listings, manage availability, and follow incoming orders." />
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
  const farms = useFarmerFarms();
  const yieldOptions = useMemo(() => {
    const options = (farms.data ?? [])
      .filter((farm) => Boolean(farm.crop_name?.trim()))
      .map((farm) => ({ value: farm.crop_name.trim(), label: `${farm.crop_name.trim()} · ${farm.farm_name || "Farm yield"}` }));
    if (fields.crop_name && !options.some((option) => option.value === fields.crop_name)) {
      options.unshift({ value: fields.crop_name, label: fields.crop_name });
    }
    return options.filter((option, index, all) => all.findIndex((item) => item.value === option.value) === index);
  }, [farms.data, fields.crop_name]);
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
      <SectionHeader title={listing ? "Edit farm-yield listing" : "Sell a farm yield"} caption="List produce harvested from one of your saved farms." />
      <DropdownField
        label="Farm yield"
        value={fields.crop_name}
        placeholder={farms.isPending ? "Loading your farms…" : "Choose a crop from your farms"}
        options={yieldOptions}
        disabled={farms.isPending || yieldOptions.length === 0}
        onChange={(crop_name) => setFields({ ...fields, crop_name })}
      />
      {!farms.isPending && yieldOptions.length === 0 && !listing && <Text style={styles.helperText}>Add a farm with a crop first, then return here to list its yield.</Text>}
      <DropdownField label="Quality" value={fields.quality} placeholder="Choose quality" options={qualityOptions}
        onChange={(quality) => setFields({ ...fields, quality })} />
      {listingFields.map(([field, label]) => (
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

function DropdownField({ label, value, placeholder, options, onChange, disabled = false }: {
  label: string; value: string; placeholder: string; options: readonly { value: string; label: string }[];
  onChange: (value: string) => void; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const selected = options.find((option) => option.value === value);
  return (
    <View style={styles.dropdownWrap}>
      <Text style={styles.dropdownLabel}>{label}</Text>
      <Pressable disabled={disabled} onPress={() => setOpen((current) => !current)} style={[styles.dropdownButton, disabled && styles.dropdownDisabled]}>
        <Text style={[styles.dropdownValue, !selected && styles.dropdownPlaceholder]} numberOfLines={1}>{selected?.label || placeholder}</Text>
        <ChevronDown size={19} color={palette.primary} />
      </Pressable>
      {open && !disabled && <View style={styles.dropdownMenu}>
        {options.map((option) => {
          const active = option.value === value;
          return <Pressable key={option.value} style={[styles.dropdownOption, active && styles.dropdownOptionActive]} onPress={() => { onChange(option.value); setOpen(false); }}>
            <Text style={[styles.dropdownOptionText, active && styles.dropdownOptionTextActive]}>{option.label}</Text>
            {active && <Check size={17} color={palette.primary} />}
          </Pressable>;
        })}
      </View>}
    </View>
  );
}

const styles = StyleSheet.create({
  helperText: { color: palette.muted, fontSize: 12, lineHeight: 18, marginTop: -4 },
  dropdownWrap: { gap: 7 },
  dropdownLabel: { color: palette.text, fontWeight: "700", fontSize: 14 },
  dropdownButton: { minHeight: 54, borderWidth: 1, borderColor: palette.border, borderRadius: 20, backgroundColor: "#FFFFFF", paddingHorizontal: 16, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  dropdownDisabled: { backgroundColor: "#F4F6F2", opacity: 0.72 },
  dropdownValue: { flex: 1, color: palette.text, fontSize: 15, fontWeight: "600" },
  dropdownPlaceholder: { color: "#8C9685", fontWeight: "400" },
  dropdownMenu: { borderWidth: 1, borderColor: "#D8ECD6", borderRadius: 18, backgroundColor: "#FFFFFF", overflow: "hidden" },
  dropdownOption: { minHeight: 48, paddingHorizontal: 16, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  dropdownOptionActive: { backgroundColor: palette.lightGreen },
  dropdownOptionText: { color: palette.text, fontSize: 14, fontWeight: "600" },
  dropdownOptionTextActive: { color: palette.primaryDark, fontWeight: "800" },
});
