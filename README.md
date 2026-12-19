# CaterPro API

Express and TypeScript API for CaterPro, backed by MongoDB and Better Auth.

## Implemented areas

- Better Auth email/password and optional Google sign-in, JWT/JWKS, and database-backed role authorization.
- Public package catalog and package details with customer reviews.
- Customer booking requests, booking history, cancellation, and post-event review submission.
- Manager booking workflows, package management, dashboard summaries, and business profiles.
- Admin customer and manager management, role authorization, package and booking oversight, categories, and platform summaries.
- Hosted SSLCommerz payment initiation and callback validation, with customer, manager, and admin transaction histories.
- Optional Gemini-powered package assistant backed by published package records.

## Local development

1. Copy `.env.example` to `.env` and set a strong random `BETTER_AUTH_SECRET`.
2. Point `MONGODB_URI` at a local MongoDB server and set `DATABASE_NAME` to a development database.
3. Set `CLIENT_URL` to the client origin (normally `http://localhost:3000`).
4. Run `npm install`, then `npm run dev`.

Google sign-in, SSLCommerz checkout, and Gemini assistance remain unavailable until their server-side environment values are configured. For SSLCommerz callbacks, `API_PUBLIC_URL` must be a publicly reachable API origin when testing with the gateway. Keep `.env` out of version control.

## Checks

```bash
npm run build
```

The API health endpoint is `GET /api/health`.
