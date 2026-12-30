"""Replace account IDs that can be turned back into phone numbers.

Accounts created before this change used a plain hash of the phone number as their ID,
and other users can see IDs. Start the new API once so its indexes exist, back up the
database, stop the API, then run:

    python migrate_account_ids.py            # report only
    python migrate_account_ids.py --apply    # change the IDs

It is safe to run again. Affected users log in again afterwards. Phones with more than one
account are left alone, because login picks the account by ID: merge those by hand first.
"""

import sys
from collections import Counter
from hashlib import sha256

from bson import ObjectId

from app.auth_routes import account_id
from app.database import connection as db


TEMPORARY_INDEX = "migrate_account_ids"


def guessable_accounts():
    accounts = list(db.users_collection.find({"phone": {"$type": "string"}}, {"phone": 1}))
    uses = Counter(account["phone"] for account in accounts)
    guessable = [
        account for account in accounts
        if account["_id"] == ObjectId(sha256(account["phone"].encode()).digest()[:12])
    ]
    return (
        [account for account in guessable if uses[account["phone"]] == 1],
        [account for account in guessable if uses[account["phone"]] > 1],
    )


def replace_id(old: ObjectId, new: ObjectId, session):
    account = db.users_collection.find_one({"_id": old}, session=session)
    db.users_collection.delete_one({"_id": old}, session=session)
    db.users_collection.insert_one({**account, "_id": new}, session=session)

    before, after = str(old), str(new)
    for collection, field in (
        (db.farms_collection, "user_id"), (db.predictions_collection, "user_id"),
        (db.crop_listings, "farmer_id"), (db.equipment_listings, "farmer_id"),
        (db.equipment_listings, "requested_by"), (db.equipment_listings, "lent_to"),
        (db.buyer_orders, "farmer_id"), (db.buyer_orders, "buyer_id"),
        (db.order_notifications, "recipient_id"),
        (db.conversations, "created_by"), (db.chat_messages, "sender_id"),
    ):
        collection.update_many({field: before}, {"$set": {field: after}}, session=session)
    # The oldest farms store the owner as an ObjectId.
    db.farms_collection.update_many({"user_id": old}, {"$set": {"user_id": new}}, session=session)
    for collection, query, target, item, value, replacement in (
        (db.chat_messages, "unread_by", "unread_by.$[item]", "item", before, after),
        (db.users_collection, "blocked_users", "blocked_users.$[item]", "item", before, after),
        (db.users_collection, "blocked_users", "blocked_users.$[item]", "item", old, new),
        (db.otp_collection, "codes.test_account_id", "codes.$[item].test_account_id", "item.test_account_id", old, new),
    ):
        collection.update_many(
            {query: value}, {"$set": {target: replacement}}, array_filters=[{item: value}], session=session,
        )

    def renamed(members):
        return sorted(after if member == before else member for member in members)

    for chat in list(db.conversations.find({"member_ids": before}, session=session)):
        members = renamed(chat["member_ids"])
        update = {"member_ids": members}
        if chat.get("direct_key"):
            update["direct_key"] = ":".join(members)
        db.conversations.update_one({"_id": chat["_id"]}, {"$set": update}, session=session)
    for link in list(db.farmer_connections.find({"members": before}, session=session)):
        members = renamed(link["members"])
        sender = after if link["sender_id"] == before else link["sender_id"]
        db.farmer_connections.delete_one({"_id": link["_id"]}, session=session)
        db.farmer_connections.insert_one(
            {**link, "_id": ":".join(members), "members": members, "sender_id": sender}, session=session,
        )


def main(apply=False):
    accounts, duplicates = guessable_accounts()
    print(f"{len(accounts)} account(s) have an ID that reveals the phone number.")
    if duplicates:
        print(f"{len(duplicates)} more share a phone with another account and will not be changed:",
              ", ".join(str(account["_id"]) for account in duplicates))
    if not apply:
        if accounts:
            print("Nothing was changed. Back up the database, stop the API and add --apply to replace them.")
        return
    if not accounts:
        return
    # Each account searches these fields, and nothing else needs them indexed.
    unindexed = (
        (db.chat_messages, "sender_id"), (db.conversations, "created_by"),
        (db.users_collection, "blocked_users"), (db.predictions_collection, "user_id"),
    )
    try:
        for collection, field in unindexed:
            collection.create_index(field, name=TEMPORARY_INDEX)
        for account in accounts:
            with db.client.start_session() as session:
                session.with_transaction(
                    lambda session, account=account: replace_id(account["_id"], account_id(account["phone"]), session)
                )
    finally:
        for collection, _ in unindexed:
            if TEMPORARY_INDEX in collection.index_information():
                collection.drop_index(TEMPORARY_INDEX)
    print(f"Replaced {len(accounts)} ID(s).")


if __name__ == "__main__":
    db.connect(create_indexes=False)
    try:
        main(apply="--apply" in sys.argv[1:])
    finally:
        db.client.close()
