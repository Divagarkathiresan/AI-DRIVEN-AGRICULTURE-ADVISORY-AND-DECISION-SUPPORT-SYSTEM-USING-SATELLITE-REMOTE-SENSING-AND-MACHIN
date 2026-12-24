"""Private and group farmer conversations."""

import base64
import binascii
from datetime import datetime, timezone
from typing import Annotated

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator
from pymongo.errors import DuplicateKeyError

from .auth import CurrentUser, require_farmer
from .database import connection as db

router = APIRouter(prefix="/conversations", tags=["farmer conversations"])
Farmer = Annotated[CurrentUser, Depends(require_farmer)]
Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]
MAX_MEDIA_BYTES = 5 * 1024 * 1024


class DirectConversationCreate(BaseModel):
    participant_id: str


class GroupConversationCreate(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=80)]
    participant_ids: list[str] = Field(default_factory=list, max_length=99)


class ChatMedia(BaseModel):
    model_config = ConfigDict(extra="forbid")
    data: str
    mime_type: Annotated[str, StringConstraints(pattern=r"^image/(jpeg|png|webp)$")]
    file_name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


class ChatLocation(BaseModel):
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    label: Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)] | None = None


class MessageCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: Text | None = None
    media: ChatMedia | None = None
    location: ChatLocation | None = None

    @model_validator(mode="after")
    def has_message_content(self):
        if not self.text and not self.media and not self.location:
            raise ValueError("Write a message, attach a photo, or share a location.")
        return self


def oid(value: str, detail: str = "Conversation not found") -> ObjectId:
    if not ObjectId.is_valid(value):
        raise HTTPException(status_code=404, detail=detail)
    return ObjectId(value)


def farmer_accounts(ids: list[str]) -> dict[str, dict]:
    object_ids = [ObjectId(value) for value in ids if ObjectId.is_valid(value)]
    return {str(user["_id"]): user for user in db.users_collection.find({"_id": {"$in": object_ids}, "$or": [{"role": "farmer"}, {"role": {"$exists": False}}]})}


def conversation_response(conversation: dict, viewer_id: str) -> dict:
    members = farmer_accounts(conversation["member_ids"])
    kind = conversation["kind"]
    other_id = next((member for member in conversation["member_ids"] if member != viewer_id), None)
    other = members.get(other_id or "", {})
    return {
        "id": str(conversation["_id"]),
        "kind": kind,
        "name": conversation.get("name") if kind == "group" else other.get("name", "Farmer"),
        "member_count": len(conversation["member_ids"]),
        "members": [{"id": member_id, "name": members.get(member_id, {}).get("name", "Farmer")} for member_id in conversation["member_ids"]],
        "last_message": conversation.get("last_message", ""),
        "last_message_at": conversation.get("last_message_at"),
        "unread_count": int(conversation.get("unread_counts", {}).get(viewer_id, 0)),
    }


def require_member(conversation_id: str, farmer_id: str) -> dict:
    conversation = db.conversations.find_one({"_id": oid(conversation_id), "member_ids": farmer_id})
    if not conversation:
        raise HTTPException(status_code=404, detail="Conversation not found")
    return conversation


@router.get("/farmers")
def list_farmers(farmer: Farmer):
    users = db.users_collection.find({"_id": {"$ne": ObjectId(farmer.user_id)}, "$or": [{"role": "farmer"}, {"role": {"$exists": False}}], "discovery_enabled": {"$ne": False}}, {"name": 1}).sort("name", 1)
    return {"farmers": [{"id": str(user["_id"]), "name": user.get("name", "Farmer")} for user in users]}


@router.get("")
def list_conversations(farmer: Farmer):
    records = db.conversations.find({"member_ids": farmer.user_id}).sort([("last_message_at", -1), ("created_at", -1)])
    return {"conversations": [conversation_response(record, farmer.user_id) for record in records]}


@router.get("/unread-count")
def unread_count(farmer: Farmer):
    total = sum(record.get("unread_counts", {}).get(farmer.user_id, 0) for record in db.conversations.find({"member_ids": farmer.user_id}, {"unread_counts": 1}))
    return {"count": total}


