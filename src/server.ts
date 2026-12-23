import "dotenv/config";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { createApp } from "./create-app.js";
import { createAuth } from "./auth.js";
import { connectDB, getDB } from "./config/db.js";

const PORT = process.env.PORT || 5000;

// The database connection and Better Auth instance are created once per
// process (or per warm serverless instance) and shared by every request.
let ready: Promise<Express> | null = null;

function getApiApp(): Promise<Express> {
  if (!ready) {
    ready = (async () => {
      await connectDB();
      const database = getDB();
      return createApp(createAuth(database), database);
    })();
    // Let a later request retry after a transient failure (e.g. Atlas timeout).
    ready.catch((error) => {
      console.error("Server startup failed:", error);
      ready = null;
    });
  }
  return ready;
}

// Exported synchronously so hosts such as Vercel can mount it directly;
// requests wait for the one-time startup above before reaching the API.
const app = express();
app.disable("x-powered-by");
app.use(async (request: Request, response: Response, next: NextFunction) => {
  let apiApp: Express;
  try {
    apiApp = await getApiApp();
  } catch {
    response.status(503).json({ success: false, message: "Service is starting up or the database is unavailable. Please try again." });
    return;
  }
  apiApp(request, response, next);
});

export default app;

// Vercel runs the exported app itself; everywhere else, start a listener.
if (!process.env.VERCEL) {
  getApiApp()
    .then(() => {
      app.listen(PORT, () => {
        console.log(`CaterPro server running on port ${PORT}`);
      });
    })
    .catch(() => process.exit(1));
}
