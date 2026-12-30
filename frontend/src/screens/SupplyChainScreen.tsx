import { type ReactNode, useMemo, useRef, useState } from "react";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { Image } from "expo-image";
import { router, useIsFocused } from "expo-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Bell, CalendarDays, Check, ChevronDown, Clock3, MapPin, Package, Search, Tractor } from "@/components/icons";

import { AppScreen } from "@/components/screen";
import { AppButton, Card, FieldInput, RefreshNote, SectionHeader } from "@/components/ui";
import { useToast } from "@/components/toast";
import {
  ChoiceRow, LoadState, OrderList, PageControls, notificationsKey, supplyQuery, supplyStyles,
} from "@/components/supply-chain/shared";
import {
  equipmentActions,
  formatPrice, formatQuantity, isListingVersionConflict, listingUnitOptions, parseAmount, priceSuggestionKey, validateEquipmentWindow,
} from "@/components/supply-chain/logic";
import {
  browseEquipmentListings, changeEquipmentStatus, createEquipmentListing, createListing, getEquipmentLentToMe, getEquipmentListings,
  getListings, getOrderNotifications, removeAllEquipmentListings, removeListing, suggestListingPrice, updateListing,
  type EquipmentAction, type EquipmentFields, type EquipmentListing, type EquipmentStatus, type FarmerListing, type ListingFields,
  type PriceSuggestionRequest,
} from "@/services/api/supplyChain";
import { ApiError, backendImageUrl } from "@/services/api/client";
import { confirmAction } from "@/utils/confirm";
import { pickPhotos, type PreparedPhoto } from "@/utils/photo";
import { useAppStore } from "@/store/appStore";
import { useFarmerFarms } from "@/hooks/use-farmer-data";
import { palette } from "@/theme/agriculture";
import { equipmentDateTime, formatEquipmentDate, formatEquipmentTime, formatEquipmentWindow, indiaDateString } from "@/utils/farmDates";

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
const emptyListing = {
  crop_name: "", variety: "", description: "", quality: "", unit: "", location: "", quantity: 0, price: 0, available: true,
};
const emptyEquipment: EquipmentFields = { equipment_type: "", price: 0, rental_unit: "day", location: "", start_at: "", end_at: "" };
const rentalUnitOptions = [{ value: "hour", label: "Per hour" }, { value: "day", label: "Per day" }] as const;
const equipmentStatusLabels: Record<EquipmentStatus, string> = {
  available: "Available for lending",
  requested: "Request pending",
  lent: "Lent out",
  revoked: "Lending revoked",
  expired: "Rental window expired",
};
const equipmentFilterOptions = [
  { value: "all", label: "All listings" }, { value: "revoked", label: "Revoked" }, { value: "expired", label: "Expired" },
] as const;
type EquipmentFilter = typeof equipmentFilterOptions[number]["value"];

const bookingDateOptions = () => {
  const now = Date.now();
  return Array.from({ length: 31 }, (_, index) => {
    const date = new Date(now + index * 86_400_000);
    return { value: indiaDateString(date), label: formatEquipmentDate(date) };
  });
};

