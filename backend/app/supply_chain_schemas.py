"""Supply chain request validation and fixed-precision scales."""

from decimal import Decimal
from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints

QUANTITY_SCALE = 1_000
PRICE_SCALE = 100
MAX_QUANTITY = 1_000_000
MAX_IMAGE_BYTES = 2 * 1024 * 1024

ShortText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Description = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2_000)]
DeliveryAddress = Annotated[str, StringConstraints(strip_whitespace=True, min_length=5, max_length=500)]
Quantity = Annotated[Decimal, Field(ge=0, le=MAX_QUANTITY, decimal_places=3)]
PurchaseQuantity = Annotated[Quantity, Field(gt=0)]
Price = Annotated[Decimal, Field(gt=0, le=1_000_000, decimal_places=2)]
ImagePayload = Annotated[str, Field(min_length=4, max_length=4 * ((MAX_IMAGE_BYTES + 2) // 3))]
Status = Literal["Pending", "Accepted", "Processing", "Completed", "Rejected", "Cancelled"]


class ListingFields(BaseModel):
    model_config = ConfigDict(extra="forbid")

    crop_name: ShortText
    variety: ShortText
    description: Description
    quality: ShortText
    quantity: Quantity
    unit: ShortText
    price: Price
    location: ShortText
    available: bool = True


class ListingCreate(ListingFields):
    image: ImagePayload


class ListingEdit(ListingFields):
    version: Annotated[int, Field(ge=1)]
    image: ImagePayload | None = None


class PriceSuggestionRequest(BaseModel):
    """The existing listing values used to price one selling unit."""

    model_config = ConfigDict(extra="forbid")

    farm_id: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    crop_name: ShortText
    variety: Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)] = ""
    quality: Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)] = ""
    quantity: Annotated[Decimal, Field(gt=0, le=MAX_QUANTITY, decimal_places=3)]
    unit: ShortText
    location: ShortText


class EquipmentCreate(BaseModel):
    """A farmer-owned agricultural equipment rental listing."""

    model_config = ConfigDict(extra="forbid")

    equipment_type: ShortText
    price: Price
    rental_unit: Literal["hour", "day"]
    location: ShortText
    start_at: AwareDatetime
    end_at: AwareDatetime
    images: Annotated[list[ImagePayload], Field(min_length=1, max_length=5)]


class OrderCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    listing_id: str
    quantity: PurchaseQuantity
    expected_price: Price
    expected_unit: ShortText
    # What the buyer saw. Optional so an order saved by an older app can still be retried.
    expected_crop_name: ShortText | None = None
    expected_variety: ShortText | None = None
    expected_quality: ShortText | None = None
    delivery_address: DeliveryAddress
    request_id: Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{16,80}$")]


class EquipmentChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # The borrower shown to the owner when they approved, declined or marked a return.
    borrower_id: Annotated[str, Field(max_length=80)] | None = None


class OrderUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Status


class NotificationsRead(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ids: list[str] | None = None
