import { type ReactNode, useMemo, useState } from "react";
import { Image, Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import * as ImagePicker from "expo-image-picker";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Bell, CalendarDays, Check, ChevronDown, Clock3, MapPin, Package, Search, Tractor } from "lucide-react-native";

import { AppScreen } from "@/components/screen";
import { AppButton, Card, FieldInput, SectionHeader } from "@/components/ui";
import { useToast } from "@/components/toast";
import {
  ChoiceRow, LoadState, OrderList, PageControls, formatPrice, parseAmount, supplyQuery, supplyStyles,
} from "@/components/supply-chain/shared";
import { browseEquipmentListings, createEquipmentListing, createListing, getEquipmentLentToMe, getEquipmentListings, getListings, getOrderNotifications, lendEquipmentListing, removeAllEquipmentListings, removeListing, revokeEquipmentListing, suggestListingPrice, updateListing, type EquipmentFields, type EquipmentListing, type Listing, type ListingFields, type PriceSuggestion } from "@/services/api/supplyChain";
import { useAppStore } from "@/store/appStore";
import { useFarmerFarms } from "@/hooks/use-farmer-data";
import { palette } from "@/theme/agriculture";

type FarmerTab = "listings" | "orders" | "history";
type ListingsView = "browse-equipment" | "choose" | "equipment" | "yields";
const farmerTabs: { value: FarmerTab; label: string }[] = [
  { value: "listings", label: "Listings" }, { value: "orders", label: "Incoming orders" }, { value: "history", label: "Sales history" },
];
const textFields = [
  ["crop_name", "Farm yield"], ["variety", "Variety"], ["description", "Description"], ["quality", "Quality"],
  ["unit", "Unit (e.g. kg)"], ["location", "District"],
] as const;
const listingFields = [
  ["variety", "Variety"], ["description", "Description"],
] as const;
const qualityOptions = [
  { value: "Good", label: "Good" },
  { value: "Better", label: "Better" },
] as const;
const sellingUnitOptions = [
  { value: "gram", label: "Gram (g)" },
  { value: "kilogram", label: "Kilogram (kg)" },
  { value: "quintal", label: "Quintal (100 kg)" },
  { value: "tonne", label: "Tonne (1,000 kg)" },
] as const;
const normalizeSellingUnit = (unit: string) => {
  const value = unit.trim().toLowerCase();
  if (["g", "gram", "grams"].includes(value)) return "gram";
  if (["kg", "kgs", "kilogram", "kilograms"].includes(value)) return "kilogram";
  if (["q", "quintal", "quintals"].includes(value)) return "quintal";
  if (["t", "ton", "tons", "tonne", "tonnes"].includes(value)) return "tonne";
  return unit;
};
const emptyListing = {
  crop_name: "", variety: "", description: "", quality: "", unit: "", location: "", quantity: 0, price: 0, available: true,
};
const emptyEquipment: EquipmentFields = { equipment_type: "", price: 0, rental_unit: "day", location: "", start_at: "", end_at: "" };
const rentalUnitOptions = [{ value: "hour", label: "Per hour" }, { value: "day", label: "Per day" }] as const;
type EquipmentFilter = "all" | "revoked" | "completed";
const equipmentFilterOptions: { value: EquipmentFilter; label: string }[] = [
  { value: "all", label: "All lends" }, { value: "revoked", label: "Revoked" }, { value: "completed", label: "Completed" },
];

const dateValue = (date: Date) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const bookingDateOptions = () => Array.from({ length: 31 }, (_, index) => {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() + index);
  return { value: dateValue(date), label: date.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) };
});

