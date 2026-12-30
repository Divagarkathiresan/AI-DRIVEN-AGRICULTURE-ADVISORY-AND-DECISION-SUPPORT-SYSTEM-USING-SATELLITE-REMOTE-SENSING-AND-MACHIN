# Smart Agriculture Advisory and Decision Support

An Expo app and FastAPI backend for farmers and crop buyers. Farmers keep farm records, get crop recommendations, irrigation advice from satellite and weather data, leaf disease checks, price forecasts and carbon estimates, chat with other farmers, lend equipment and sell crops. Buyers search the marketplace and place orders.

| Folder | Contents |
| --- | --- |
| `frontend/` | Expo app for Android, iOS and web. See [frontend/README.md](frontend/README.md) |
| `backend/` | FastAPI API, MongoDB access, irrigation and satellite code |
| `diseases_detection_ai/` | Private disease detection service, called only by the backend. See [its README](diseases_detection_ai/README.md) |
| `ml/` | Datasets, notebooks and training scripts for the crop and price models |

## Local setup

You need Python 3.12, Node.js (version in `frontend/.nvmrc`) and MongoDB as a replica set, because orders use transactions. MongoDB Atlas works too.

```bash
mkdir -p ./mongo-data
mongod --dbpath ./mongo-data --replSet agriculture --bind_ip localhost --port 27018
# once, in another terminal:
mongosh --port 27018 --eval 'rs.initiate({_id:"agriculture",members:[{_id:0,host:"localhost:27018"}]})'
```

Copy `backend/.env.example` to `backend/.env` and fill it in. Git ignores `.env` and `.env.local`. Never commit them.

```bash
cd backend
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python run.py
```

Price forecasts need price history. Run `python import_market_prices.py` once to load the dataset from `ml/datasets` into an empty collection.

The API listens on `http://127.0.0.1:8000`. It refuses to start without a JWT secret of at least 32 characters or a reachable MongoDB.

Start the app in another terminal.

```bash
cd frontend
npm ci
npm run web
```

Leaf disease checks need the disease service on port 8001. Follow [its README](diseases_detection_ai/README.md). Without it, the app says disease detection is unavailable and everything else works.

Satellite data needs a Google account with Earth Engine access. Run `earthengine authenticate` once and set `EE_PROJECT_ID` if you use another project. Without it, irrigation reports show satellite data and advice as unavailable.

### Test login without SMS

Set `ENABLE_LOCAL_TEST_LOGIN=1` in `backend/.env.local` and restart the backend. Open the web app on `localhost` and connect directly to the API without a forwarding proxy. Choose the role, enter the number and tap **Send OTP**. The code is `123456`.

| Role | Test number |
| --- | --- |
| Farmer | `+91 1234567890` |
| Farmer | `+91 1234567892` |
| Buyer | `+91 1234567891` |

If your shell already exports another MongoDB URI, set `LOCAL_USE_ENV_DATABASE=1` in `backend/.env.local` to use the one from `backend/.env`.

## Deployment

- Set `JWT_SECRET_KEY`, `MONGODB_URI`, `DATABASE_NAME`, `FAST2SMS_API_KEY`, `CORS_ALLOWED_ORIGINS` and `DISEASE_API_URL`. Leave `ENABLE_LOCAL_TEST_LOGIN` unset.
- Serve the API over HTTPS. App release builds need `EXPO_PUBLIC_API_BASE_URL` set to that address.
- Set Uvicorn's `FORWARDED_ALLOW_IPS` to the trusted proxy addresses. Configure the proxy to overwrite `X-Forwarded-For` with the actual client address so SMS limits use the right address. Apply request limits at the proxy too. The API accepts up to 15 MiB for equipment, 4 MiB for other JSON, and 10 MiB plus 64 KiB of multipart overhead for disease uploads. Set an SMS spending limit with the SMS provider.
- Keep the disease service on a private network. It has no login of its own.
- Deploy the backend and the app together when API responses change.
- Once per database: accounts created before January 2027 have an ID that can be turned back into the phone number. Replace `JWT_SECRET_KEY` first if it was ever exposed. Then follow the steps at the top of `backend/migrate_account_ids.py`. It only reports until you add `--apply`.

## How it works

**Accounts.** Phone numbers are verified by SMS code. Each number has one role, farmer or buyer. Codes expire 10 minutes after sending. The API limits sends to five per phone and client address per hour, 15 per phone across addresses, and 30 per client address by default. The API reads the user and role from MongoDB on every protected request and checks ownership before private reads and writes. Logging out ends that session on the server. Farmers can hide themselves from other farmers in their profile.

**Crop recommendation.** Returns the model's own answer and its confidence.

**Irrigation.** Combines Sentinel-2 images, weather and the crop's stage. If a source is missing, the report says so and gives no advice. Report dates use India time and go at most 15 days ahead. Bulk requests cover at most 31 days and share weather and satellite calls between dates. A report made before its date has ended is marked as a forecast and is replaced once observed weather is available.

**Price forecast.** Covers tomato, potato and pepper for Coimbatore district as a whole. The forecast is the mean of the last 7 days, which beat the previous XGBoost model on a 12-month holdout. Each answer includes its date, its typical error and whether the data is out of date.

**Disease detection.** Answers only above 70% confidence. It was trained on single leaves on plain backgrounds and was right about 1 time in 4 on field photos, so every answer says to confirm with an agriculture officer.

**Orders.** Pending → Accepted → Processing → Completed. Placing an order reserves stock, and rejecting or cancelling returns it. While stock is reserved, the crop, variety, quality and unit of a listing cannot change. Farmers can cancel accepted and processing orders. There is no payment processing.

**Equipment.** Available → Requested → Lent. A borrower asks, and the owner approves or declines. A late loan stays lent and is marked overdue until the owner records its return. Returned equipment becomes expired if its listing has ended and available if time remains.

**Photos.** Chat and equipment photos use signed links that expire after one to two hours. Equipment lists return 50 items per page.

With the backend running locally, the full endpoint list is at `http://127.0.0.1:8000/docs`.

### MongoDB collections

| Collection | Main fields |
| --- | --- |
| `users` | Existing `_id`, `uid`, `phone`, `name`, timestamps, plus `role` and optional buyer `location` |
| `crop_listings` | `_id`, `farmer_id` referencing `users._id`, crop name, variety, description, quality, unit, location, JPEG image, `stock`, `reserved`, `price_minor`, `available`, `removed`, timestamps and `version` |
| `buyer_orders` | `_id`, `listing_id`, `buyer_id`, `farmer_id`, crop and contact snapshots, delivery address, `quantity_units`, `price_minor`, `total_minor`, `status`, `history`, timestamps, and `request_id` unique per buyer |
| `farms`, `irrigation_reports`, `carbon_reports` | Farm records and their stored reports and estimates |
| `order_notifications` | Recipient-specific order placement and status-update notifications, including read state and timestamp |

References use string forms of MongoDB ObjectIds. Quantities use thousandths of the listed unit and money uses integer paise. The API calculates totals from the listing price and stores the order-time price and total.

## Checks

The backend tests create and delete their own databases and never contact outside services.

```bash
# backend, from the repository root
python -m pip install -r backend/requirements-dev.txt
SUPPLY_TEST_MONGODB_URI='mongodb://localhost:27018/?replicaSet=agriculture' \
  PYTHONPATH=backend python -m pytest -q backend/tests

# disease service, in its own environment
cd diseases_detection_ai
python -m pip install -r requirements-dev.txt
python -m pytest -q

# app
cd frontend
npm run typecheck && npm run lint && npm test
```

GitHub Actions runs the same checks on every pull request.
