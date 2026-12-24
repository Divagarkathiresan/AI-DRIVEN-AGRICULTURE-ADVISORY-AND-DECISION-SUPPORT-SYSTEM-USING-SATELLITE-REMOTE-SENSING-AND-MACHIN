import os
from pathlib import Path
from bson.codec_options import CodecOptions
from dotenv import dotenv_values, load_dotenv
from pymongo import MongoClient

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

client = None
users_collection = None 
predictions_collection = None
otp_collection = None
farms_collection = None
satellite_reports_collection = None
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

def connect():
    global client, users_collection, predictions_collection, otp_collection, farms_collection, satellite_reports_collection, irrigation_reports_collection, market_prices_collection, carbon_reports_collection
    global crop_listings, buyer_orders, order_notifications, equipment_listings, conversations, chat_messages, farmer_connections
    client = MongoClient(MONGODB_URI)
    db = client[DATABASE_NAME]
    users_collection = db["users"]
    predictions_collection = db["predictions"]
    otp_collection = db["otp_collection"]
    farms_collection = db["farms"]
    satellite_reports_collection = db["satellite_reports"]
    irrigation_reports_collection = db["irrigation_reports"]
    market_prices_collection = db["market_prices"]
    carbon_reports_collection = db["carbon_reports"]
    carbon_reports_collection.create_index("farm_id", unique=True)
    utc = CodecOptions(tz_aware=True)
    crop_listings = db.get_collection("crop_listings", codec_options=utc)
    buyer_orders = db.get_collection("buyer_orders", codec_options=utc)
    order_notifications = db.get_collection("order_notifications", codec_options=utc)
    equipment_listings = db.get_collection("equipment_listings", codec_options=utc)
    conversations = db.get_collection("conversations", codec_options=utc)
    chat_messages = db.get_collection("chat_messages", codec_options=utc)
    farmer_connections = db.get_collection("farmer_connections", codec_options=utc)
    users_collection.create_index([("phone", 1), ("_id", 1)])
    crop_listings.create_index([("removed", 1), ("available", 1), ("created_at", -1), ("_id", -1)])
    crop_listings.create_index([("farmer_id", 1), ("created_at", -1)])
    equipment_listings.create_index([("farmer_id", 1), ("active", 1), ("created_at", -1)])
    buyer_orders.create_index([("buyer_id", 1), ("request_id", 1)], unique=True)
    buyer_orders.create_index([("buyer_id", 1), ("created_at", -1)])
    buyer_orders.create_index([("farmer_id", 1), ("created_at", -1)])
    order_notifications.create_index([("recipient_id", 1), ("created_at", -1)])
    conversations.create_index("direct_key", unique=True, partialFilterExpression={"kind": "direct"})
    conversations.create_index([("member_ids", 1), ("last_message_at", -1)])
    chat_messages.create_index([("conversation_id", 1), ("created_at", 1)])
    chat_messages.create_index([("unread_by", 1), ("created_at", -1)])
    otp_collection.create_index("expires_at", expireAfterSeconds=0)