@router.post("/direct")
def create_direct_conversation(data: DirectConversationCreate, farmer: Farmer):
    if data.participant_id == farmer.user_id or not ObjectId.is_valid(data.participant_id):
        raise HTTPException(status_code=422, detail="Choose another farmer to start a conversation.")
    if not db.users_collection.find_one({"_id": ObjectId(data.participant_id), "$or": [{"role": "farmer"}, {"role": {"$exists": False}}]}):
        raise HTTPException(status_code=404, detail="Farmer not found")
    members = sorted([farmer.user_id, data.participant_id])
    direct_key = ":".join(members)
    now = datetime.now(timezone.utc)
    try:
        result = db.conversations.insert_one({"kind": "direct", "direct_key": direct_key, "member_ids": members, "unread_counts": {}, "created_at": now, "last_message_at": now})
        conversation = db.conversations.find_one({"_id": result.inserted_id})
    except DuplicateKeyError:
        conversation = db.conversations.find_one({"direct_key": direct_key, "kind": "direct"})
    return conversation_response(conversation, farmer.user_id)


@router.post("/group")
def create_group_conversation(data: GroupConversationCreate, farmer: Farmer):
    member_ids = sorted(set([farmer.user_id, *data.participant_ids]))
    if len(member_ids) < 2:
        raise HTTPException(status_code=422, detail="Add at least one farmer to the group.")
    if not all(ObjectId.is_valid(member_id) for member_id in member_ids) or len(farmer_accounts(member_ids)) != len(member_ids):
        raise HTTPException(status_code=422, detail="One or more selected farmers are unavailable.")
    now = datetime.now(timezone.utc)
    inserted = db.conversations.insert_one({"kind": "group", "name": data.name, "member_ids": member_ids, "created_by": farmer.user_id, "unread_counts": {}, "created_at": now, "last_message_at": now})
    return conversation_response(db.conversations.find_one({"_id": inserted.inserted_id}), farmer.user_id)


@router.get("/{conversation_id}/messages")
def get_messages(conversation_id: str, farmer: Farmer):
    conversation = require_member(conversation_id, farmer.user_id)
    messages = list(db.chat_messages.find({"conversation_id": str(conversation["_id"])}).sort("created_at", 1).limit(200))
    db.chat_messages.update_many({"conversation_id": str(conversation["_id"]), "unread_by": farmer.user_id}, {"$pull": {"unread_by": farmer.user_id}})
    db.conversations.update_one({"_id": conversation["_id"]}, {"$set": {f"unread_counts.{farmer.user_id}": 0}})
    return {"messages": [message_response(message) for message in messages]}


def message_response(message: dict) -> dict:
    media = message.get("media")
    if media:
        media = {**media, "url": f"data:{media['mime_type']};base64,{media['data']}"}
        media.pop("data", None)
    return {"id": str(message["_id"]), "sender_id": message["sender_id"], "sender_name": message["sender_name"], "text": message.get("text"), "media": media, "location": message.get("location"), "created_at": message["created_at"]}


@router.post("/{conversation_id}/messages")
def send_message(conversation_id: str, data: MessageCreate, farmer: Farmer):
    conversation = require_member(conversation_id, farmer.user_id)
    media = data.media.model_dump() if data.media else None
    if media:
        try:
            if len(base64.b64decode(media["data"], validate=True)) > MAX_MEDIA_BYTES:
                raise ValueError
        except (binascii.Error, ValueError):
            raise HTTPException(status_code=422, detail="Use a valid image up to 5 MB.")
    account = db.users_collection.find_one({"_id": ObjectId(farmer.user_id)})
    now = datetime.now(timezone.utc)
    recipients = [member for member in conversation["member_ids"] if member != farmer.user_id]
    document = {"conversation_id": str(conversation["_id"]), "sender_id": farmer.user_id, "sender_name": account.get("name", "Farmer"), "text": data.text, "media": media, "location": data.location.model_dump() if data.location else None, "unread_by": recipients, "created_at": now}
    inserted = db.chat_messages.insert_one(document)
    preview = data.text or ("📍 Location shared" if data.location else "📷 Photo")
    increments = {f"unread_counts.{recipient}": 1 for recipient in recipients}
    db.conversations.update_one({"_id": conversation["_id"]}, {"$set": {"last_message": preview, "last_message_at": now}, "$inc": increments})
    return message_response({**document, "_id": inserted.inserted_id})
