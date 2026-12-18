import "dotenv/config";
import { createApp } from "./app.js";
import { createAuth } from "./auth.js";
import { connectDB, getDB } from "./config/db.js";

const PORT = process.env.PORT || 5000;

async function startServer() {
  try {
    await connectDB();
    const auth = createAuth(getDB());
    const app = createApp(auth, getDB());

    app.listen(PORT, () => {
      console.log(`CaterPro server running on port ${PORT}`);
    });
  } catch (error) {
    console.error("Server startup failed:", error);
    process.exit(1);
  }
}

startServer();
