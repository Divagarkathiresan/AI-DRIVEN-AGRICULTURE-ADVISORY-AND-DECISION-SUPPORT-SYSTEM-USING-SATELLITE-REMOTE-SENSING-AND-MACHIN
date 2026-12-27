import { useRef, useState } from "react";
import { Image, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Bell, CircleUserRound, ClipboardList, MapPin, Phone, Search, ShieldCheck, ShoppingBasket, SlidersHorizontal, Sparkles, Store, Tag, X } from "lucide-react-native";

import { AppScreen } from "@/components/screen";
import { useToast } from "@/components/toast";
import { AppButton, Card, FieldInput, SectionHeader } from "@/components/ui";
import {
  ChoiceRow, LoadState, OrderList, PageControls, notificationsKey, supplyQuery, supplyStyles,
} from "@/components/supply-chain/shared";
import {
  browseListings, getBuyerProfile, getListingDetail, getOrderNotifications, placeOrder, updateBuyerProfile, type Filters, type OrderRequest, type Profile,
} from "@/services/api/supplyChain";
import { useAppStore } from "@/store/appStore";
import { palette } from "@/theme/agriculture";
import { formatPrice, formatQuantity, orderTotalMinor, parseAmount } from "@/components/supply-chain/logic";
import { ApiError } from "@/services/api/client";
import { confirmAction } from "@/utils/confirm";
import { newSubmissionId } from "@/utils/submissionId";

type BuyerTab = "home" | "market" | "orders" | "history" | "profile";
const initialFilters: Filters = { crop: "", quality: "", location: "", min_price: "", max_price: "", sort: "newest", direction: "desc" };

export function BuyerPortalScreen() {
  const { tab: tabParam } = useLocalSearchParams<{ tab?: string }>();
  const tab: BuyerTab = typeof tabParam === "string" && ["home", "market", "orders", "history", "profile"].includes(tabParam)
    ? tabParam as BuyerTab
    : "home";
  const logout = useAppStore((state) => state.logout);
  const toast = useToast();
  const selectTab = (nextTab: BuyerTab) => {
    router.replace(`/buyer-portal?tab=${nextTab}` as never);
  };
  const onLogout = useMutation({
    mutationFn: async () => {
      const confirmed = await confirmAction({ title: "Log out?", message: "You will need to sign in again to access your account.", confirmLabel: "Log out" });
      if (!confirmed) return;

      await logout();
      router.replace("/login");
    },
    onError: (error) => toast.show(error.message, "error"),
  });

  return (
    <AppScreen navigation="buyer">
      {tab === "home" && <BuyerHome onExplore={() => selectTab("market")} onOrders={() => selectTab("orders")} />}
      {tab === "market" && <Marketplace onOrder={() => selectTab("orders")} />}
      {tab === "orders" && <BuyerOrders />}
      {tab === "history" && <OrderList farmer={false} history />}
      {tab === "profile" && <BuyerProfile onLogout={() => onLogout.mutate()} loggingOut={onLogout.isPending} />}
    </AppScreen>
  );
}

function BuyerOrders() {
  const [orderView, setOrderView] = useState<"active" | "completed">("active");
  const completed = orderView === "completed";
  return (
    <>
      <View style={styles.ordersHeading}>
        <Text style={styles.marketHeading}>My orders</Text>
        <Text style={styles.marketCaption}>Follow every purchase from confirmation to delivery.</Text>
      </View>
      <Card style={styles.ordersSwitcher}>
        <View style={styles.ordersSwitcherHeader}>
          <View style={styles.ordersIcon}><ClipboardList size={19} color={palette.primary} /></View>
          <View><Text style={styles.ordersTitle}>Order centre</Text><Text style={styles.ordersSubtitle}>Select a list to view your purchases.</Text></View>
        </View>
        <ChoiceRow value={orderView} onChange={setOrderView} options={[{ value: "active", label: "Active orders" }, { value: "completed", label: "Completed orders" }]} />
      </Card>
      <OrderList key={orderView} farmer={false} history={completed} />
    </>
  );
}

