import express from "express";
import cors from "cors";
import { toNodeHandler } from "better-auth/node";
import type { Db } from "mongodb";
import type { createAuth } from "./auth.js";
import { createAuthMiddleware } from "./middleware/auth.js";
import { createAdminRouter } from "./routes/admin.routes.js";
import { createCatalogRouter } from "./routes/catalog.routes.js";
import { createCustomerBookingsRouter } from "./routes/customer-bookings.routes.js";
import { createManagerDashboardRouter } from "./routes/manager-dashboard.routes.js";
import { createManagerBookingsRouter } from "./routes/manager-bookings.routes.js";
import { createManagerPackagesRouter } from "./routes/manager-packages.routes.js";
import { createManagerProfileRouter } from "./routes/manager-profile.routes.js";
import { createNotificationsRouter } from "./routes/notifications.routes.js";
import { createCustomerProfileRouter } from "./routes/customer-profile.routes.js";
import { createPaymentRouter } from "./routes/payment.routes.js";
import { createAssistantRouter } from "./routes/assistant.routes.js";

type Auth = ReturnType<typeof createAuth>;

export function createApp(auth: Auth, database: Db) {
  const app = express();
  const clientUrl = process.env.CLIENT_URL || "http://localhost:3000";
  const authorization = createAuthMiddleware(database);

  app.use(
    cors({
      origin: clientUrl,
      credentials: true,
    }),
  );

  // Better Auth needs the unparsed request body, so mount it before express.json().
  app.all("/api/auth/*splat", toNodeHandler(auth));

  app.use(express.urlencoded({ extended: false }));
  app.use(express.json());

  app.use("/api/packages", createCatalogRouter(database));
  app.use("/api/customer/bookings", createCustomerBookingsRouter(database, authorization));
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

  return app;
}
