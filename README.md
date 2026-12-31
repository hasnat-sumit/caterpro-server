# CaterPro API

Express 5 + TypeScript + MongoDB API for **CaterPro**, a catering service management platform. Authentication and role authorization are provided by **Better Auth** with JWT/JWKS verification.

## Live API

**https://caterpro-server-two.vercel.app** (health check: https://caterpro-server-two.vercel.app/api/health)

Client: https://caterpro-client-omega.vercel.app · Client repository: https://github.com/hasnat-sumit/caterpro-client

## Implemented areas

- Better Auth email/password and optional Google sign-in, JWT/JWKS verification, and database-backed role authorization (`admin`, `catering_manager`, `customer`).
- Public catalog: categories, packages, package details, testimonials/reviews, and package search/filtering.
- Customer bookings: create booking requests, list/detail, cancel, pay via Stripe Checkout in advance (once confirmed) or after the event, and submit post-event reviews.
- Customer profile: read/update phone, address, and name.
- Manager dashboard: booking summaries, booking workflow (confirm/reject/prepare/in-progress/complete), package and menu management, business profile, payments.
- Admin: customer/manager directories, role management, categories, packages (create on behalf of a manager with `POST /api/admin/packages`, edit, publish/hide, delete), bookings search/filter, approving/rejecting booking requests and moving them through the same workflow as managers (`PATCH /api/admin/bookings/:id/status`), API-level cancellation with automatic Stripe refund of advance payments, platform summaries, transaction history.
- Payments: hosted Stripe Checkout Session creation, signed webhook and return-URL verification, Refunded status from Stripe `charge.refunded` events; customer, manager, and admin transaction histories. Payment endpoints return `503` until Stripe credentials are configured.
- Notifications: in-app notifications for booking/payment events, list, mark read, mark all read. When SMTP is configured, each notification is also emailed (booking submitted, booking confirmed with quotation ready, every status change, payment completed, refunds).
- Wishlist: customers save favourite packages and see them later in their dashboard (`/api/customer/wishlist`). Hidden or removed packages drop out automatically.
- PDF quotations: once a manager confirms a booking, the customer can download the approved quotation as a PDF (`GET /api/customer/bookings/:id/quotation.pdf`). It is built with a small built-in PDF writer, with no font files or PDF library needed.
- Assistant: optional Gemini-powered package assistant grounded in live catalog data; falls back to catalog-based recommendations when `GEMINI_API_KEY`/`GEMINI_MODEL` are not set.
- Hardening: multi-origin CORS with credentials, production `HttpOnly; Secure; SameSite=None` cookies, JSON 404 handler, and centralized error handler.

## npm packages

- **Runtime:** `express` 5, `better-auth`, `mongodb`, `cors`, `dotenv`, `jose`, `stripe`, `nodemailer`
- **Dev/build:** `typescript`, `tsx`, `@types/express`, `@types/cors`, `@types/node`, `@types/nodemailer`

## Environment variables

Create a `.env` file in this folder with these variables:

