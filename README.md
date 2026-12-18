# Smart Agriculture Advisory and Decision Support

The Lifecycle Management Portal combines farm records, crop recommendations, satellite irrigation reports, disease prediction, market price forecasts, and carbon-credit estimates. Its **Supply Chain Management** section lets farmers publish crop listings, manage available stock, fulfill orders, and review sales. The **Buyer Portal** lets buyers search and sort the marketplace, review crop and farmer details, place and track orders, cancel pending purchases, and update their profiles.

## Local setup

Use Python 3.12, Node.js 20.19.4 or later (the frontend pins a Node 22 version in `.nvmrc`), and MongoDB Atlas or a replica set. Order and inventory changes require MongoDB transactions. For a local development replica set, start MongoDB in one terminal and initialize it once from another.

```bash
mkdir -p ./mongo-data
mongod --dbpath ./mongo-data --replSet agriculture --bind_ip localhost --port 27018
```

```bash
mongosh --port 27018 --eval 'rs.initiate({_id:"agriculture",members:[{_id:0,host:"localhost:27018"}]})'
```

Set the following in your local `backend/.env`. Use a long random JWT signing secret and your Fast2SMS key.

```dotenv
MONGODB_URI=mongodb://localhost:27018/?replicaSet=agriculture
DATABASE_NAME=smart_agriculture
JWT_SECRET_KEY=replace-with-a-long-random-secret
FAST2SMS_API_KEY=replace-with-your-sms-provider-key
```

Start the API from the repository root.

```bash
cd backend
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt earthengine-api geemap
python -m uvicorn app.main:app --host 0.0.0.0 --port 8000
```

Start the Expo web client in another terminal. The web client defaults to `http://127.0.0.1:8000`. Set `EXPO_PUBLIC_API_BASE_URL` before starting Expo when the API uses a different host or port.

```bash
cd frontend
nvm use
npm ci
npx expo start --web
```

For Android, use `npx expo run:android` with the Android SDK configured. The map requires `GOOGLE_MAPS_API_KEY` at build time, restricted to the configured Android application and signing certificate. Use `npx expo start --dev-client --lan` with the native development client.

Satellite reports use the existing Google Earth Engine setup in `backend/satellite/config.py`. Run the existing disease service from `diseases_detection_ai` with `python -m uvicorn main:app --host 127.0.0.1 --port 8001` in its own environment. See [Disease detection setup](diseases_detection_ai/README.md).

### Local test login without SMS

In a local development database, start the backend with the test-login option enabled and bind it to loopback.