function BuyerHome({ onExplore, onOrders }: { onExplore: () => void; onOrders: () => void }) {
  const userId = useAppStore((state) => state.auth.userId);
  const notifications = useQuery({
    queryKey: notificationsKey(userId), queryFn: () => getOrderNotifications(), refetchInterval: 20_000,
  });
  const unread = notifications.data?.items.filter((notification) => !notification.read).length ?? 0;
  return (
    <>
      <View style={styles.homeHeader}>
        <View style={styles.brandRow}>
          <View style={styles.brandIcon}><ShoppingBasket size={21} color="#FFFFFF" /></View>
          <Text style={styles.brandName}>AgriMarket</Text>
        </View>
        <View style={styles.headerActions}>
          <Pressable style={styles.notificationButton} onPress={() => router.push("/notifications" as never)} accessibilityRole="button" accessibilityLabel="Open notifications">
            <Bell size={19} color={palette.text} />
            {unread > 0 && <View style={styles.notificationBadge}><Text style={styles.notificationBadgeText}>{unread > 9 ? "9+" : unread}</Text></View>}
          </Pressable>
        </View>
      </View>

      <Card style={styles.heroCard}>
        <View style={styles.heroAccent}><Sparkles size={18} color="#FFFFFF" /></View>
        <Text style={styles.heroEyebrow}>FRESH FROM THE FARM</Text>
        <Text style={styles.heroTitle}>Source better produce, closer to home.</Text>
        <Text style={styles.heroText}>Compare crop listings and buy directly from growers.</Text>
        <AppButton title="Explore marketplace" variant="secondary" icon={<Search size={18} color={palette.primary} />} onPress={onExplore} style={styles.heroButton} />
      </Card>

      <SectionHeader title="Your buying desk" caption="Quick paths for every part of your purchase." />
      <View style={styles.actionGrid}>
        <BuyerAction title="Browse crops" body="Find seasonal produce" icon={<Store size={21} color={palette.primary} />} onPress={onExplore} />
        <BuyerAction title="My orders" body="Track active purchases" icon={<ClipboardList size={21} color={palette.primary} />} onPress={onOrders} />
      </View>

      <Card style={styles.trustCard}>
        <View style={styles.trustIcon}><MapPin size={20} color={palette.primary} /></View>
        <View style={styles.trustCopy}>
          <Text style={styles.trustTitle}>Buy with confidence</Text>
          <Text style={styles.trustText}>See quality, location, quantity, and price before you place an order.</Text>
        </View>
        <ArrowUpRight size={20} color={palette.primary} />
      </Card>
    </>
  );
}