| Variable | Purpose |
| --- | --- |
| `PORT` | API port (default `5000`) |
| `CLIENT_URL` | Allowed client origin(s); comma-separated supported, e.g. `http://localhost:3000` |
| `MONGODB_URI`, `DATABASE_NAME` | MongoDB connection string and database name |
| `BETTER_AUTH_SECRET` | Strong random secret (e.g. `npx auth secret`) |
| `BETTER_AUTH_URL` | Public origin that serves `/api/auth`. Locally the API (`http://localhost:5000`); in production the **client** origin, which proxies `/api/auth/*` to this API so session cookies are first-party. Also the JWT issuer/audience |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Optional Google OAuth (disabled when either is missing) |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Stripe Checkout and webhook signature verification credentials |
| `API_PUBLIC_URL` | Public API origin used for Stripe redirect/cancel URLs and to load the JWT signing keys (JWKS); must be reachable by the browser and by the API itself |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Gemini assistant configuration (e.g. `gemini-3.5-flash`). Both are required for AI answers; otherwise, or if Gemini is unavailable, the assistant answers from the catalog |
| `GEMINI_FALLBACK_MODEL` | Optional backup model tried once when the main model is busy, rate-limited, or retired (default `gemini-3.5-flash-lite`) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` | Optional email notifications. For Gmail use `smtp.gmail.com`, port `465`, your address and a 16-character [app password](https://myaccount.google.com/apppasswords). Leave empty to keep notifications in-app only |
| `EMAIL_FROM` | Optional sender, default `CaterPro <SMTP_USER>` |
| `SEED_PASSWORD` | Optional override for the demo password used by the seed script |

Keep `.env` out of version control. Integration features remain disabled until their server-side values are configured.

## Local development

```bash
npm install
# create .env with the variables listed above
npm run seed           # optional, idempotent demo data
npm run dev            # http://localhost:5000
```

Health check: `GET /api/health`.

### Seed script

`npm run seed` creates (or updates) demo data idempotently:

- Accounts: `admin@caterpro.com`, `manager@caterpro.com`, `manager2@caterpro.com`, `customer@caterpro.com`, `customer2@caterpro.com`
- 5 categories, 8 published packages with images/menu items (including two budget packages at BDT 320 and 450 per guest), 7 bookings across statuses, 3 paid transactions, and 3 reviews

All seeded accounts use `SEED_PASSWORD` (default `CaterPro@12345`). Override `SEED_PASSWORD` with a strong value and change/remove demo accounts before using seeded data in public production.

## API overview

- `GET /api/health`
- `/api/auth/*` — Better Auth endpoints (sign up/in, session, token, JWKS, Google OAuth when configured)
- `GET /api/packages`, `GET /api/packages/categories`, `GET /api/packages/testimonials`, `GET /api/packages/:packageId`
- `/api/customer/bookings` — create/list bookings, detail, cancel, review, `GET /:bookingId/quotation.pdf` (approved bookings only)
- `/api/customer/wishlist` — `GET` saved packages, `POST { packageId }`, `DELETE /:packageId`
- `GET/PATCH /api/customer/profile`
- `/api/manager/dashboard`, `/api/manager/bookings`, `/api/manager/packages`, `/api/manager/profile`
- `/api/notifications` — list, mark read, mark all read
- `/api/payments` — Stripe Checkout Session creation, success/cancel redirects, and webhook
- `POST /api/assistant` — Gemini/catalog-grounded assistant
- `/api/admin/*` — users/customers/managers, roles, categories, packages, bookings, summaries, transactions

Authenticated routes require `Authorization: Bearer <token>` issued by the Better Auth JWT plugin.

## Checks

```bash
npm run build
```

## Deployment

Deploy to Vercel, Render, Railway, or any Node host with MongoDB Atlas.

**Vercel:** import the repository with the Express framework preset; no `vercel.json` is needed. `src/server.ts` is the entry file: it default-exports the app, which connects to MongoDB on the first request and reuses the connection while the instance is warm (it only calls `listen()` outside Vercel). In MongoDB Atlas → Network Access, allow `0.0.0.0/0`, because Vercel functions have no fixed IP addresses.

**Other hosts:** build with `npm install && npm run build`, start with `npm start`.

For every host:

- Set `NODE_ENV=production`, `CLIENT_URL=https://<client-domain>`, `BETTER_AUTH_URL=https://<client-domain>` (the client proxies `/api/auth`), `API_PUBLIC_URL=https://<api-domain>` (used for Stripe redirects and to load the JWT signing keys), Atlas `MONGODB_URI`, `DATABASE_NAME`, and `BETTER_AUTH_SECRET`
- Optionally add Google OAuth, Stripe, and Gemini credentials
- Run `npm run seed` only if you want demo data (with a custom `SEED_PASSWORD`)
- Add the live API URL and client URL to the READMEs