const bookingTimeOptions = Array.from({ length: 48 }, (_, index) => {
  const hours = Math.floor(index / 2);
  const minutes = index % 2 ? 30 : 0;
  const value = `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
  return { value, label: new Date(2000, 0, 1, hours, minutes).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" }) };
});

const formatEquipmentWindow = (item: Pick<EquipmentListing, "start_at" | "end_at" | "rental_unit">) => {
  if (!item.start_at || !item.end_at) return "Schedule not set";
  const start = new Date(item.start_at);
  const end = new Date(item.end_at);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return "Schedule not set";
  const date = (value: Date) => value.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
  if (item.rental_unit === "hour") {
    const time = (value: Date) => value.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
    return `${date(start)} · ${time(start)} – ${time(end)}`;
  }
  return `${date(start)} – ${date(end)}`;
};

const isCompletedEquipment = (item: EquipmentListing) =>
  item.status === "available" && !!item.end_at && !Number.isNaN(Date.parse(item.end_at)) && Date.parse(item.end_at) <= Date.now();

const openEquipmentLocation = async (location: string, toast: ReturnType<typeof useToast>) => {
  const url = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(location)}`;
  try {
    await Linking.openURL(url);
  } catch {
    toast.show("Unable to open this location in Google Maps.", "error");
  }
};

export function SupplyChainScreen() {
  const [tab, setTab] = useState<FarmerTab>("listings");
  const [listingsView, setListingsView] = useState<ListingsView>("choose");
  const userId = useAppStore((state) => state.auth.userId);
  const notifications = useQuery({
    queryKey: [...supplyQuery(userId), "notifications"], queryFn: () => getOrderNotifications(), refetchInterval: 20_000,
  });
  const unread = notifications.data?.items.filter((notification) => !notification.read).length ?? 0;
  return (
    <AppScreen withNav>
      <View style={styles.topActions}>
        <Pressable style={styles.notificationButton} onPress={() => router.push("/notifications" as never)} accessibilityLabel="Open notifications">
          <Bell size={19} color={palette.text} />
          {unread > 0 && <View style={styles.notificationBadge}><Text style={styles.notificationBadgeText}>{unread > 9 ? "9+" : unread}</Text></View>}
        </Pressable>
      </View>
      {listingsView === "choose" ? (
        <ListingChoices onBrowseEquipment={() => setListingsView("browse-equipment")} onLendEquipment={() => setListingsView("equipment")} onSellYields={() => setListingsView("yields")} />
      ) : listingsView === "equipment" ? (
        <>
          <EquipmentLending />
        </>
      ) : listingsView === "browse-equipment" ? (
        <EquipmentBrowse />
      ) : (
        <>
          <SectionHeader title="Sell yields" caption="Create listings, manage availability, and follow incoming orders." />
          <ChoiceRow value={tab} onChange={setTab} options={farmerTabs} />
          {tab === "listings" ? <FarmerListings /> : <OrderList key={tab} farmer history={tab === "history"} />}
        </>
      )}
    </AppScreen>
  );
}

function ListingChoices({ onBrowseEquipment, onLendEquipment, onSellYields }: { onBrowseEquipment: () => void; onLendEquipment: () => void; onSellYields: () => void }) {
  return (
    <>
      <SectionHeader title="Listings" caption="Choose what you would like to list." />
      <View style={styles.listingChoiceGrid}>
        <Pressable style={styles.listingChoiceCard} onPress={onLendEquipment} accessibilityRole="button" accessibilityLabel="Lend agri equipment">
          <View style={styles.listingChoiceIcon}><Tractor size={27} color={palette.primary} /></View>
          <View style={styles.listingChoiceCopy}>
            <Text style={styles.listingChoiceTitle}>Lend agri equipment</Text>
            <Text style={styles.listingChoiceCaption}>Share tractors and farm tools with nearby farmers.</Text>
          </View>
          <View style={styles.openChoice}><Text style={styles.openChoiceText}>Open</Text><ArrowRight size={17} color="#FFFFFF" /></View>
        </Pressable>
        <Pressable style={styles.listingChoiceCard} onPress={onBrowseEquipment} accessibilityRole="button" accessibilityLabel="Browse agri equipment">
          <View style={styles.listingChoiceIcon}><Search size={27} color={palette.primary} /></View>
          <View style={styles.listingChoiceCopy}>
            <Text style={styles.listingChoiceTitle}>Find agri equipment</Text>
            <Text style={styles.listingChoiceCaption}>Browse active equipment offered by other farmers.</Text>
          </View>
          <View style={styles.openChoice}><Text style={styles.openChoiceText}>Browse</Text><ArrowRight size={17} color="#FFFFFF" /></View>
        </Pressable>
        <Pressable style={styles.listingChoiceCard} onPress={onSellYields} accessibilityRole="button" accessibilityLabel="Sell yields">
          <View style={styles.listingChoiceIcon}><Package size={27} color={palette.primary} /></View>
          <View style={styles.listingChoiceCopy}>
            <Text style={styles.listingChoiceTitle}>Sell yields</Text>
            <Text style={styles.listingChoiceCaption}>Create and manage listings for your harvested crops.</Text>
          </View>
          <View style={styles.openChoice}><Text style={styles.openChoiceText}>Open</Text><ArrowRight size={17} color="#FFFFFF" /></View>
        </Pressable>
      </View>
    </>
  );
}

function EquipmentLending() {
  const userId = useAppStore((state) => state.auth.userId);
  const queryClient = useQueryClient();
  const toast = useToast();
  const [fields, setFields] = useState<EquipmentFields>(emptyEquipment);
  const [price, setPrice] = useState("");
  const [images, setImages] = useState<{ uri: string; base64: string }[]>([]);
  const [error, setError] = useState("");
  const dates = useMemo(() => bookingDateOptions(), []);
  const [bookingDate, setBookingDate] = useState(() => dateValue(new Date()));
  const [startTime, setStartTime] = useState("09:00");
  const [endTime, setEndTime] = useState("10:00");
  const [startDate, setStartDate] = useState(() => dateValue(new Date()));
  const [endDate, setEndDate] = useState(() => dateValue(new Date(Date.now() + 24 * 60 * 60 * 1000)));
  const [equipmentFilter, setEquipmentFilter] = useState<EquipmentFilter>("all");
  const equipment = useQuery({ queryKey: [...supplyQuery(userId), "equipment"], queryFn: getEquipmentListings, refetchInterval: 30_000 });
  const lend = useMutation({
    mutationFn: () => {
      const start = fields.rental_unit === "hour" ? new Date(`${bookingDate}T${startTime}:00`) : new Date(`${startDate}T00:00:00`);
      const end = fields.rental_unit === "hour" ? new Date(`${bookingDate}T${endTime}:00`) : new Date(`${endDate}T23:59:59`);
      return createEquipmentListing({ ...fields, price: parseAmount(price, 2), start_at: start.toISOString(), end_at: end.toISOString(), images: images.map((image) => image.base64) });
    },
    onSuccess: () => {
      setFields(emptyEquipment);
      setPrice("");
      setImages([]);
      setError("");
      toast.show("Equipment is available for lending.", "success");
    },
    onError: (failure) => setError(failure.message),
    onSettled: () => queryClient.invalidateQueries({ queryKey: [...supplyQuery(userId), "equipment"] }),
  });
  const revoke = useMutation({
    mutationFn: revokeEquipmentListing,
    onSuccess: () => toast.show("Equipment lending revoked.", "success"),
    onError: (failure) => toast.show(failure.message, "error"),
    onSettled: () => queryClient.invalidateQueries({ queryKey: [...supplyQuery(userId), "equipment"] }),
  });
  const removeAll = useMutation({
    mutationFn: removeAllEquipmentListings,
    onSuccess: (result) => toast.show(`${result.deleted} equipment listing${result.deleted === 1 ? "" : "s"} deleted.`, "success"),
    onError: (failure) => toast.show(failure.message, "error"),
    onSettled: () => queryClient.invalidateQueries({ queryKey: [...supplyQuery(userId), "equipment"] }),
  });

  const ownedEquipment = equipment.data?.items ?? [];
  const filteredEquipment = ownedEquipment.filter((item) => {
    if (equipmentFilter === "revoked") return item.status === "revoked";
    if (equipmentFilter === "completed") return isCompletedEquipment(item);
    return true;
  });
  const pickEquipmentImages = async () => {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], allowsMultipleSelection: true, selectionLimit: 5 - images.length, base64: true, quality: 0.75 });
      if (result.canceled) return;
      const selected = result.assets.map((asset) => ({ uri: asset.uri, base64: asset.base64 || "", width: asset.width, height: asset.height }));
      if (selected.some((asset) => !asset.base64 || asset.base64.length > 4 * Math.ceil((2 * 1024 * 1024) / 3) || asset.width * asset.height > 12_000_000)) {
        setError("Each photo must be a JPEG, PNG, or WebP image up to 2 MB and 12 megapixels.");
        return;
      }
      setImages((current) => [...current, ...selected.map(({ uri, base64 }) => ({ uri, base64 }))].slice(0, 5));
      setError("");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Unable to select equipment photos.");
    }
  };

  const submit = () => {
    const amount = parseAmount(price, 2);
    if (!fields.equipment_type.trim() || !fields.location.trim()) return setError("Equipment type and location are required.");
    if (!Number.isFinite(amount) || amount <= 0) return setError("Enter a positive rental price with up to 2 decimal places.");
    if (!images.length) return setError("Add at least one equipment photo.");
    const start = fields.rental_unit === "hour" ? new Date(`${bookingDate}T${startTime}:00`) : new Date(`${startDate}T00:00:00`);
    const end = fields.rental_unit === "hour" ? new Date(`${bookingDate}T${endTime}:00`) : new Date(`${endDate}T23:59:59`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) return setError("Choose an end time that is after the start time.");
    setError("");
    lend.mutate();
  };

  return (
    <>
      <Card style={supplyStyles.card}>
        <SectionHeader title="Lend agri equipment" caption="Add equipment that nearby farmers can rent." />
        <FieldInput label="Equipment type" accessibilityLabel="Equipment type" value={fields.equipment_type} maxLength={120}
          onChangeText={(equipment_type) => setFields({ ...fields, equipment_type })} />
        <FieldInput label="Rental price (INR)" accessibilityLabel="Rental price" value={price} keyboardType="decimal-pad" onChangeText={setPrice} />
        <DropdownField label="Rental period" value={fields.rental_unit} placeholder="Choose rental period" options={rentalUnitOptions}
          onChange={(rental_unit) => setFields({ ...fields, rental_unit: rental_unit as EquipmentFields["rental_unit"] })} />
        {fields.rental_unit === "hour" ? <>
          <DropdownField label="Rental date" icon={<CalendarDays size={17} color={palette.primary} />} value={bookingDate} placeholder="Choose booking date" options={dates} onChange={setBookingDate} />
          <DropdownField label="Start time" icon={<Clock3 size={17} color={palette.primary} />} value={startTime} placeholder="Choose start time" options={bookingTimeOptions} onChange={setStartTime} />
          <DropdownField label="End time" icon={<Clock3 size={17} color={palette.primary} />} value={endTime} placeholder="Choose end time" options={bookingTimeOptions} onChange={setEndTime} />
        </> : <>
          <DropdownField label="Start date" icon={<CalendarDays size={17} color={palette.primary} />} value={startDate} placeholder="Choose start date" options={dates} onChange={setStartDate} />
          <DropdownField label="End date" icon={<CalendarDays size={17} color={palette.primary} />} value={endDate} placeholder="Choose end date" options={dates} onChange={setEndDate} />
        </>}
        <FieldInput label="Location" accessibilityLabel="Equipment location" value={fields.location} multiline numberOfLines={4} maxLength={120}
          style={styles.locationTextArea} onChangeText={(location) => setFields({ ...fields, location })} />
        {!!images.length && <View style={styles.equipmentImages}>
          {images.map((image, index) => <Pressable key={image.uri} onPress={() => setImages((current) => current.filter((_, imageIndex) => imageIndex !== index))} accessibilityLabel={`Remove equipment photo ${index + 1}`}>
            <Image source={{ uri: image.uri }} style={styles.equipmentImage} />
          </Pressable>)}
        </View>}
        <AppButton title={images.length ? `Add more photos (${images.length}/5)` : "Add equipment photos"} variant="secondary" onPress={pickEquipmentImages} />
        {!!error && <Text accessibilityRole="alert" style={supplyStyles.error}>{error}</Text>}
        <AppButton title="Lend equipment" loading={lend.isPending} onPress={submit} />
      </Card>
      <SectionHeader title="Your equipment" caption="Manage active, revoked, and completed equipment lending." />
      <LoadState loading={equipment.isPending} error={equipment.error} retry={() => equipment.refetch()}>
        {!!ownedEquipment.length && <>
          <ChoiceRow value={equipmentFilter} options={equipmentFilterOptions} onChange={setEquipmentFilter} />
          <AppButton title="Delete all lends" variant="ghost" loading={removeAll.isPending} onPress={() => removeAll.mutate()} />
        </>}
        {ownedEquipment.length === 0 && <Text style={supplyStyles.info}>You have not added any equipment yet.</Text>}
        {!!ownedEquipment.length && filteredEquipment.length === 0 && <Text style={supplyStyles.info}>No equipment listings match this filter.</Text>}
        {filteredEquipment.map((item) => (
          <Card key={item.id} style={[supplyStyles.card, styles.equipmentCard, item.status === "lent" && styles.lentEquipmentCard, item.status === "available" && styles.availableEquipmentCard]}>
            <SectionHeader title={item.equipment_type} caption={item.location} />
            <View style={styles.equipmentImages}>
              {item.images.map((image, index) => <Image key={`${item.id}-${index}`} source={{ uri: image }} style={styles.equipmentImage} accessibilityLabel={`${item.equipment_type} photo ${index + 1}`} />)}
            </View>
            <Text style={supplyStyles.strong}>{formatPrice(item.price)} per {item.rental_unit}</Text>
            <Text style={supplyStyles.info}>{formatEquipmentWindow(item)}</Text>
            <Text style={[supplyStyles.info, item.status === "lent" && styles.lentEquipmentText, item.status === "available" && styles.availableEquipmentText]}>{item.status === "lent" ? "Lent until the booking end time" : isCompletedEquipment(item) ? "Completed — available for lending" : item.active ? "Available for lending" : "Lending revoked"}</Text>
            {item.active && <AppButton title="Revoke" variant="ghost" loading={revoke.isPending} onPress={() => revoke.mutate(item.id)} />}
          </Card>
        ))}
      </LoadState>
    </>
  );
}

