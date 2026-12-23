import express, { type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import { toNodeHandler } from "better-auth/node";
import type { Db } from "mongodb";
import { getClientOrigins, type createAuth } from "./auth.js";
import { createAuthMiddleware } from "./middleware/auth.js";
import { createAdminRouter } from "./routes/admin.routes.js";
import { createCatalogRouter } from "./routes/catalog.routes.js";
import { createCustomerBookingsRouter } from "./routes/customer-bookings.routes.js";
import { createManagerDashboardRouter } from "./routes/manager-dashboard.routes.js";
import { createManagerBookingsRouter } from "./routes/manager-bookings.routes.js";
import { createManagerPackagesRouter } from "./routes/manager-packages.routes.js";
import { createManagerProfileRouter } from "./routes/manager-profile.routes.js";
import { createNotificationsRouter } from "./routes/notifications.routes.js";
import { createCustomerWishlistRouter } from "./routes/customer-wishlist.routes.js";
import { createCustomerProfileRouter } from "./routes/customer-profile.routes.js";
import { createPaymentRouter } from "./routes/payment.routes.js";
import { createAssistantRouter } from "./routes/assistant.routes.js";

type Auth = ReturnType<typeof createAuth>;

export function createApp(auth: Auth, database: Db) {
  const app = express();
  const allowedOrigins = getClientOrigins();
  const authorization = createAuthMiddleware(database);

  app.use(
    cors({
      origin(origin, callback) {
        // Allow same-origin/server-to-server requests with no Origin header.
        if (!origin) {
          callback(null, true);
          return;
        }
        const normalized = origin.replace(/\/+$/, "");
        callback(null, allowedOrigins.includes(normalized));
      },
      credentials: true,
      // Lets the browser read the quotation PDF's file name.
      exposedHeaders: ["Content-Disposition"],
    }),
  );

  // Better Auth needs the unparsed request body, so mount it before express.json().
  app.all("/api/auth/*splat", toNodeHandler(auth));

  // Stripe webhook signature verification needs the raw request body.
  app.use("/api/payments/stripe/webhook", express.raw({ type: "application/json" }));

  app.use(express.urlencoded({ extended: false }));
  app.use(express.json());

  app.use("/api/packages", createCatalogRouter(database));
  app.use("/api/customer/bookings", createCustomerBookingsRouter(database, authorization));
  app.use("/api/customer/wishlist", createCustomerWishlistRouter(database, authorization));
  app.use("/api/customer/profile", createCustomerProfileRouter(database, authorization));
  app.use("/api/manager/dashboard", createManagerDashboardRouter(database, authorization));
  app.use("/api/manager/bookings", createManagerBookingsRouter(database, authorization));
  app.use("/api/manager/packages", createManagerPackagesRouter(database, authorization));
  app.use("/api/manager/profile", createManagerProfileRouter(database, authorization));
  app.use("/api/notifications", createNotificationsRouter(database, authorization));
  app.use("/api/payments", createPaymentRouter(database, authorization));
  app.use("/api/assistant", createAssistantRouter(database));
  app.use("/api/admin", createAdminRouter(database, authorization));

  app.get("/api/health", (_req, res) => {
    res.json({
      success: true,
      message: "CaterPro API is running",
    });
  });

  app.use("/api", (_request: Request, response: Response) => {
    response.status(404).json({ success: false, message: "API route not found" });
  });

  app.use((error: unknown, _request: Request, response: Response, next: NextFunction) => {
    if (response.headersSent) {
      next(error);
      return;
    }
    const rawStatus = typeof error === "object" && error !== null && "status" in error
      ? (error as { status?: unknown }).status
      : undefined;
    const status = typeof rawStatus === "number" && rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500;
    if (status >= 500) console.error("Unhandled API error:", error);
    response.status(status).json({
      success: false,
      message: status === 400 ? "Invalid request body" : status === 413 ? "Request body is too large" : "Internal server error",
    });
  });

  return app;
}
