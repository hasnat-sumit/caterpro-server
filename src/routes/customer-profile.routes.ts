import { Router } from "express";
import type { Db } from "mongodb";
import { userIdFilter } from "../db/userIds.js";
import type { AuthMiddleware } from "../middleware/auth.js";
import type { StoredAuthUser } from "../types/auth.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isWebUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function createCustomerProfileRouter(database: Db, authorization: AuthMiddleware) {
  const router = Router();
  const users = database.collection<StoredAuthUser>("user");
  const projection = {
    id: 1,
    _id: 1,
    name: 1,
    email: 1,
    image: 1,
    phone: 1,
    address: 1,
    createdAt: 1,
  };

  router.use(authorization.requireAuth, authorization.requireRole("customer"));

  router.get("/", async (request, response) => {
    const user = await users.findOne(userIdFilter(request.authUser!.id), { projection });
    if (!user) {
      response.status(404).json({ success: false, message: "Customer profile not found" });
      return;
    }
    response.json({ success: true, profile: serializeProfile(user) });
  });

  router.patch("/", async (request, response) => {
    if (!isRecord(request.body)) {
      response.status(400).json({ success: false, message: "Invalid profile details" });
      return;
    }
    const updates: Record<string, string | null> = {};
    const fields: Array<[string, number, number]> = [
      ["name", 2, 100],
      ["phone", 0, 30],
      ["address", 0, 500],
    ];
    for (const [field, minimum, maximum] of fields) {
      if (!Object.hasOwn(request.body, field)) continue;
      const value = request.body[field];
      if (typeof value !== "string" || value.trim().length < minimum || value.length > maximum) {
        response.status(400).json({ success: false, message: `Invalid ${field}` });
        return;
      }
      if (field === "phone" && value.trim() && !/^\+?[0-9][0-9\s()-]{7,19}$/.test(value.trim())) {
        response.status(400).json({ success: false, message: "Enter a valid phone number" });
        return;
      }
      updates[field] = value.trim();
    }
    if (Object.hasOwn(request.body, "image")) {
      const image = request.body.image;
      if (typeof image !== "string") {
        response.status(400).json({ success: false, message: "Profile image must be an http or https URL" });
        return;
      }
      const trimmed = image.trim();
      if (trimmed && !isWebUrl(trimmed)) {
        response.status(400).json({ success: false, message: "Profile image must be an http or https URL" });
        return;
      }
      updates.image = trimmed || null;
    }
    if (!Object.keys(updates).length) {
      response.status(400).json({ success: false, message: "No profile changes provided" });
      return;
    }
    await users.updateOne(
      userIdFilter(request.authUser!.id),
      { $set: { ...updates, updatedAt: new Date() } },
    );
    const user = await users.findOne(userIdFilter(request.authUser!.id), { projection });
    response.json({ success: true, profile: user ? serializeProfile(user) : null });
  });

  return router;
}

function serializeProfile(user: StoredAuthUser) {
  return {
    id: user.id ?? String(user._id),
    name: user.name ?? "",
    email: user.email ?? "",
    image: user.image ?? null,
    phone: user.phone ?? "",
    address: user.address ?? "",
    createdAt: user.createdAt ? user.createdAt.toISOString() : null,
  };
}
