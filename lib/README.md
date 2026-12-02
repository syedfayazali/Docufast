# Server code map (print.docufastindia.com)

Every API route in `pages/api/` is thin: it uses the `api()` wrapper and calls a module below.

## Foundations
| File | What it does |
|---|---|
| `settings.js` | Every environment variable, in one place. Nothing else reads `process.env`. |
| `api.js` | Wrapper for all routes: allowed methods, sign-in (`auth: 'owner' \| 'shop'`), no caching, clean JSON errors. Throw `fail(400, 'message')` for a user-facing error. |
| `database/` | One connection pool and the migrations. |
| `database/migrations/` | Numbered database changes. **To change the database, add a new file** (`002_….js`) and list it in `index.js`. Never edit one that has gone live. |
| `core/db.js` | `query(sql, params)`: use this for every query. |
| `core/rateLimit.js` | Rate limits shared by all servers; caller IP. |
| `core/secrets.js` | PIN / password / code hashing. |
| `auth.js`, `staff.js` | Owner and rider sessions; shop staff sign-in (PIN, desktop app session, shop key). |

## Business modules
| Folder | What it covers |
|---|---|
| `orders/jobs.js` | Print orders: create, pay, refund, delete, history, clean-up. |
| `orders/counter.js` | Pay at counter and handing orders over. |
| `orders/appOrders.js` | Orders from the DocuFast app (lists and the live card). |
| `printing/queue.js` | What the shop PC prints next; failures, retries, reprints. |
| `printing/printers.js` | Shop PCs and printers: registration, heartbeats, one key per computer. |
| `shops/shops.js` | Shops: create, find, prices, file retention, keys, delete. |
| `shops/staffPin.js` | Shop code + PIN sign-in with lock-out. |
| `shops/profile.js` | Shop name and logo. |
| `shops/stats.js` | Shop portal numbers (today, insights). |
| `shops/listing.js` | "Print near you": public shop pages, location, hours, photos. |
| `ledger/rules.js` | **Every money rule** (gateway fee, commission + cap, counter commission, rider share), as JS and SQL. |
| `ledger/payouts.js` | What DocuFast owes each shop; recording payouts. |
| `delivery/deliveries.js` | Home delivery orders and what the customer sees. |
| `delivery/riders.js` | Riders: sign-in, duty, offers, pick up, deliver with the code, earnings. |
| `reviews/reviews.js` | Shop reviews (once per customer per shop) and private order ratings. |
| `accounts/accounts.js` | Business accounts (print now, pay later). |
| `catalog/services.js`, `catalog/coupons.js` | Document services and print tools; coupons. |
| `subscriptions/plans.js` | Shop software plans, trials, Razorpay subscriptions, sign-up. |
| `identity/appUsers.js` | Email-code sign-in, sessions, which emails can open which shop. |
| `owner/owner.js` | Owner password, dashboard numbers, reports, leads, free accounts. |

Smaller helpers: `pricing.js` (print prices), `quote.js` (order totals), `nearby.js` (distance, delivery fee, open-now), `plans.js` (plan list),
`razorpay.js`, `billing.js`, `wake.js` (live updates), `mail.js`, `privateBlob.js` (file storage), `pagecount.js`, `mask.js`, `baseUrl.js`.

## Tests
- `npm test`: unit tests (prices, money rules, nearby, collage). No database needed.
- `npm run test:api`: starts the app on a throwaway database and runs every flow end to end (order → pay → print, counter, delivery with a rider, reviews, payouts, settings, sign-in on every page) plus a sweep of how every route answers. Needs a Postgres server: `TEST_PG=postgresql://user@host:port`.