function EquipmentBrowse() {
  const userId = useAppStore((state) => state.auth.userId);
  const queryClient = useQueryClient();
  const toast = useToast();
  const [draft, setDraft] = useState({ equipment_type: "", location: "" });
  const [filters, setFilters] = useState(draft);
  const [selected, setSelected] = useState<EquipmentListing>();
  const [showLentToMe, setShowLentToMe] = useState(false);
  const equipment = useQuery({
    queryKey: [...supplyQuery(userId), "equipment-available", filters],
    queryFn: () => browseEquipmentListings(filters),
  });
  const borrowedEquipment = useQuery({
    queryKey: [...supplyQuery(userId), "equipment-lent-to-me"],
    queryFn: getEquipmentLentToMe,
    enabled: showLentToMe,
  });
  const lend = useMutation({
    mutationFn: lendEquipmentListing,
    onSuccess: () => {
      setSelected(undefined);
      toast.show("Equipment marked as lent.", "success");
    },
    onError: (failure) => toast.show(failure.message, "error"),
    onSettled: () => queryClient.invalidateQueries({ queryKey: [...supplyQuery(userId), "equipment-available"] }),
  });

  if (selected) {
    return (
      <Card style={supplyStyles.card}>
        <SectionHeader title={selected.equipment_type} caption={`${selected.location} · Offered by ${selected.farmer_name || "Farmer"}`} />
        <View style={styles.equipmentDetailImages}>
          {selected.images.map((image, index) => <Image key={`${selected.id}-${index}`} source={{ uri: image }} style={styles.equipmentDetailImage} accessibilityLabel={`${selected.equipment_type} photo ${index + 1}`} />)}
        </View>
        <Text style={supplyStyles.strong}>{formatPrice(selected.price)} per {selected.rental_unit}</Text>
        <Text style={supplyStyles.info}>{formatEquipmentWindow(selected)}</Text>
        <AppButton title="Open lender location in Google Maps" variant="secondary" icon={<MapPin size={18} color={palette.primary} />} onPress={() => openEquipmentLocation(selected.location, toast)} />
        <AppButton title="Lend equipment" loading={lend.isPending} onPress={() => lend.mutate(selected.id)} />
        <AppButton title="Back to equipment" variant="ghost" onPress={() => setSelected(undefined)} />
      </Card>
    );
  }

  return (
    <>
      <SectionHeader title="Find agri equipment" caption="Browse active equipment offered by other farmers." />
      <AppButton title={showLentToMe ? "Hide equipment lent to me" : "Lent to me"} variant="secondary" onPress={() => setShowLentToMe((current) => !current)} />
      {showLentToMe && <>
        <SectionHeader title="Equipment lent to me" caption="Equipment you borrowed from other farmers." />
        <LoadState loading={borrowedEquipment.isPending} error={borrowedEquipment.error} retry={() => borrowedEquipment.refetch()}>
          {borrowedEquipment.data?.items.length === 0 && <Text style={supplyStyles.info}>No equipment is currently lent to you.</Text>}
          {borrowedEquipment.data?.items.map((item) => (
            <Card key={item.id} style={[supplyStyles.card, styles.equipmentCard, item.status === "lent" && styles.lentEquipmentCard, item.status === "available" && styles.availableEquipmentCard]}>
              <SectionHeader title={item.equipment_type} caption={`${item.location} · Lent by ${item.farmer_name || "Farmer"}`} />
              <View style={styles.equipmentImages}>
                {item.images.map((image, index) => <Image key={`${item.id}-${index}`} source={{ uri: image }} style={styles.equipmentImage} accessibilityLabel={`${item.equipment_type} photo ${index + 1}`} />)}
              </View>
              <Text style={supplyStyles.strong}>{formatPrice(item.price)} per {item.rental_unit}</Text>
              <Text style={supplyStyles.info}>{formatEquipmentWindow(item)}</Text>
              <Text style={[supplyStyles.info, item.status === "lent" && styles.lentEquipmentText, item.status === "available" && styles.availableEquipmentText]}>{item.status === "lent" ? "Borrowed until the booking end time" : isCompletedEquipment(item) ? "Completed" : item.active ? "Available" : "Lending revoked"}</Text>
            </Card>
          ))}
        </LoadState>
      </>}
      <Card style={supplyStyles.card}>
        <FieldInput label="Equipment type" accessibilityLabel="Filter by equipment type" value={draft.equipment_type} maxLength={120}
          onChangeText={(equipment_type) => setDraft({ ...draft, equipment_type })} />
        <FieldInput label="Location" accessibilityLabel="Filter by location" value={draft.location} maxLength={120}
          onChangeText={(location) => setDraft({ ...draft, location })} />
        <View style={supplyStyles.row}>
          <AppButton title="Apply filters" variant="secondary" onPress={() => setFilters({ equipment_type: draft.equipment_type.trim(), location: draft.location.trim() })} />
          <AppButton title="Clear" variant="ghost" onPress={() => { const empty = { equipment_type: "", location: "" }; setDraft(empty); setFilters(empty); }} />
        </View>
      </Card>
      <LoadState loading={equipment.isPending} error={equipment.error} retry={() => equipment.refetch()}>
        {equipment.data?.items.length === 0 && <Text style={supplyStyles.info}>No equipment is available for these filters.</Text>}
        {equipment.data?.items.map((item) => (
          <Pressable key={item.id} style={({ pressed }) => [styles.browseEquipmentCard, pressed && styles.browseEquipmentPressed]} onPress={() => setSelected(item)} accessibilityRole="button" accessibilityLabel={`View ${item.equipment_type}, ${formatPrice(item.price)} per ${item.rental_unit}`}>
            <View style={styles.browseEquipmentHeader}>
              <View style={styles.browseEquipmentIcon}><Tractor size={20} color={palette.primary} /></View>
              <View style={styles.browseEquipmentHeading}>
                <Text style={styles.browseEquipmentTitle}>{item.equipment_type}</Text>
                <View style={styles.browseEquipmentLocation}><MapPin size={14} color={palette.muted} /><Text style={styles.browseEquipmentMeta}>{item.location}</Text></View>
              </View>
            </View>
            <Text style={styles.browseEquipmentOwner}>Offered by <Text style={styles.browseEquipmentOwnerName}>{item.farmer_name || "Farmer"}</Text></Text>
            {item.images.length > 0 ? <View style={styles.browseGallery}>
              {item.images.slice(0, 3).map((image, index) => <View key={`${item.id}-${index}`} style={styles.browseGalleryItem}>
                <Image source={{ uri: image }} style={styles.browseGalleryImage} resizeMode="cover" accessibilityLabel={`${item.equipment_type} photo ${index + 1}`} />
                {index === 2 && item.images.length > 3 ? <View style={styles.browseGalleryOverlay}><Text style={styles.browseGalleryCount}>+{item.images.length - 3}</Text></View> : null}
              </View>)}
            </View> : <View style={styles.browseGalleryEmpty}><Tractor size={24} color={palette.primary} /><Text style={styles.browseGalleryEmptyText}>No photos available</Text></View>}
            <View style={styles.browseEquipmentFooter}>
              <View><Text style={styles.browsePriceLabel}>RENTAL PRICE</Text><View style={styles.browsePriceRow}><Text style={styles.browsePrice}>{formatPrice(item.price)}</Text><Text style={styles.browsePriceUnit}> / {item.rental_unit}</Text></View></View>
              <View style={styles.browseEquipmentAction}><Text style={styles.browseEquipmentActionText}>View equipment</Text><ArrowRight size={16} color={palette.primary} /></View>
            </View>
          </Pressable>
        ))}
      </LoadState>
    </>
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
              Total stock · {listing.quantity} {listing.unit} · {listing.available ? (listing.quantity > 0 ? "Listed" : "Out of stock") : "Hidden"}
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
  const [fields, setFields] = useState<ListingFields>(listing ? { ...listing, unit: normalizeSellingUnit(listing.unit) } : emptyListing);
  const [selectedFarmId, setSelectedFarmId] = useState("");
  const [quantity, setQuantity] = useState(listing ? String(listing.quantity) : "");
  const [price, setPrice] = useState(listing ? String(listing.price) : "");
  const [suggestion, setSuggestion] = useState<PriceSuggestion>();
  const [image, setImage] = useState<{ base64: string; uri: string }>();
  const [error, setError] = useState("");
  const userId = useAppStore((state) => state.auth.userId);
  const queryClient = useQueryClient();
  const toast = useToast();
  const farms = useFarmerFarms();
  const yieldOptions = useMemo(() => {
    const options = (farms.data ?? [])
      .filter((farm) => Boolean(farm.crop_name?.trim()))
      .map((farm) => ({ value: farm.id || farm._id || "", crop: farm.crop_name.trim(), label: `${farm.crop_name.trim()} · ${farm.farm_name || "Farm yield"}` }))
      .filter((option) => Boolean(option.value));
    return options;
  }, [farms.data]);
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
  const priceSuggestion = useMutation({
    mutationFn: () => {
      const stock = parseAmount(quantity, 3);
      if (!selectedFarmId) throw new Error("Choose the farm yield before requesting a price suggestion.");
      if (!fields.crop_name.trim() || !fields.unit.trim() || !fields.quality.trim() || !fields.location.trim() || !Number.isFinite(stock) || stock <= 0) {
        throw new Error("Choose a farm yield and enter quality, district, unit, and total stock before requesting a price suggestion.");
      }
      return suggestListingPrice({
        farm_id: selectedFarmId,
        crop_name: fields.crop_name.trim(),
        variety: fields.variety.trim(),
        quality: fields.quality.trim(),
        quantity: stock,
        unit: fields.unit.trim(),
        location: fields.location.trim(),
      });
    },
    onSuccess: (result) => {
      setSuggestion(result);
      setError("");
    },
    onError: (failure) => setError(failure.message),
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
    if (!Number.isFinite(values.quantity)) return setError("Enter total stock from 0 to 1,000,000 with up to 3 decimal places.");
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
        value={selectedFarmId}
        placeholder={farms.isPending ? "Loading your farms…" : "Choose a crop from your farms"}
        options={yieldOptions}
        disabled={farms.isPending || yieldOptions.length === 0}
        onChange={(farmId) => {
          const farm = yieldOptions.find((option) => option.value === farmId);
          if (!farm) return;
          setSelectedFarmId(farmId);
          setFields({ ...fields, crop_name: farm.crop });
          setSuggestion(undefined);
        }}
      />
      {!farms.isPending && yieldOptions.length === 0 && !listing && <Text style={styles.helperText}>Add a farm with a crop first, then return here to list its yield.</Text>}
      <DropdownField label="Quality" value={fields.quality} placeholder="Choose quality" options={qualityOptions}
        onChange={(quality) => { setFields({ ...fields, quality }); setSuggestion(undefined); }} />
      {listingFields.map(([field, label]) => (
        <FieldInput key={field} label={label} accessibilityLabel={label} value={fields[field]} multiline={field === "description"}
          maxLength={field === "description" ? 2000 : 120} onChangeText={(value) => { setFields({ ...fields, [field]: value }); setSuggestion(undefined); }} />
      ))}
      <DropdownField label="Unit" value={fields.unit} placeholder="Choose selling unit" options={sellingUnitOptions}
        onChange={(unit) => { setFields({ ...fields, unit }); setSuggestion(undefined); }} />
      <FieldInput label="District" accessibilityLabel="District" value={fields.location} maxLength={120}
        onChangeText={(location) => setFields({ ...fields, location })} />
      <FieldInput label="Total stock" accessibilityLabel="Total stock" value={quantity} onChangeText={(value) => { setQuantity(value); setSuggestion(undefined); }} keyboardType="decimal-pad" />
      <View style={styles.priceRow}>
        <View style={styles.priceField}>
          <FieldInput label="Price per unit (INR)" accessibilityLabel="Price per unit (INR)" value={price} onChangeText={setPrice} keyboardType="decimal-pad" />
        </View>
        <AppButton title="Suggest Price" variant="secondary" loading={priceSuggestion.isPending} onPress={() => priceSuggestion.mutate()} style={styles.suggestButton} />
      </View>
      {suggestion && (
        <View style={styles.suggestionRow}>
          <Text style={styles.suggestionText}>Recommended price: ₹{suggestion.price.toFixed(2)} per {fields.unit}</Text>
          <AppButton title="Use Suggested Price" variant="secondary" onPress={() => setPrice(suggestion.price.toFixed(2))} style={styles.useSuggestionButton} />
        </View>
      )}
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

function DropdownField({ label, value, placeholder, options, onChange, disabled = false, icon }: {
  label: string; value: string; placeholder: string; options: readonly { value: string; label: string }[];
  onChange: (value: string) => void; disabled?: boolean; icon?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const selected = options.find((option) => option.value === value);
  return (
    <View style={styles.dropdownWrap}>
      <View style={styles.dropdownLabelRow}>{icon}<Text style={styles.dropdownLabel}>{label}</Text></View>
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
  topActions: { flexDirection: "row", justifyContent: "flex-end", alignItems: "center", marginTop: -62 },
  notificationButton: { width: 42, height: 42, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: palette.border },
  notificationBadge: { position: "absolute", top: -4, right: -4, minWidth: 17, height: 17, paddingHorizontal: 3, borderRadius: 9, alignItems: "center", justifyContent: "center", backgroundColor: palette.danger },
  notificationBadgeText: { color: "#FFFFFF", fontSize: 9, fontWeight: "900" },
  listingChoiceGrid: { gap: 14 },
  listingChoiceCard: { gap: 13, padding: 18, borderWidth: 1, borderColor: "#DDEEDD", borderRadius: 24, backgroundColor: "#FFFFFF" },
  listingChoiceIcon: { width: 54, height: 54, borderRadius: 19, alignItems: "center", justifyContent: "center", backgroundColor: palette.lightGreen },
  listingChoiceCopy: { gap: 5 },
  listingChoiceTitle: { color: palette.text, fontSize: 19, fontWeight: "900" },
  listingChoiceCaption: { color: palette.muted, fontSize: 13, lineHeight: 19, fontWeight: "600" },
  comingSoon: { alignSelf: "flex-start", color: palette.primaryDark, backgroundColor: palette.lightGreen, borderRadius: 999, paddingHorizontal: 11, paddingVertical: 6, fontSize: 12, fontWeight: "800" },
  openChoice: { alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: palette.primary, borderRadius: 999, paddingHorizontal: 13, paddingVertical: 8 },
  openChoiceText: { color: "#FFFFFF", fontSize: 12, fontWeight: "900" },
  helperText: { color: palette.muted, fontSize: 12, lineHeight: 18, marginTop: -4 },
  priceRow: { flexDirection: "row", alignItems: "flex-end", gap: 10 },
  priceField: { flex: 1 },
  suggestButton: { minHeight: 52, paddingHorizontal: 14, marginBottom: 0 },
  suggestionRow: { gap: 9, padding: 12, borderRadius: 16, backgroundColor: palette.lightGreen },
  suggestionText: { color: palette.primaryDark, fontWeight: "800", fontSize: 14 },
  useSuggestionButton: { alignSelf: "flex-start", minHeight: 42, paddingHorizontal: 14 },
  equipmentImages: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  equipmentImage: { width: 82, height: 82, borderRadius: 14, backgroundColor: palette.lightGreen },
  equipmentDetailImages: { gap: 12 },
  equipmentDetailImage: { width: "100%", height: 220, borderRadius: 18, backgroundColor: palette.lightGreen },
  lentEquipmentCard: { borderColor: palette.danger, borderWidth: 2 },
  lentEquipmentText: { color: palette.danger, fontWeight: "900" },
  equipmentCard: { borderWidth: 2, borderColor: "#C9DEC5" },
  browseEquipmentCard: { backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: "#DFEBDD", borderRadius: 22, padding: 16, gap: 14, shadowColor: "#173F23", shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.06, shadowRadius: 12, elevation: 2 },
  browseEquipmentPressed: { opacity: 0.8 },
  browseEquipmentHeader: { flexDirection: "row", alignItems: "center", gap: 11 },
  browseEquipmentIcon: { width: 43, height: 43, borderRadius: 15, backgroundColor: palette.lightGreen, alignItems: "center", justifyContent: "center" },
  browseEquipmentHeading: { flex: 1, gap: 4 },
  browseEquipmentTitle: { color: palette.text, fontSize: 18, fontWeight: "900" },
  browseEquipmentLocation: { flexDirection: "row", alignItems: "center", gap: 4 },
  browseEquipmentMeta: { color: palette.muted, fontSize: 12, lineHeight: 18, flex: 1 },
  browseEquipmentOwner: { color: palette.muted, fontSize: 13 },
  browseEquipmentOwnerName: { color: palette.text, fontWeight: "700" },
  browseGallery: { flexDirection: "row", gap: 8 },
  browseGalleryItem: { flex: 1, height: 110, borderRadius: 14, overflow: "hidden", backgroundColor: palette.lightGreen },
  browseGalleryImage: { width: "100%", height: "100%" },
  browseGalleryOverlay: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: "rgba(0,0,0,0.48)", alignItems: "center", justifyContent: "center" },
  browseGalleryCount: { color: "#FFFFFF", fontWeight: "900", fontSize: 18 },
  browseGalleryEmpty: { minHeight: 80, borderRadius: 14, backgroundColor: palette.mint, alignItems: "center", justifyContent: "center", gap: 6 },
  browseGalleryEmptyText: { color: palette.muted, fontSize: 12, fontWeight: "600" },
  browseEquipmentFooter: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10, borderTopWidth: 1, borderTopColor: "#EEF3EC", paddingTop: 13 },
  browsePriceLabel: { color: palette.caption, fontSize: 10, fontWeight: "800", letterSpacing: 0.6 },
  browsePriceRow: { flexDirection: "row", alignItems: "baseline", marginTop: 3 },
  browsePrice: { color: palette.text, fontSize: 20, fontWeight: "900" },
  browsePriceUnit: { color: palette.muted, fontSize: 12, fontWeight: "600" },
  browseEquipmentAction: { flexDirection: "row", alignItems: "center", gap: 6, borderRadius: 12, paddingHorizontal: 11, paddingVertical: 10, backgroundColor: palette.lightGreen },
  browseEquipmentActionText: { color: palette.primary, fontSize: 12, fontWeight: "800" },
  availableEquipmentCard: { borderColor: palette.primary, borderWidth: 2 },
  availableEquipmentText: { color: palette.primary, fontWeight: "900" },
  locationTextArea: { minHeight: 92, textAlignVertical: "top" },
  dropdownWrap: { gap: 7 },
  dropdownLabelRow: { flexDirection: "row", alignItems: "center", gap: 6 },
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
