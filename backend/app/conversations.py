"""Private and group farmer conversations."""

import base64
from datetime import datetime, timedelta, timezone
from typing import Annotated

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

from .auth import CurrentUser, get_account, require_farmer
from .database import connection as db
from .media import media_url
from .supply_chain import normalize_image, run_transaction
from .supply_chain_schemas import ImagePayload

router = APIRouter(prefix="/conversations", tags=["farmer conversations"])
Farmer = Annotated[CurrentUser, Depends(require_farmer)]
Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]
PAGE_SIZE = 200
MESSAGE_PROJECTION = {"media.data": 0}


class DirectConversationCreate(BaseModel):
    participant_id: str


class GroupConversationCreate(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=80)]
    participant_ids: list[str] = Field(default_factory=list, max_length=99)


class ChatMedia(BaseModel):
    model_config = ConfigDict(extra="forbid")
    data: ImagePayload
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
    client_id: Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{16,80}$")] | None = None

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
    return {str(user["_id"]): user for user in db.users_collection.find(
        {"_id": {"$in": object_ids}, "$or": [{"role": "farmer"}, {"role": {"$exists": False}}]},
        {"name": 1, "blocked_users": 1},
    )}


def conversation_response(conversation: dict, viewer_id: str, unread: int = 0, members: dict | None = None) -> dict:
    members = farmer_accounts(conversation["member_ids"]) if members is None else members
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
        "unread_count": unread,
    }


def require_member(conversation_id: str, farmer_id: str) -> dict:
    conversation = db.conversations.find_one({"_id": oid(conversation_id), "member_ids": farmer_id})
    if not conversation:
        raise HTTPException(status_code=404, detail="Conversation not found")
    return conversation


@router.get("/farmers")
def list_farmers(farmer: Farmer, me: Annotated[dict, Depends(get_account)]):
    hidden = [ObjectId(value) for value in me.get("blocked_users") or [] if ObjectId.is_valid(value)]
    users = db.users_collection.find({
        "_id": {"$nin": [me["_id"], *hidden]}, "$or": [{"role": "farmer"}, {"role": {"$exists": False}}],
        "discovery_enabled": {"$ne": False}, "blocked_users": {"$nin": [farmer.user_id, me["_id"]]},
    }, {"name": 1}).sort("name", 1)
    return {"farmers": [{"id": str(user["_id"]), "name": user.get("name", "Farmer")} for user in users]}


@router.get("")
def list_conversations(farmer: Farmer):
    records = list(db.conversations.find({"member_ids": farmer.user_id}).sort([("last_message_at", -1), ("created_at", -1)]))
    members = farmer_accounts(list({member for record in records for member in record["member_ids"]}))
    counts = {
        row["_id"]: row["count"]
        for row in db.chat_messages.aggregate([
            {"$match": {"unread_by": farmer.user_id}},
            {"$group": {"_id": "$conversation_id", "count": {"$sum": 1}}},
        ])
    }
    return {
        "conversations": [conversation_response(record, farmer.user_id, counts.get(str(record["_id"]), 0), members) for record in records]
    }


@router.get("/unread-count")
def unread_count(farmer: Farmer):
    return {"count": db.chat_messages.count_documents({"unread_by": farmer.user_id})}


def enforce_blocks(members: dict[str, dict]):
    member_ids = set(members)
    for member_id, account in members.items():
        blocked = {str(value) for value in account.get("blocked_users") or []}
        if blocked & (member_ids - {member_id}):
            raise HTTPException(status_code=403, detail="You cannot message this farmer.")


@router.post("/direct")
def create_direct_conversation(data: DirectConversationCreate, farmer: Farmer):
    if not ObjectId.is_valid(data.participant_id):
        raise HTTPException(status_code=422, detail="Choose another farmer to start a conversation.")
    participant = str(ObjectId(data.participant_id))
    if participant == farmer.user_id:
        raise HTTPException(status_code=422, detail="Choose another farmer to start a conversation.")
    members = sorted([farmer.user_id, participant])
    accounts = farmer_accounts(members)
    if len(accounts) != 2:
        raise HTTPException(status_code=404, detail="Farmer not found")
    enforce_blocks(accounts)
    key = {"kind": "direct", "direct_key": ":".join(members)}
    now = datetime.now(timezone.utc)
    legacy = db.conversations.find_one(
        {"kind": "direct", "direct_key": None, "member_ids": {"$all": members, "$size": 2}},
        sort=[("_id", 1)],
    )
    try:
        if legacy:
            conversation = db.conversations.find_one_and_update(
                {"_id": legacy["_id"]}, {"$set": key}, return_document=ReturnDocument.AFTER,
            )
        else:
            conversation = db.conversations.find_one_and_update(
                key, {"$setOnInsert": {"member_ids": members, "created_at": now, "last_message_at": now}},
                upsert=True, return_document=ReturnDocument.AFTER,
            )
    except DuplicateKeyError:
        conversation = db.conversations.find_one(key)
        if conversation is None:
            raise
    unread = db.chat_messages.count_documents({"conversation_id": str(conversation["_id"]), "unread_by": farmer.user_id})
    return conversation_response(conversation, farmer.user_id, unread)


@router.post("/group")
def create_group_conversation(data: GroupConversationCreate, farmer: Farmer):
    if not all(ObjectId.is_valid(member_id) for member_id in data.participant_ids):
        raise HTTPException(status_code=422, detail="One or more selected farmers are unavailable.")
    member_ids = sorted({farmer.user_id, *(str(ObjectId(value)) for value in data.participant_ids)})
    if len(member_ids) < 2:
        raise HTTPException(status_code=422, detail="Add at least one farmer to the group.")
    accounts = farmer_accounts(member_ids)
    if len(accounts) != len(member_ids):
        raise HTTPException(status_code=422, detail="One or more selected farmers are unavailable.")
    enforce_blocks(accounts)
    now = datetime.now(timezone.utc)
    inserted = db.conversations.insert_one({"kind": "group", "name": data.name, "member_ids": member_ids, "created_by": farmer.user_id, "created_at": now, "last_message_at": now})
    return conversation_response(db.conversations.find_one({"_id": inserted.inserted_id}), farmer.user_id)