function BuyerAction({ title, body, icon, onPress }: { title: string; body: string; icon: React.ReactNode; onPress: () => void }) {
  return <Pressable accessibilityRole="button" onPress={onPress} style={styles.actionCard}>
    <View style={styles.actionIcon}>{icon}</View>
    <Text style={styles.actionTitle}>{title}</Text>
    <Text style={styles.actionText}>{body}</Text>
    <View style={styles.actionArrow}><ArrowUpRight size={17} color={palette.primary} /></View>
  </Pressable>;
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
      <View style={styles.marketTitle}>
        <Text style={styles.marketHeading}>Marketplace</Text>
        <Text style={styles.marketCaption}>Find produce that fits your needs.</Text>
      </View>
      <Card style={styles.filterCard}>
        <View style={styles.filterCardHeader}>
          <View style={styles.filterTitleRow}><View style={styles.filterIcon}><SlidersHorizontal size={18} color={palette.primary} /></View><View style={styles.filterCopy}><Text style={styles.filterTitle}>Plan your purchase</Text><Text style={styles.filterSubtitle}>Search by crop, quality, location, or price.</Text></View></View>
          <Pressable accessibilityRole="button" accessibilityLabel="Clear all filters" style={styles.clearButton} onPress={() => { setDraft(initialFilters); setFilters(initialFilters); setPage(1); setError(""); }}><Text style={styles.clearText}>Clear</Text></Pressable>
        </View>
        <View style={styles.filterSection}>
          <Text style={styles.filterLabel}>Where and what?</Text>
          <FieldInput label="Crop or variety" accessibilityLabel="Crop or variety" value={draft.crop} maxLength={120} left={<Search size={18} color={palette.primary} />}
            onChangeText={(crop) => setDraft({ ...draft, crop })} />
          <FieldInput label="Farm location" accessibilityLabel="Farm location" value={draft.location} maxLength={120} left={<MapPin size={18} color={palette.primary} />}
            onChangeText={(location) => setDraft({ ...draft, location })} />
          <FieldInput label="Quality preference" accessibilityLabel="Quality preference" value={draft.quality} maxLength={120} left={<Tag size={18} color={palette.primary} />}
            onChangeText={(quality) => setDraft({ ...draft, quality })} />
        </View>
        <View style={styles.filterSection}>
          <Text style={styles.filterLabel}>Your budget per unit</Text>
          <View style={styles.priceGrid}>
            <View style={styles.priceCell}><FieldInput label="Minimum (₹)" accessibilityLabel="Minimum price" value={draft.min_price} keyboardType="decimal-pad" onChangeText={(min_price) => setDraft({ ...draft, min_price })} /></View>
            <View style={styles.priceCell}><FieldInput label="Maximum (₹)" accessibilityLabel="Maximum price" value={draft.max_price} keyboardType="decimal-pad" onChangeText={(max_price) => setDraft({ ...draft, max_price })} /></View>
          </View>
        </View>
        <View style={styles.filterSection}>
          <Text style={styles.filterLabel}>Sort results by</Text>
          <ChoiceRow value={draft.sort} onChange={(sort) => setDraft({ ...draft, sort, direction: sort === "newest" ? "desc" : "asc" })}
            options={[
              { value: "newest", label: "Latest" }, { value: "price", label: "Price" }, { value: "location", label: "Location" },
            ]} />
        </View>
        {!!error && <Text accessibilityRole="alert" style={supplyStyles.error}>{error}</Text>}
        <AppButton title="Search available crops" icon={<Search size={18} color="#FFFFFF" />} onPress={apply} />
      </Card>
      <LoadState loading={market.isPending} error={market.error} retry={() => market.refetch()}>
        {market.data?.items.length === 0 && <Text style={supplyStyles.info}>No available crops match these filters.</Text>}
        {market.data?.items.map((listing) => (
          <Card key={listing.id} style={supplyStyles.card}>
            <SectionHeader title={`${listing.crop_name} · ${listing.variety}`} caption={`${listing.quality} · ${listing.location}`} />
            <Text style={supplyStyles.strong}>{formatPrice(listing.price)} per {listing.unit}</Text>
            <Text style={supplyStyles.info}>{formatQuantity(listing.quantity)} {listing.unit} available</Text>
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
  const [deliveryAddress, setDeliveryAddress] = useState("");
  const [orderDialogVisible, setOrderDialogVisible] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<OrderRequest | null>(null);
  const detail = useQuery({ queryKey: [...supplyQuery(userId), "detail", id], queryFn: () => getListingDetail(id) });
  const purchase = useMutation({
    mutationFn: placeOrder,
    onSuccess: (order) => {
      request.current = null;
      toast.show(`Order placed for ${formatPrice(order.total_price)}.`, "success");
      void queryClient.invalidateQueries({ queryKey: supplyQuery(userId) });
      setOrderDialogVisible(false);
      onOrder();
    },
    onError: async (failure) => {
      if (!(failure instanceof ApiError) || failure.status !== 409) {
        setError(failure.message);
        return;
      }
      request.current = null;
      const message = "The listing price, unit, or stock may have changed. Review the refreshed details before ordering again.";
      setError(message);
      toast.show(message, "error");
      await queryClient.invalidateQueries({ queryKey: supplyQuery(userId) });
    },
  });
  const listing = detail.data;
  const amount = parseAmount(quantity, 3);
  const totalMinor = listing && amount > 0 ? orderTotalMinor(amount, listing.price) : null;

  const submit = () => {
    if (purchase.isPending) return;
    const address = deliveryAddress.trim();
    if (request.current?.quantity === amount && request.current.delivery_address === address) {
      setError("");
      purchase.mutate(request.current);
      return;
    }
    if (!listing || detail.isError || detail.isFetching) return;
    if (!Number.isFinite(amount) || amount <= 0 || amount > listing.quantity) {
      setError(`Enter a positive quantity up to ${formatQuantity(listing.quantity)} ${listing.unit} with at most 3 decimal places.`);
      return;
    }
    if (address.length < 5) {
      setError("Enter a delivery address with at least 5 characters.");
      return;
    }
    const payload = {
      listing_id: id,
      quantity: amount,
      expected_price: listing.price,
      expected_unit: listing.unit,
      delivery_address: address,
      request_id: newSubmissionId("order"),
    };
    request.current = payload;
    setError("");
    purchase.mutate(payload);
  };

  const closeDialog = () => {
    if (!purchase.isPending) setOrderDialogVisible(false);
  };

  return (
    <>
      <AppButton title="Back to marketplace" variant="ghost" onPress={onBack} loading={purchase.isPending} />
      <LoadState loading={detail.isPending} error={detail.error} retry={() => detail.refetch()}>
        {listing && (
          <Card style={supplyStyles.card}>
            <Image source={{ uri: listing.image }} style={supplyStyles.image} accessibilityLabel={`${listing.crop_name} crop image`} />
            <SectionHeader title={`${listing.crop_name} · ${listing.variety}`} caption={listing.quality} />
            <Text style={supplyStyles.info}>{listing.description}</Text>
            <Text style={supplyStyles.info}>Location · {listing.location}</Text>
            <Text style={supplyStyles.info}>Farmer · {listing.farmer.name || "Name unavailable"} · {listing.farmer.location || "Location unavailable"}</Text>
            <Text style={supplyStyles.strong}>Price · {formatPrice(listing.price)} per {listing.unit}</Text>
            <Text style={supplyStyles.info}>Available stock · {formatQuantity(listing.quantity)} {listing.unit}</Text>
            <AppButton title="Place order" onPress={() => { setError(""); setOrderDialogVisible(true); }} />
          </Card>
        )}
      </LoadState>
      {listing && !detail.isError && (
        <Modal visible={orderDialogVisible} transparent animationType="fade" onRequestClose={closeDialog}>
          <View style={styles.modalOverlay}>
            <View style={styles.orderDialog}>
              <Pressable style={styles.dialogCloseButton} onPress={closeDialog} disabled={purchase.isPending} accessibilityRole="button" accessibilityLabel="Close place order dialog">
                <X size={20} color={palette.text} />
              </Pressable>
              <Text style={styles.orderDialogTitle}>Place order</Text>
              <Text style={styles.orderDialogCaption}>Enter the quantity and address where the farmer should deliver your {listing.crop_name}.</Text>
              <FieldInput label={`Quantity to buy (${listing.unit})`} accessibilityLabel="Purchase quantity" value={quantity}
                onChangeText={setQuantity} editable={!purchase.isPending} keyboardType="decimal-pad" />
              <FieldInput label="Delivery address" accessibilityLabel="Delivery address" value={deliveryAddress}
                onChangeText={setDeliveryAddress} editable={!purchase.isPending} maxLength={500} multiline numberOfLines={3} style={styles.addressInput} />
              {totalMinor !== null && <Text style={supplyStyles.strong}>Total {formatPrice(totalMinor / 100)}</Text>}
              {!!error && <Text accessibilityRole="alert" style={supplyStyles.error}>{error}</Text>}
              <AppButton title="Place order" loading={purchase.isPending || detail.isFetching} onPress={submit} />
            </View>
          </View>
        </Modal>
      )}
    </>
  );
}

function BuyerProfile({ onLogout, loggingOut }: { onLogout: () => void; loggingOut: boolean }) {
  const userId = useAppStore((state) => state.auth.userId);
  const queryKey = [...supplyQuery(userId), "profile"];
  const profile = useQuery({ queryKey, queryFn: getBuyerProfile });
  return (
    <>
      <LoadState loading={profile.isPending} error={profile.error} retry={() => profile.refetch()}>
        {profile.data && <ProfileEditor profile={profile.data} queryKey={queryKey} />}
      </LoadState>
      <AppButton title="Log out" variant="ghost" loading={loggingOut} onPress={onLogout} />
    </>
  );
}

const styles = StyleSheet.create({
  homeHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 4 },
  brandRow: { flexDirection: "row", alignItems: "center", gap: 9 },
  brandIcon: { width: 38, height: 38, borderRadius: 14, backgroundColor: palette.primary, alignItems: "center", justifyContent: "center" },
  brandName: { color: palette.text, fontSize: 18, fontWeight: "900" },
  headerActions: { flexDirection: "row", alignItems: "center", gap: 8 },
  notificationButton: { width: 44, height: 44, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: "#E5EEE2" },
  notificationBadge: { position: "absolute", top: -4, right: -4, minWidth: 17, height: 17, paddingHorizontal: 3, borderRadius: 9, alignItems: "center", justifyContent: "center", backgroundColor: palette.danger },
  notificationBadgeText: { color: "#FFFFFF", fontSize: 9, fontWeight: "900" },
  heroCard: { backgroundColor: "#176A3A", borderColor: "#176A3A", padding: 24, gap: 12, overflow: "hidden" },
  heroAccent: { width: 38, height: 38, borderRadius: 14, backgroundColor: "rgba(255,255,255,0.18)", alignItems: "center", justifyContent: "center" },
  heroEyebrow: { color: "#BCE9B7", fontSize: 11, fontWeight: "900", letterSpacing: 1.1 },
  heroTitle: { color: "#FFFFFF", fontSize: 28, fontWeight: "900", lineHeight: 34, maxWidth: 390 },
  heroText: { color: "#E1F5DD", lineHeight: 21, fontWeight: "600", maxWidth: 420 },
  heroButton: { alignSelf: "flex-start", backgroundColor: "#FFFFFF", marginTop: 4 },
  actionGrid: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  actionCard: { flexGrow: 1, flexBasis: "45%", minHeight: 168, borderRadius: 22, padding: 16, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: "#E5EEE2", justifyContent: "space-between" },
  actionIcon: { width: 42, height: 42, borderRadius: 15, backgroundColor: palette.lightGreen, alignItems: "center", justifyContent: "center" },
  actionTitle: { color: palette.text, fontSize: 16, fontWeight: "900", marginTop: 13 },
  actionText: { color: palette.muted, fontSize: 12, fontWeight: "600", marginTop: 3 },
  actionArrow: { position: "absolute", right: 14, bottom: 14, width: 31, height: 31, borderRadius: 12, backgroundColor: palette.lightGreen, alignItems: "center", justifyContent: "center" },
  trustCard: { flexDirection: "row", alignItems: "center", gap: 13, backgroundColor: "#F0F8ED", borderColor: "#DCEED7" },
  trustIcon: { width: 42, height: 42, borderRadius: 15, backgroundColor: "#FFFFFF", alignItems: "center", justifyContent: "center" },
  trustCopy: { flex: 1, gap: 3 },
  trustTitle: { color: palette.text, fontWeight: "900", fontSize: 14 },
  trustText: { color: palette.muted, fontSize: 12, lineHeight: 17, fontWeight: "600" },
  marketTitle: { gap: 3, marginTop: 4 },
  marketHeading: { color: palette.text, fontSize: 27, fontWeight: "900" },
  marketCaption: { color: palette.muted, fontWeight: "600" },
  filterCard: { gap: 18, borderColor: "#DDEBDD" },
  filterCardHeader: { flexDirection: "row", gap: 10, justifyContent: "space-between", alignItems: "flex-start" },
  filterTitleRow: { flexDirection: "row", gap: 10, flex: 1 },
  filterIcon: { width: 38, height: 38, borderRadius: 14, backgroundColor: palette.lightGreen, alignItems: "center", justifyContent: "center" },
  filterCopy: { flex: 1 },
  filterTitle: { color: palette.text, fontSize: 16, fontWeight: "900" },
  filterSubtitle: { color: palette.muted, fontSize: 12, fontWeight: "600", marginTop: 2, lineHeight: 17 },
  clearButton: { minHeight: 44, minWidth: 44, justifyContent: "center", alignItems: "center" },
  clearText: { color: palette.primary, fontSize: 13, fontWeight: "800", paddingTop: 4 },
  filterSection: { gap: 10 },
  filterLabel: { color: palette.text, fontWeight: "900", fontSize: 13 },
  priceGrid: { flexDirection: "row", gap: 10 },
  priceCell: { flex: 1 },
  ordersHeading: { gap: 3, marginTop: 4 },
  ordersSwitcher: { gap: 14, backgroundColor: "#FFFFFF", borderColor: "#DDEBDD" },
  ordersSwitcherHeader: { flexDirection: "row", alignItems: "center", gap: 11 },
  ordersIcon: { width: 40, height: 40, borderRadius: 14, backgroundColor: palette.lightGreen, alignItems: "center", justifyContent: "center" },
  ordersTitle: { color: palette.text, fontWeight: "900", fontSize: 15 },
  ordersSubtitle: { color: palette.muted, fontSize: 12, marginTop: 2, fontWeight: "600" },
  modalOverlay: { flex: 1, backgroundColor: "rgba(21, 36, 20, 0.42)", alignItems: "center", justifyContent: "center", padding: 18 },
  orderDialog: { width: "100%", maxWidth: 430, borderRadius: 22, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: palette.border, paddingHorizontal: 18, paddingTop: 48, paddingBottom: 18, gap: 13 },
  dialogCloseButton: { position: "absolute", top: 10, right: 10, width: 44, height: 44, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: palette.lightGreen },
  orderDialogTitle: { color: palette.text, fontSize: 22, fontWeight: "900" },
  orderDialogCaption: { color: palette.muted, fontWeight: "600", lineHeight: 20 },
  addressInput: { minHeight: 72, textAlignVertical: "top" },
  profileHero: { backgroundColor: "#176A3A", borderColor: "#176A3A", flexDirection: "row", alignItems: "center", gap: 14 },
  profileAvatar: { width: 58, height: 58, borderRadius: 22, backgroundColor: "rgba(255,255,255,0.18)", alignItems: "center", justifyContent: "center" },
  profileHeroCopy: { flex: 1, gap: 3 },
  profileHeroName: { color: "#FFFFFF", fontSize: 20, fontWeight: "900" },
  profileHeroRole: { color: "#DFF2D7", fontSize: 13, fontWeight: "700" },
  profileMeta: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: "#EDF1EA" },
  profileMetaLast: { borderBottomWidth: 0 },
  profileMetaIcon: { width: 32, height: 32, borderRadius: 11, backgroundColor: palette.lightGreen, alignItems: "center", justifyContent: "center" },
  profileMetaLabel: { color: palette.caption, fontSize: 11, fontWeight: "800" },
  profileMetaValue: { color: palette.text, fontSize: 14, fontWeight: "700", marginTop: 2 },
  profileSectionTitle: { color: palette.text, fontSize: 16, fontWeight: "900" },
});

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
    <>
      <Card style={styles.profileHero}>
        <View style={styles.profileAvatar}><CircleUserRound size={31} color="#FFFFFF" /></View>
        <View style={styles.profileHeroCopy}>
          <Text style={styles.profileHeroName}>{profile.name || "Name unavailable"}</Text>
          <Text style={styles.profileHeroRole}>Buyer account · Verified</Text>
        </View>
        <ShieldCheck size={22} color="#BCE9B7" />
      </Card>
      <Card style={supplyStyles.card}>
        <Text style={styles.profileSectionTitle}>Account details</Text>
        <View style={styles.profileMeta}>
          <View style={styles.profileMetaIcon}><Phone size={16} color={palette.primary} /></View>
          <View><Text style={styles.profileMetaLabel}>VERIFIED PHONE</Text><Text style={styles.profileMetaValue}>{profile.phone || "Phone unavailable"}</Text></View>
        </View>
        <View style={[styles.profileMeta, styles.profileMetaLast]}>
          <View style={styles.profileMetaIcon}><MapPin size={16} color={palette.primary} /></View>
          <View><Text style={styles.profileMetaLabel}>BUYING LOCATION</Text><Text style={styles.profileMetaValue}>{profile.location || "Add your location"}</Text></View>
        </View>
      </Card>
      <Card style={supplyStyles.card}>
      <SectionHeader title="Edit profile" caption="Keep your buyer details up to date." />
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
    </>
  );
}