const bookingTimeOptions = Array.from({ length: 48 }, (_, index) => {
  const hours = Math.floor(index / 2);
  const minutes = index % 2 ? 30 : 0;
  const value = `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
  return { value, label: formatEquipmentTime(new Date(equipmentDateTime("2000-01-01", value))) };
});

const equipmentKey = (userId: string) => [...supplyQuery(userId), "equipment"];

function useEquipmentChange(userId: string, onChanged?: () => void) {
  const queryClient = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: async ({ item, action, label }: { item: EquipmentListing; action: EquipmentAction; label: string }) => {
      const borrower = action === "return" ? item.lent_to
        : action === "approve" || action === "decline" ? item.requested_by : undefined;
      if ((action === "return" || action === "approve" || action === "decline") && !borrower?.id) {
        throw new ApiError("The borrower is no longer available.", 409);
      }
      if (action === "decline" || action === "revoke" || action === "cancel" || action === "return") {
        const confirmed = await confirmAction({ title: `${label}?`, message: [item.equipment_type, borrower?.name].filter(Boolean).join(" · "), confirmLabel: label });
        if (!confirmed) return;
      }
      return changeEquipmentStatus(item.id, action, borrower?.id);
    },
    onSuccess: async (result, { action }) => {
      if (!result) return;
      toast.show(action === "request" ? "Equipment request sent." : "Equipment status updated.", "success");
      onChanged?.();
      await queryClient.invalidateQueries({ queryKey: equipmentKey(userId) });
    },
    onError: async (failure, { action }) => {
      const status = failure instanceof ApiError ? failure.status : undefined;
      if (status === 409 || status === 404) {
        const borrowerAction = action === "return" || action === "approve" || action === "decline";
        toast.show(status === 409 && borrowerAction ? "The request or loan changed. Refreshing the list." : "This equipment listing has changed. Refreshing the list.", "error");
        onChanged?.();
        await queryClient.invalidateQueries({ queryKey: equipmentKey(userId) });
      } else {
        toast.show(failure.message, "error");
      }
    },
  });
}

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
  const focused = useIsFocused();
  const notifications = useQuery({
    queryKey: notificationsKey(userId), queryFn: () => getOrderNotifications(), refetchInterval: focused ? 20_000 : false,
  });
  const unread = notifications.data?.unread_count ?? 0;
  return (
    <AppScreen withNav avoidKeyboard>
      <View style={styles.topActions}>
        <Pressable style={styles.notificationButton} onPress={() => router.push("/notifications" as never)} accessibilityRole="button" accessibilityLabel="Open notifications">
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
  const focused = useIsFocused();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [fields, setFields] = useState<EquipmentFields>(emptyEquipment);
  const [price, setPrice] = useState("");
  const [images, setImages] = useState<PreparedPhoto[]>([]);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState("");
  const submitting = useRef(false);
  const dates = useMemo(() => bookingDateOptions(), []);
  const [bookingDate, setBookingDate] = useState(() => dates[0].value);
  const [startTime, setStartTime] = useState("09:00");
  const [endTime, setEndTime] = useState("10:00");
  const [startDate, setStartDate] = useState(() => dates[0].value);
  const [endDate, setEndDate] = useState(() => dates[1].value);
  const [equipmentFilter, setEquipmentFilter] = useState<EquipmentFilter>("all");
  const [page, setPage] = useState(1);
  const equipment = useQuery({
    queryKey: [...equipmentKey(userId), "owned", page], queryFn: () => getEquipmentListings(page), refetchInterval: focused ? 30_000 : false,
  });
  const lend = useMutation({
    mutationFn: createEquipmentListing,
    onSuccess: () => {
      setFields(emptyEquipment);
      setPrice("");
      setImages([]);
      setError("");
      toast.show("Equipment is available for lending.", "success");
    },
    onError: (failure) => {
      if (failure instanceof ApiError && failure.timedOut) {
        setPage(1);
        setEquipmentFilter("all");
        const message = "The upload timed out. Check the refreshed equipment list before trying again.";
        setError(message);
        toast.show(message, "error");
      } else {
        setError(failure.message);
      }
    },
    onSettled: async () => {
      try {
        await queryClient.invalidateQueries({ queryKey: equipmentKey(userId) });
      } finally {
        submitting.current = false;
      }
    },
  });
  const change = useEquipmentChange(userId);
  const removeAll = useMutation({
    mutationFn: async () => {
      const confirmed = await confirmAction({
        title: "Delete all equipment listings?",
        message: "Listings for equipment that is currently lent out will be kept.",
        confirmLabel: "Delete listings",
      });
      if (confirmed) return removeAllEquipmentListings();
    },
    onSuccess: async (result) => {
      if (!result) return;
      setPage(1);
      toast.show(`${result.deleted} deleted, ${result.skipped} kept because they are lent out`, "success");
      await queryClient.invalidateQueries({ queryKey: equipmentKey(userId) });
    },
    onError: (failure) => toast.show(failure.message, "error"),
  });

  const ownedEquipment = equipment.data?.items ?? [];
  const filteredEquipment = ownedEquipment.filter((item) => equipmentFilter === "all" || item.status === equipmentFilter);
  const pickEquipmentImages = async () => {
    setPicking(true);
    try {
      const photos = await pickPhotos(5 - images.length);
      if (!photos.length) return;
      setImages((current) => [...current, ...photos].slice(0, 5));
      setError("");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Unable to select equipment photos.");
    } finally {
      setPicking(false);
    }
  };

  const submit = () => {
    if (submitting.current) return;
    const amount = parseAmount(price, 2);
    if (!fields.equipment_type.trim() || !fields.location.trim()) return setError("Equipment type and location are required.");
    if (!Number.isFinite(amount) || amount <= 0) return setError("Enter a positive rental price with up to 2 decimal places.");
    if (!images.length) return setError("Add at least one equipment photo.");
    const hourly = fields.rental_unit === "hour";
    const start = hourly ? equipmentDateTime(bookingDate, startTime) : equipmentDateTime(startDate, "00:00");
    const end = hourly ? equipmentDateTime(bookingDate, endTime) : equipmentDateTime(endDate, "23:59", "59");
    const windowError = validateEquipmentWindow(new Date(start), new Date(end));
    if (windowError) return setError(windowError);
    submitting.current = true;
    setError("");
    lend.mutate({
      ...fields, price: amount, start_at: start, end_at: end, images: images.map((image) => image.base64),
    });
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
          <Text style={styles.helperText}>Rental dates and times are in India time.</Text>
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
          {images.map((image, index) => <Pressable key={image.uri} onPress={() => setImages((current) => current.filter((_, imageIndex) => imageIndex !== index))} accessibilityRole="button" accessibilityLabel={`Remove equipment photo ${index + 1}`}>
            <Image source={{ uri: image.uri }} style={styles.equipmentImage} />
          </Pressable>)}
        </View>}
        {images.length < 5 && <AppButton title={images.length ? `Add more photos (${images.length}/5)` : "Add equipment photos"} variant="secondary" loading={picking} disabled={lend.isPending} onPress={pickEquipmentImages} />}
        {!!error && <Text accessibilityRole="alert" style={supplyStyles.error}>{error}</Text>}
        <AppButton title="List equipment" loading={lend.isPending} disabled={picking} onPress={submit} />
      </Card>
      <SectionHeader title="Your equipment" caption="Manage equipment listings and loan requests." />
      <LoadState loading={equipment.isPending} hasData={equipment.data !== undefined} error={equipment.error} retry={() => equipment.refetch()}>
        {!!ownedEquipment.length && <>
          <ChoiceRow value={equipmentFilter} options={equipmentFilterOptions} onChange={setEquipmentFilter} />
          <AppButton title="Delete all listings" variant="ghost" loading={removeAll.isPending || change.isPending} onPress={() => removeAll.mutate()} />
        </>}
        {ownedEquipment.length === 0 && <Text style={supplyStyles.info}>{page === 1 ? "You have not added any equipment yet." : "No equipment on this page."}</Text>}
        {!!ownedEquipment.length && filteredEquipment.length === 0 && <Text style={supplyStyles.info}>No equipment on this page matches this filter.</Text>}
        {filteredEquipment.map((item) => (
          <Card key={item.id} style={[supplyStyles.card, styles.equipmentCard, item.status === "lent" && styles.lentEquipmentCard, item.status === "available" && styles.availableEquipmentCard]}>
            <SectionHeader title={item.equipment_type} caption={item.location} />
            <View style={styles.equipmentImages}>
              {item.images.map((image, index) => <Image key={`${item.id}-${index}`} source={backendImageUrl(image)} style={styles.equipmentImage} loading="lazy" cachePolicy="none" accessible accessibilityLabel={`${item.equipment_type} photo ${index + 1}`} />)}
            </View>
            <Text style={supplyStyles.strong}>{formatPrice(item.price)} per {item.rental_unit}</Text>
            <Text style={supplyStyles.info}>{formatEquipmentWindow(item)}</Text>
            <Text style={[supplyStyles.info, item.status === "lent" && styles.lentEquipmentText, item.status === "available" && styles.availableEquipmentText]}>{equipmentStatusLabels[item.status]}{item.overdue ? " · Overdue" : ""}</Text>
            {item.requested_by && <Text style={supplyStyles.info}>Requested by {item.requested_by.name || "Name unavailable"}</Text>}
            {item.lent_to && <Text style={supplyStyles.info}>Lent to {item.lent_to.name || "Name unavailable"}</Text>}
            <View style={supplyStyles.row}>
              {equipmentActions(item.status, true).map(({ action, label }) => (
                <AppButton key={action} title={label} variant="secondary" loading={change.isPending || removeAll.isPending}
                  onPress={() => change.mutate({ item, action, label })} />
              ))}
            </View>
          </Card>
        ))}
      </LoadState>
      <PageControls page={page} more={equipment.data?.has_more} setPage={setPage} />
    </>
  );
}

function EquipmentBrowse() {
  const userId = useAppStore((state) => state.auth.userId);
  const focused = useIsFocused();
  const toast = useToast();
  const [draft, setDraft] = useState({ equipment_type: "", location: "" });
  const [filters, setFilters] = useState(draft);
  const [selected, setSelected] = useState<EquipmentListing>();
  const [showLentToMe, setShowLentToMe] = useState(false);
  const [availablePage, setAvailablePage] = useState(1);
  const [borrowedPage, setBorrowedPage] = useState(1);
  const equipment = useQuery({
    queryKey: [...equipmentKey(userId), "available", filters, availablePage],
    queryFn: () => browseEquipmentListings(filters, availablePage),
    enabled: !selected,
    refetchInterval: focused ? 30_000 : false,
  });
  const borrowedEquipment = useQuery({
    queryKey: [...equipmentKey(userId), "borrowed", borrowedPage],
    queryFn: () => getEquipmentLentToMe(borrowedPage),
    enabled: !selected && showLentToMe,
    refetchInterval: focused ? 30_000 : false,
  });
  const change = useEquipmentChange(userId, () => setSelected(undefined));

  if (selected) {
    return (
      <Card style={supplyStyles.card}>
        <SectionHeader title={selected.equipment_type} caption={`${selected.location} · Offered by ${selected.farmer_name || "Name unavailable"}`} />
        <View style={styles.equipmentDetailImages}>
          {selected.images.map((image, index) => <Image key={`${selected.id}-${index}`} source={backendImageUrl(image)} style={styles.equipmentDetailImage} loading="lazy" cachePolicy="none" accessible accessibilityLabel={`${selected.equipment_type} photo ${index + 1}`} />)}
        </View>
        <Text style={supplyStyles.strong}>{formatPrice(selected.price)} per {selected.rental_unit}</Text>
        <Text style={supplyStyles.info}>{formatEquipmentWindow(selected)}</Text>
        <AppButton title="Open lender location in Google Maps" variant="secondary" icon={<MapPin size={18} color={palette.primary} />} onPress={() => openEquipmentLocation(selected.location, toast)} />
        <AppButton title="Request equipment" loading={change.isPending} onPress={() => change.mutate({ item: selected, action: "request", label: "Request equipment" })} />
        <AppButton title="Back to equipment" variant="ghost" onPress={() => setSelected(undefined)} />
      </Card>
    );
  }

  return (
    <>
      <SectionHeader title="Find agri equipment" caption="Browse active equipment offered by other farmers." />
      <AppButton title={showLentToMe ? "Hide my requests and loans" : "My requests and loans"} variant="secondary" onPress={() => setShowLentToMe((current) => !current)} />
      {showLentToMe && <>
        <SectionHeader title="My requests and loans" />
        <LoadState loading={borrowedEquipment.isPending} hasData={borrowedEquipment.data !== undefined} error={borrowedEquipment.error} retry={() => borrowedEquipment.refetch()}>
          {borrowedEquipment.data?.items.length === 0 && <Text style={supplyStyles.info}>{borrowedPage === 1 ? "You have no pending requests or active loans." : "No requests or loans on this page."}</Text>}
          {borrowedEquipment.data?.items.map((item) => (
            <Card key={item.id} style={[supplyStyles.card, styles.equipmentCard, item.status === "lent" && styles.lentEquipmentCard, item.status === "available" && styles.availableEquipmentCard]}>
              <SectionHeader title={item.equipment_type} caption={`${item.location} · Offered by ${item.farmer_name || "Name unavailable"}`} />
              <View style={styles.equipmentImages}>
                {item.images.map((image, index) => <Image key={`${item.id}-${index}`} source={backendImageUrl(image)} style={styles.equipmentImage} loading="lazy" cachePolicy="none" accessible accessibilityLabel={`${item.equipment_type} photo ${index + 1}`} />)}
              </View>
              <Text style={supplyStyles.strong}>{formatPrice(item.price)} per {item.rental_unit}</Text>
              <Text style={supplyStyles.info}>{formatEquipmentWindow(item)}</Text>
              <Text style={[supplyStyles.info, item.status === "lent" && styles.lentEquipmentText]}>
                {item.status === "lent" ? "Borrowed · The owner marks it returned" : equipmentStatusLabels[item.status]}{item.overdue ? " · Overdue" : ""}
              </Text>
              {equipmentActions(item.status, false).map(({ action, label }) => (
                <AppButton key={action} title={label} variant="secondary" loading={change.isPending}
                  onPress={() => change.mutate({ item, action, label })} />
              ))}
            </Card>
          ))}
        </LoadState>
        <PageControls page={borrowedPage} more={borrowedEquipment.data?.has_more} setPage={setBorrowedPage} />
      </>}
      <Card style={supplyStyles.card}>
        <FieldInput label="Equipment type" accessibilityLabel="Filter by equipment type" value={draft.equipment_type} maxLength={120}
          onChangeText={(equipment_type) => setDraft({ ...draft, equipment_type })} />
        <FieldInput label="Location" accessibilityLabel="Filter by location" value={draft.location} maxLength={120}
          onChangeText={(location) => setDraft({ ...draft, location })} />
        <View style={supplyStyles.row}>
          <AppButton title="Apply filters" variant="secondary" onPress={() => { setAvailablePage(1); setFilters({ equipment_type: draft.equipment_type.trim(), location: draft.location.trim() }); }} />
          <AppButton title="Clear" variant="ghost" onPress={() => { const empty = { equipment_type: "", location: "" }; setDraft(empty); setFilters(empty); setAvailablePage(1); }} />
        </View>
      </Card>
      <LoadState loading={equipment.isPending} hasData={equipment.data !== undefined} error={equipment.error} retry={() => equipment.refetch()}>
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
            <Text style={styles.browseEquipmentOwner}>Offered by <Text style={styles.browseEquipmentOwnerName}>{item.farmer_name || "Name unavailable"}</Text></Text>
            {item.images.length > 0 ? <View style={styles.browseGallery}>
              {item.images.slice(0, 3).map((image, index) => <View key={`${item.id}-${index}`} style={styles.browseGalleryItem}>
                <Image source={backendImageUrl(image)} style={styles.browseGalleryImage} contentFit="cover" loading="lazy" cachePolicy="none" accessible accessibilityLabel={`${item.equipment_type} photo ${index + 1}`} />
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
      <PageControls page={availablePage} more={equipment.data?.has_more} setPage={setAvailablePage} />
    </>
  );
}

function FarmerListings() {
  const userId = useAppStore((state) => state.auth.userId);
  const queryClient = useQueryClient();
  const toast = useToast();
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<FarmerListing | "new" | null>(null);
  const queryKey = [...supplyQuery(userId), "listings"];
  const listings = useQuery({ queryKey: [...queryKey, page], queryFn: () => getListings(page) });
  const remove = useMutation({
    mutationFn: async (listing: FarmerListing) => {
      const confirmed = await confirmAction({
        title: "Remove listing?",
        message: `Remove the ${listing.crop_name} · ${listing.variety} listing from the marketplace?`,
        confirmLabel: "Remove listing",
      });
      if (confirmed) await removeListing(listing.id);
      return confirmed;
    },
    onSuccess: (removed) => {
      if (removed) toast.show("Listing removed.", "success");
    },
    onError: (error) => toast.show(error.message, "error"),
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  });
  if (editing) {
    return (
      <ListingEditor listing={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} onReturnToList={() => {
        setEditing(null);
        if (editing === "new") setPage(1);
      }} />
    );
  }
  return (
    <>
      <AppButton title="Create listing" onPress={() => setEditing("new")} />
      <LoadState loading={listings.isPending} hasData={listings.data !== undefined} error={listings.error} retry={() => listings.refetch()}>
        <AppButton title="Refresh listings" variant="secondary" loading={listings.isFetching} onPress={() => listings.refetch()} />
        {listings.data?.items.length === 0 && <Text style={supplyStyles.info}>No listings on this page.</Text>}
        {listings.data?.items.map((listing) => (
          <Card key={listing.id} style={supplyStyles.card}>
            <SectionHeader title={`${listing.crop_name} · ${listing.variety}`} caption={`${listing.quality} · ${listing.location}`} />
            <Text style={supplyStyles.strong}>{formatPrice(listing.price)} per {listing.unit}</Text>
            <Text style={supplyStyles.info}>
              Available to sell · {formatQuantity(listing.quantity)} {listing.unit} · {listing.available ? (listing.quantity > 0 ? "Listed" : "Out of stock") : "Hidden"}
            </Text>
            {!!listing.reserved && <Text style={supplyStyles.info}>{formatQuantity(listing.reserved)} {listing.unit} reserved in open orders</Text>}
            <Text style={supplyStyles.info}>{listing.description}</Text>
            <View style={supplyStyles.row}>
              <AppButton title="Edit listing" variant="secondary" onPress={() => setEditing(listing)} />
              <AppButton title="Remove" variant="ghost" loading={remove.isPending} onPress={() => remove.mutate(listing)} />
            </View>
          </Card>
        ))}
        <PageControls page={page} more={listings.data?.has_more} setPage={setPage} />
      </LoadState>
    </>
  );
}

function ListingEditor({ listing, onClose, onReturnToList }: { listing?: FarmerListing; onClose: () => void; onReturnToList: () => void }) {
  const [fields, setFields] = useState<ListingFields>(listing ?? emptyListing);
  const [selectedFarmId, setSelectedFarmId] = useState("");
  const [quantity, setQuantity] = useState(listing ? String(listing.quantity) : "");
  const [price, setPrice] = useState(listing ? String(listing.price) : "");
  const [image, setImage] = useState<PreparedPhoto>();
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState("");
  const submitting = useRef(false);
  const userId = useAppStore((state) => state.auth.userId);
  const queryClient = useQueryClient();
  const toast = useToast();
  const farms = useFarmerFarms();
  const reserved = listing?.reserved ?? 0;
  const productLocked = reserved > 0;
  const yieldOptions = useMemo(() => {
    const options = (farms.data ?? [])
      .filter((farm) => Boolean(farm.crop_name?.trim()))
      .map((farm) => ({ value: farm.id || farm._id || "", crop: farm.crop_name.trim(), label: `${farm.crop_name.trim()} · ${farm.farm_name || "Farm yield"}` }))
      .filter((option) => Boolean(option.value));
    return options;
  }, [farms.data]);
  const matchingFarms = productLocked ? yieldOptions.filter((farm) => farm.crop.toLowerCase() === fields.crop_name.toLowerCase()) : [];
  const save = useMutation({
    mutationFn: ({ values, photo }: { values: ListingFields; photo?: string }) =>
      listing ? updateListing(listing.id, { ...values, image: photo, version: listing.version })
        : createListing({ ...values, image: photo ?? "" }),
    onError: async (failure) => {
      if (listing && failure instanceof ApiError && isListingVersionConflict(failure.status, failure.message)) {
        toast.show(failure.message, "error");
        await queryClient.invalidateQueries({ queryKey: [...supplyQuery(userId), "listings"] });
        onClose();
      } else if (!listing && failure instanceof ApiError && failure.timedOut) {
        toast.show("The upload timed out. Check the refreshed listings before trying again.", "error");
        void queryClient.invalidateQueries({ queryKey: [...supplyQuery(userId), "listings"] });
        onReturnToList();
      } else {
        setError(failure.message);
      }
    },
    onSuccess: () => {
      toast.show("Listing saved.", "success");
      void queryClient.invalidateQueries({ queryKey: [...supplyQuery(userId), "listings"] });
      onReturnToList();
    },
    onSettled: () => { submitting.current = false; },
  });
  const suggestionInputs: PriceSuggestionRequest = {
    farm_id: selectedFarmId,
    crop_name: fields.crop_name.trim(),
    variety: fields.variety.trim(),
    quality: fields.quality.trim(),
    quantity: parseAmount(quantity, 3),
    unit: fields.unit.trim(),
    location: fields.location.trim(),
  };
  const priceSuggestion = useMutation({ mutationFn: suggestListingPrice });
  const currentSuggestion = priceSuggestion.variables !== undefined
    && priceSuggestionKey(priceSuggestion.variables) === priceSuggestionKey(suggestionInputs);
  const suggestion = currentSuggestion ? priceSuggestion.data : undefined;

  const requestSuggestion = () => {
    const { farm_id, crop_name, unit, quality, location, quantity: stock } = suggestionInputs;
    if (!farm_id) return setError(productLocked ? "Choose a farm for the price suggestion." : "Choose the farm yield before requesting a price suggestion.");
    if (!crop_name || !unit || !quality || !location || !Number.isFinite(stock) || stock <= 0) {
      return setError("Choose a farm yield and enter quality, district, unit, and available stock before requesting a price suggestion.");
    }
    setError("");
    priceSuggestion.mutate(suggestionInputs);
  };

  const pickImage = async () => {
    setPicking(true);
    try {
      const [photo] = await pickPhotos();
      if (!photo) return;
      setImage(photo);
      setError("");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Unable to select an image.");
    } finally {
      setPicking(false);
    }
  };

  const submit = () => {
    if (submitting.current) return;
    const values = { ...fields, quantity: parseAmount(quantity, 3), price: parseAmount(price, 2) };
    for (const [field, label] of textFields) {
      values[field] = values[field].trim();
      if (!values[field]) return setError(`${label} is required.`);
    }
    if (!Number.isFinite(values.quantity)) return setError("Enter available stock from 0 to 1,000,000 with up to 3 decimal places.");
    if (!Number.isFinite(values.price) || values.price <= 0) return setError("Enter a positive price with up to 2 decimal places.");
    if (!listing && !image) return setError("Choose a crop image.");
    submitting.current = true;
    setError("");
    const { crop_name, variety, description, quality, unit, location, quantity: stock, price: unitPrice, available } = values;
    save.mutate({ values: { crop_name, variety, description, quality, unit, location, quantity: stock, price: unitPrice, available }, photo: image?.base64 });
  };

  return (
    <Card style={supplyStyles.card}>
      <SectionHeader title={listing ? "Edit farm-yield listing" : "Sell a farm yield"} caption="List produce harvested from one of your saved farms." />
      {productLocked && <Text style={styles.helperText}>Open orders lock the crop, variety, quality and unit.</Text>}
      <DropdownField
        label="Farm yield"
        value={selectedFarmId}
        placeholder={listing?.crop_name ?? (farms.isPending ? "Loading your farms…" : "Choose a crop from your farms")}
        options={yieldOptions}
        disabled={productLocked || farms.isPending || yieldOptions.length === 0}
        onChange={(farmId) => {
          const farm = yieldOptions.find((option) => option.value === farmId);
          if (!farm) return;
          setSelectedFarmId(farmId);
          setFields({ ...fields, crop_name: farm.crop });
        }}
      />
      {farms.isRefetchError && <RefreshNote>Could not refresh your farms.</RefreshNote>}
      {farms.isLoadingError && (
        <>
          <Text accessibilityRole="alert" style={supplyStyles.error}>{farms.error.message}</Text>
          <AppButton title="Retry farms" variant="secondary" onPress={() => farms.refetch()} />
        </>
      )}
      {farms.data && yieldOptions.length === 0 && !listing && <Text style={styles.helperText}>Add a farm with a crop first, then return here to list its yield.</Text>}
      <DropdownField label="Quality" value={fields.quality} placeholder={fields.quality || "Choose quality"} options={qualityOptions} disabled={productLocked}
        onChange={(quality) => { setFields({ ...fields, quality }); }} />
      {listingFields.map(([field, label]) => (
        <FieldInput key={field} label={label} accessibilityLabel={label} value={fields[field]} multiline={field === "description"}
          editable={field !== "variety" || !productLocked} maxLength={field === "description" ? 2000 : 120}
          onChangeText={(value) => { setFields({ ...fields, [field]: value }); }} />
      ))}
      <DropdownField label="Unit" value={fields.unit} placeholder="Choose selling unit" options={listingUnitOptions(listing?.unit ?? "")} disabled={productLocked}
        onChange={(unit) => { setFields({ ...fields, unit }); }} />
      <FieldInput label="District" accessibilityLabel="District" value={fields.location} maxLength={120}
        onChangeText={(location) => setFields({ ...fields, location })} />
      <FieldInput label="Available to sell" accessibilityLabel="Available to sell" value={quantity} onChangeText={setQuantity} keyboardType="decimal-pad" />
      {productLocked && <Text style={styles.helperText}>{formatQuantity(reserved)} {listing?.unit} reserved in open orders</Text>}
      {productLocked && matchingFarms.length > 0 && <DropdownField label="Farm for price suggestion" value={selectedFarmId}
        placeholder="Choose a farm" options={matchingFarms} onChange={setSelectedFarmId} />}
      <View style={styles.priceRow}>
        <View style={styles.priceField}>
          <FieldInput label="Price per unit (INR)" accessibilityLabel="Price per unit (INR)" value={price} onChangeText={setPrice} keyboardType="decimal-pad" />
        </View>
        <AppButton title="Suggest Price" variant="secondary" loading={priceSuggestion.isPending} disabled={productLocked && matchingFarms.length === 0}
          onPress={requestSuggestion} style={styles.suggestButton} />
      </View>
      {currentSuggestion && priceSuggestion.error && <Text accessibilityRole="alert" style={supplyStyles.error}>{priceSuggestion.error.message}</Text>}
      {suggestion && (
        <View style={styles.suggestionRow}>
          <Text style={styles.suggestionText}>Recommended price: {formatPrice(suggestion.price)} per {fields.unit}</Text>
          <AppButton title="Use Suggested Price" variant="secondary" onPress={() => setPrice(suggestion.price.toFixed(2))} style={styles.useSuggestionButton} />
        </View>
      )}
      <ChoiceRow value={fields.available ? "listed" : "hidden"} onChange={(value) => setFields({ ...fields, available: value === "listed" })}
        options={[{ value: "listed", label: "Listed" }, { value: "hidden", label: "Hidden" }]} />
      {image && <Image source={{ uri: image.uri }} style={supplyStyles.image} accessibilityLabel="Selected crop image" />}
      <AppButton title={listing || image ? "Replace crop image" : "Choose crop image"} variant="secondary" loading={picking} disabled={save.isPending} onPress={pickImage} />
      {!!error && <Text accessibilityRole="alert" style={supplyStyles.error}>{error}</Text>}
      <AppButton title="Save listing" loading={save.isPending} disabled={picking} onPress={submit} />
      <AppButton title="Back to listings" variant="ghost" onPress={onClose} disabled={save.isPending} />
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
      <Pressable accessibilityRole="button" accessibilityLabel={label} aria-expanded={open} aria-disabled={disabled} disabled={disabled} onPress={() => setOpen((current) => !current)} style={[styles.dropdownButton, disabled && styles.dropdownDisabled]}>
        <Text style={[styles.dropdownValue, !selected && styles.dropdownPlaceholder]} numberOfLines={1}>{selected?.label || placeholder}</Text>
        <ChevronDown size={19} color={palette.primary} />
      </Pressable>
      {open && !disabled && <View style={styles.dropdownMenu} accessibilityRole="radiogroup">
        {options.map((option) => {
          const active = option.value === value;
          return <Pressable accessibilityRole="radio" aria-checked={active} key={option.value} style={[styles.dropdownOption, active && styles.dropdownOptionActive]} onPress={() => { onChange(option.value); setOpen(false); }}>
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
  notificationButton: { width: 44, height: 44, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: palette.border },
  notificationBadge: { position: "absolute", top: -4, right: -4, minWidth: 17, height: 17, paddingHorizontal: 3, borderRadius: 9, alignItems: "center", justifyContent: "center", backgroundColor: palette.danger },
  notificationBadgeText: { color: "#FFFFFF", fontSize: 9, fontWeight: "900" },
  listingChoiceGrid: { gap: 14 },
  listingChoiceCard: { gap: 13, padding: 18, borderWidth: 1, borderColor: "#DDEEDD", borderRadius: 24, backgroundColor: "#FFFFFF" },
  listingChoiceIcon: { width: 54, height: 54, borderRadius: 19, alignItems: "center", justifyContent: "center", backgroundColor: palette.lightGreen },
  listingChoiceCopy: { gap: 5 },
  listingChoiceTitle: { color: palette.text, fontSize: 19, fontWeight: "900" },
  listingChoiceCaption: { color: palette.muted, fontSize: 13, lineHeight: 19, fontWeight: "600" },
  openChoice: { alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: palette.primary, borderRadius: 999, paddingHorizontal: 13, paddingVertical: 8 },
  openChoiceText: { color: "#FFFFFF", fontSize: 12, fontWeight: "900" },
  helperText: { color: palette.muted, fontSize: 12, lineHeight: 18, marginTop: -4 },
  priceRow: { flexDirection: "row", alignItems: "flex-end", gap: 10 },
  priceField: { flex: 1 },
  suggestButton: { minHeight: 52, paddingHorizontal: 14, marginBottom: 0 },
  suggestionRow: { gap: 9, padding: 12, borderRadius: 16, backgroundColor: palette.lightGreen },
  suggestionText: { color: palette.primaryDark, fontWeight: "800", fontSize: 14 },
  useSuggestionButton: { alignSelf: "flex-start", minHeight: 44, paddingHorizontal: 14 },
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
