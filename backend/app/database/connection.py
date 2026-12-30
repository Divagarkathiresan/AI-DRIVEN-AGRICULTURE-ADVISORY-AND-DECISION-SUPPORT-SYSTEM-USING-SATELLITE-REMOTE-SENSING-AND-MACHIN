import logging
import os
from pathlib import Path
from bson.codec_options import CodecOptions
from dotenv import dotenv_values, load_dotenv
from pymongo import MongoClient
from pymongo.errors import PyMongoError

backend_dir = Path(__file__).resolve().parents[2]
load_dotenv(backend_dir / ".env.local")
load_dotenv(backend_dir / ".env")

MONGODB_URI = os.getenv("MONGODB_URI")
DATABASE_NAME = os.getenv("DATABASE_NAME")
if os.getenv("LOCAL_USE_ENV_DATABASE") == "1":
    # Let a local developer select the repository database over launcher defaults.
    file_settings = dotenv_values(backend_dir / ".env")
    MONGODB_URI = file_settings.get("MONGODB_URI") or MONGODB_URI
    DATABASE_NAME = file_settings.get("DATABASE_NAME") or DATABASE_NAME

logger = logging.getLogger(__name__)

FARM_REQUEST_INDEX = [("user_id", 1), ("idempotency_key", 1)]
IRRIGATION_DATE_INDEX = [("farm_id", 1), ("report_date", 1)]

client = None
users_collection = None
predictions_collection = None
otp_collection = None
farms_collection = None
otp_ip_limits = None
irrigation_reports_collection = None
market_prices_collection = None
carbon_reports_collection = None
crop_listings = None
buyer_orders = None
order_notifications = None
equipment_listings = None
conversations = None
chat_messages = None
farmer_connections = None

def connect(*, create_indexes=True):
    global client, users_collection, predictions_collection, otp_collection, farms_collection, otp_ip_limits, irrigation_reports_collection, market_prices_collection, carbon_reports_collection
    global crop_listings, buyer_orders, order_notifications, equipment_listings, conversations, chat_messages, farmer_connections
    if not MONGODB_URI or not DATABASE_NAME:
        raise RuntimeError("MONGODB_URI and DATABASE_NAME must be configured")
    mongo = MongoClient(MONGODB_URI, serverSelectionTimeoutMS=5000)
    try:
        mongo.admin.command("ping")
    except PyMongoError:
        mongo.close()
        raise
    client = mongo
    db = client[DATABASE_NAME]
    utc = CodecOptions(tz_aware=True)
    users_collection = db["users"]
    predictions_collection = db["predictions"]
    otp_collection = db.get_collection("otp_collection", codec_options=utc)
    otp_ip_limits = db.get_collection("otp_ip_limits", codec_options=utc)
    farms_collection = db["farms"]
    irrigation_reports_collection = db["irrigation_reports"]
    market_prices_collection = db["market_prices"]
    carbon_reports_collection = db["carbon_reports"]
    crop_listings = db.get_collection("crop_listings", codec_options=utc)
    buyer_orders = db.get_collection("buyer_orders", codec_options=utc)
    order_notifications = db.get_collection("order_notifications", codec_options=utc)
    equipment_listings = db.get_collection("equipment_listings", codec_options=utc)
    conversations = db.get_collection("conversations", codec_options=utc)
    chat_messages = db.get_collection("chat_messages", codec_options=utc)
    farmer_connections = db.get_collection("farmer_connections", codec_options=utc)
    if create_indexes:
        prepare_indexes()


def prepare_indexes():
    create_index(carbon_reports_collection, "farm_id", unique=True)
    irrigation_index = create_index(irrigation_reports_collection, IRRIGATION_DATE_INDEX, unique=True)
    if not irrigation_index:
        # Older deployments can have duplicate reports. Keep their documents;
        # enforce uniqueness for reports written by the current application.
        create_index(
            irrigation_reports_collection, IRRIGATION_DATE_INDEX, unique=True,
            name="irrigation_current_farm_date", partialFilterExpression={"current": True},
        )
    create_index(
        farms_collection, FARM_REQUEST_INDEX, unique=True,
        partialFilterExpression={"idempotency_key": {"$exists": True}},
    )
    create_index(users_collection, [("phone", 1), ("_id", 1)])
    create_index(farms_collection, "user_id")
    create_index(market_prices_collection, [("crop", 1), ("date", 1), ("modal_price", 1)])
    create_index(crop_listings, [("removed", 1), ("available", 1), ("created_at", -1), ("_id", -1)])
    create_index(crop_listings, [("farmer_id", 1), ("created_at", -1)])
    create_index(equipment_listings, [("farmer_id", 1), ("active", 1), ("created_at", -1)])
    create_index(buyer_orders, [("buyer_id", 1), ("request_id", 1)], unique=True)
    create_index(buyer_orders, [("buyer_id", 1), ("created_at", -1)])
    create_index(buyer_orders, [("farmer_id", 1), ("created_at", -1)])
    create_index(order_notifications, [("recipient_id", 1), ("created_at", -1)])
    create_index(order_notifications, [("recipient_id", 1), ("read", 1)])
    create_index(
        conversations, "direct_key", name="direct_conversation_key", unique=True,
        partialFilterExpression={"kind": "direct", "direct_key": {"$type": "string"}},
    )
    create_index(conversations, [("member_ids", 1), ("last_message_at", -1)])
    create_index(chat_messages, [("conversation_id", 1), ("created_at", 1)])
    create_index(chat_messages, [("unread_by", 1), ("conversation_id", 1)])
    create_index(chat_messages, [("conversation_id", 1), ("created_at", -1), ("_id", -1)])
    create_index(
        chat_messages, [("conversation_id", 1), ("sender_id", 1), ("client_id", 1)],
        unique=True, partialFilterExpression={"client_id": {"$exists": True}},
    )
    create_index(equipment_listings, [("status", 1), ("end_at", 1)])
    create_index(equipment_listings, "requested_by")
    create_index(equipment_listings, "lent_to")
    create_index(farmer_connections, "members")
    # The old TTL index can delete live rate-limit history if applied to the
    # challenge expiry. Move new challenges to a separate expiry field.
    create_index(otp_collection, "purge_at", expireAfterSeconds=0)
    create_index(otp_ip_limits, "purge_at", expireAfterSeconds=0)


def create_index(collection, keys, **options):
    try:
        return collection.create_index(keys, **options)
    except PyMongoError as error:
        logger.warning("Could not create index on %s (%s): %s", collection.name, keys, error)
        return None