```bash
cd backend
ENABLE_LOCAL_TEST_LOGIN=1 python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Open the Expo web app on `localhost` or `127.0.0.1`. On **Login**, select the role below, enter the 10-digit number, and tap **Send OTP**. The backend creates the test account on first use and the app automatically verifies code `123456`.

| Role | Test number |
| --- | --- |
| Farmer | `+91 1234567890` |
| Buyer | `+91 1234567891` |

You can also set `ENABLE_LOCAL_TEST_LOGIN=1` in `backend/.env.local`, then restart the backend. Git ignores this file. These accounts work without a Fast2SMS key or a frontend flag. Keep the option disabled on deployed servers.

The backend creates each test account in MongoDB’s `users` collection with the selected role. If a role-matching local account already uses one of the test numbers, local test login reuses it and preserves its farms and profile. This applies only while loopback-only local test login is enabled. To test orders and stock updates, use a local MongoDB replica set or MongoDB Atlas.

If your development launcher exports a different MongoDB URI or database name, set `LOCAL_USE_ENV_DATABASE=1` in `backend/.env.local` to use the MongoDB settings in `backend/.env`.

## Architecture and authentication

Expo Router reuses the existing screens, cards, inputs, Zustand auth state, and React Query. The authenticated API client sends the existing JWT bearer token to FastAPI. FastAPI resolves the user and role from MongoDB on protected requests and checks resource ownership before writes and private reads.

Choose **Farmer** or **Buyer** on Login or Register. `POST /auth/send-otp` accepts a phone and role, plus a name for registration. `POST /auth/verify-otp` verifies the one-use code and returns the access token, user ID, name, and stored role. New accounts are created only after phone verification. Each verified phone has one role. Existing accounts without a role are farmers and keep their user IDs and farm records. Buyer profile editing covers name and location. The verified phone and account role stay fixed.

| Path | Purpose |
| --- | --- |
| `backend/app/auth.py`, `auth_routes.py` | JWT, role checks, OTP and buyer profile |
| `backend/app/supply_chain.py`, `supply_chain_schemas.py` | Listing validation, marketplace, inventory and orders |
| `backend/app/database/connection.py` | Existing MongoDB connection and collection indexes |
| `frontend/src/app/` and `frontend/src/screens/` | Role-based routing, farmer dashboard section and Buyer Portal |
| `frontend/src/components/supply-chain/`, `frontend/src/services/api/supplyChain.ts` | Shared order UI and typed API calls |
| `backend/tests/test_supply_chain.py` | API integration tests against MongoDB |

### API endpoints

| Method and path | Access and behavior |
| --- | --- |
| `POST /auth/send-otp`, `POST /auth/verify-otp` | Request and verify a phone code |
| `GET /auth/me` | Read the signed-in account profile |
| `GET /buyer/profile`, `PATCH /buyer/profile` | Buyer’s own profile |
| `GET /supply-chain/listings`, `POST /supply-chain/listings` | Farmer lists their own listings or creates one |
| `PUT /supply-chain/listings/{id}`, `DELETE /supply-chain/listings/{id}` | Owner edits stock and availability, or removes listing |
| `GET /supply-chain/marketplace` | Buyer-only search by crop or variety, quality, location and price range. Sort by date, crop, price, quality or location |
| `GET /supply-chain/marketplace/{id}` | Buyer-only crop detail, image and farmer information |
| `GET /supply-chain/orders?history=true` | Buyer purchases or farmer sales. The default returns active orders |
| `POST /supply-chain/orders` | Buyer places an order with quantity, delivery address, expected price and unit, and a retry-safe request ID |
| `GET /supply-chain/notifications` | Buyer or farmer lists private order notifications |
| `PATCH /supply-chain/notifications/read` | Buyer or farmer marks their order notifications as read |
| `DELETE /supply-chain/notifications` | Buyer or farmer permanently clears their own order notifications |
| `PATCH /supply-chain/orders/{id}/status` | Buyer or farmer updates their order within the permitted transitions |

List endpoints accept `page` starting at 1 and return `items` and `has_more`. Send the listing’s current `version` when editing. A stale revision returns HTTP 409. Crop photos may be JPEG, PNG or WebP up to 2 MB and 12 megapixels. Send the photo as base64 in the listing’s `image` field. The API stores a resized JPEG and serves it as a data URI in marketplace detail.

### MongoDB collections

| Collection | Main fields |
| --- | --- |
| `users` | Existing `_id`, `uid`, `phone`, `name`, timestamps, plus `role` and optional buyer `location` |
| `crop_listings` | `_id`, `farmer_id` referencing `users._id`, crop name, variety, description, quality, unit, location, JPEG image, `stock`, `reserved`, `price_minor`, `available`, `removed`, timestamps and `version` |
| `buyer_orders` | `_id`, `listing_id`, `buyer_id`, `farmer_id`, crop and contact snapshots, delivery address, `quantity_units`, `price_minor`, `total_minor`, `status`, `history`, timestamps, and `request_id` unique per buyer |
| `order_notifications` | Recipient-specific order placement and status-update notifications, including read state and timestamp |

References use string forms of MongoDB ObjectIds. Quantities use thousandths of the listed unit and money uses integer paise. The API calculates totals from the listing price and stores the order-time price and total.

### Order lifecycle

- **Pending → Accepted → Processing → Completed.** The farmer advances these stages. Placement reserves stock immediately, and completion consumes the reservation.
- **Pending → Rejected** by the farmer or **Pending → Cancelled** by the buyer. Both restore reserved stock exactly once.
- MongoDB transactions keep the order and inventory in sync during concurrent purchases and status updates. Removing a listing hides it from the marketplace while preserving existing orders.

## Testing

With the backend environment active and the replica set running, execute from the repository root. Tests create and clean up an isolated database and stub SMS delivery.

```bash
python -m pip install pytest httpx
SUPPLY_TEST_MONGODB_URI='mongodb://localhost:27018/?replicaSet=agriculture' \
  PYTHONPATH=backend python -m pytest -q backend/tests/test_supply_chain.py test_predict_mapping.py

cd frontend
npx tsc --noEmit --types expo/types
npx expo export --platform web
```

### Verified test results

| Check | Result |
| --- | --- |
| Backend integration and regression tests | **7 passed** on a local MongoDB replica set. Coverage includes test login, the original farmer profile and farm records, permissions, listing validation, order transitions, and concurrent stock updates. |
| Farmer and buyer browser auto-login | **Both passed.** Each test number opened the correct portal without sending SMS or opening the OTP screen. |
| Frontend TypeScript and Expo web export | **Both passed.** |

For a UI smoke test, sign in as a farmer and publish a listing with a real crop image. In a separate browser session, register a buyer with a different verified phone, filter for the crop, and place an order. Accept, process, and complete it as the farmer, then check both histories. Cancel a second order while pending and verify stock returns to the listing. Orders track fulfillment and have no payment processing.




cd frontend
npm start

cd backend
ENABLE_LOCAL_TEST_LOGIN=1 python3 run.py

cd disease_detection_ai
source disease_detection_ai/bin/activate