@router.get("/{conversation_id}/messages")
def get_messages(conversation_id: str, farmer: Farmer, before: str | None = Query(default=None), mark_read: bool = True):
    conversation = require_member(conversation_id, farmer.user_id)
    query = {"conversation_id": str(conversation["_id"])}
    if before is not None:
        cursor = db.chat_messages.find_one({**query, "_id": oid(before, "Message not found")}, {"created_at": 1})
        if not cursor:
            raise HTTPException(status_code=404, detail="Message not found")
        query["$or"] = [
            {"created_at": {"$lt": cursor["created_at"]}},
            {"created_at": cursor["created_at"], "_id": {"$lt": cursor["_id"]}},
        ]
    messages = list(db.chat_messages.find(query, MESSAGE_PROJECTION).sort([("created_at", -1), ("_id", -1)]).limit(PAGE_SIZE + 1))
    page = messages[:PAGE_SIZE]
    unread = [message["_id"] for message in page if farmer.user_id in message.get("unread_by", ())]
    response = {
        "messages": [message_response(message) for message in reversed(page)], "has_more": len(messages) > PAGE_SIZE,
        "member_count": len(conversation["member_ids"]), "unread_count": 0,
    }
    # The app asks every few seconds, so write only when there is something to mark.
    if mark_read and unread:
        db.chat_messages.update_many(
            {"_id": {"$in": unread}, "unread_by": farmer.user_id},
            {"$pull": {"unread_by": farmer.user_id}},
        )
    if not mark_read or response["has_more"]:
        response["unread_count"] = db.chat_messages.count_documents(
            {"conversation_id": str(conversation["_id"]), "unread_by": farmer.user_id},
        )
    return response


def message_response(message: dict) -> dict:
    media = message.get("media")
    if media:
        media = {"mime_type": media["mime_type"], "file_name": media.get("file_name"),
                 "url": media_url("chat", message["_id"])}
    return {"id": str(message["_id"]), "sender_id": message["sender_id"], "sender_name": message["sender_name"], "text": message.get("text"), "media": media, "location": message.get("location"), "created_at": message["created_at"]}


@router.post("/{conversation_id}/leave", status_code=204)
def leave_conversation(conversation_id: str, farmer: Farmer):
    query = {"_id": oid(conversation_id), "member_ids": farmer.user_id}

    def leave(session):
        conversation = db.conversations.find_one(query, {"kind": 1}, session=session)
        if not conversation:
            raise HTTPException(404, "Conversation not found")
        if conversation["kind"] != "group":
            raise HTTPException(422, "Only group conversations can be left.")
        db.conversations.update_one(query, {"$pull": {"member_ids": farmer.user_id}}, session=session)
        db.chat_messages.update_many(
            {"conversation_id": str(conversation["_id"]), "unread_by": farmer.user_id},
            {"$pull": {"unread_by": farmer.user_id}}, session=session,
        )

    run_transaction(leave)
    return Response(status_code=204)


@router.post("/{conversation_id}/messages")
def send_message(conversation_id: str, data: MessageCreate, farmer: Farmer):
    conversation = require_member(conversation_id, farmer.user_id)
    conversation_id = str(conversation["_id"])
    if conversation["kind"] == "direct":
        accounts = farmer_accounts(conversation["member_ids"])
        if len(accounts) != len(conversation["member_ids"]):
            raise HTTPException(status_code=404, detail="Farmer not found")
        enforce_blocks(accounts)
        account = accounts[farmer.user_id]
    else:
        account = db.users_collection.find_one({"_id": ObjectId(farmer.user_id)})

    identity = {"conversation_id": conversation_id, "sender_id": farmer.user_id}
    if data.client_id is not None:
        identity["client_id"] = data.client_id
        existing = db.chat_messages.find_one(identity, MESSAGE_PROJECTION)
        if existing:
            return message_response(existing)

    media = None
    if data.media:
        photo = normalize_image(data.media.data)
        media = {
            "data": base64.b64encode(photo).decode("ascii"), "mime_type": "image/jpeg",
            "file_name": data.media.file_name,
        }
    document = {
        **identity, "sender_name": account.get("name", "Farmer"), "text": data.text, "media": media,
        "location": data.location.model_dump() if data.location else None,
    }
    preview = data.text or ("📍 Location shared" if data.location else "📷 Photo")

    def insert_and_set_preview(session):
        current = db.conversations.find_one(
            {"_id": conversation["_id"], "member_ids": farmer.user_id}, session=session,
        )
        if not current:
            raise HTTPException(404, "Conversation not found")
        now = datetime.now(timezone.utc)
        if previous := current.get("last_message_at"):
            now = max(now, previous + timedelta(milliseconds=1))
        document.update(created_at=now, unread_by=[member for member in current["member_ids"] if member != farmer.user_id])
        inserted = db.chat_messages.insert_one(document, session=session)
        db.conversations.update_one(
            {"_id": conversation["_id"]},
            {"$set": {"last_message": preview, "last_message_at": now, "last_message_id": inserted.inserted_id}},
            session=session,
        )

    try:
        run_transaction(insert_and_set_preview)
    except DuplicateKeyError:
        existing = db.chat_messages.find_one(identity, MESSAGE_PROJECTION)
        if existing is None:
            raise
        return message_response(existing)
    return message_response(document)
