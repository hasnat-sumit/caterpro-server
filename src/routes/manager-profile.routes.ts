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

export function createManagerProfileRouter(database: Db, authorization: AuthMiddleware) {
  const router = Router();
  const users = database.collection<StoredAuthUser>("user");
  const projection = {
    id: 1, _id: 1, name: 1, email: 1, image: 1,
    businessName: 1, businessDescription: 1, businessPhone: 1,
    businessAddress: 1, businessImage: 1,
  };

  router.use(authorization.requireAuth, authorization.requireRole("catering_manager"));

  router.get("/", async (request, response) => {
    const user = await users.findOne(userIdFilter(request.authUser!.id), { projection });
    if (!user) {
      response.status(404).json({ success: false, message: "Manager profile not found" });
      return;
    }
    response.json({ success: true, profile: serializeProfile(user) });
  });

  router.patch("/", async (request, response) => {
    if (!isRecord(request.body)) {
      response.status(400).json({ success: false, message: "Invalid profile details" });
      return;
    }
    const updates: Record<string, string> = {};
    const fields: Array<[string, number, number]> = [
      ["name", 2, 100],
      ["businessName", 2, 120],
      ["businessDescription", 0, 2000],
      ["businessPhone", 0, 40],
      ["businessAddress", 0, 500],
    ];
    for (const [field, minimum, maximum] of fields) {
      if (!Object.hasOwn(request.body, field)) continue;
      const value = request.body[field];
      if (typeof value !== "string" || value.trim().length < minimum || value.length > maximum) {
        response.status(400).json({ success: false, message: `Invalid ${field}` });
        return;
      }
      updates[field] = value.trim();
    }
    if (Object.hasOwn(request.body, "businessImage")) {
      const image = request.body.businessImage;
      if (typeof image !== "string" || (image.trim() && !isWebUrl(image.trim()))) {
        response.status(400).json({ success: false, message: "Business image must be an http or https URL" });
        return;
      }
      updates.businessImage = image.trim();
    }
    if (!Object.keys(updates).length) {
      response.status(400).json({ success: false, message: "No profile changes provided" });
      return;
    }
    await users.updateOne(userIdFilter(request.authUser!.id), { $set: { ...updates, updatedAt: new Date() } });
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
    businessName: user.businessName ?? "",
    businessDescription: user.businessDescription ?? "",
    businessPhone: user.businessPhone ?? "",
    businessAddress: user.businessAddress ?? "",
    businessImage: user.businessImage ?? "",
  };
}
