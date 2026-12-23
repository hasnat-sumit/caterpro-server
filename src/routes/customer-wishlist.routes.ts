import { ObjectId, type Db } from "mongodb";
import { Router } from "express";
import type { AuthMiddleware } from "../middleware/auth.js";
import type { CateringPackage } from "../types/catalog.js";
import { objectIdFrom } from "./booking-utils.js";
import { serializePackageList } from "./package-serialization.js";

type WishlistRecord = {
  _id: ObjectId;
  userId: ObjectId;
  packageId: ObjectId;
  createdAt: Date;
};

const MAX_SAVED_PACKAGES = 100;

/**
 * Customer wishlist: customers save packages they like and come back to them
 * later from their dashboard. Only published packages from active managers
 * are returned, so hidden or removed packages drop out of the list quietly.
 */
export function createCustomerWishlistRouter(database: Db, authorization: AuthMiddleware) {
  const router = Router();
  const wishlists = database.collection<WishlistRecord>("wishlists");
  const packages = database.collection<CateringPackage>("cateringPackages");

  let indexReady: Promise<unknown> | null = null;
  function ensureIndex() {
    indexReady ??= wishlists
      .createIndex({ userId: 1, packageId: 1 }, { unique: true })
      .catch(() => {
        indexReady = null;
      });
    return indexReady;
  }

  async function availablePackages(packageIds: ObjectId[]) {
    if (!packageIds.length) return [];
    const bannedManagers = await database.collection("user")
      .find({ role: "catering_manager", banned: true })
      .project<{ _id: ObjectId }>({ _id: 1 })
      .toArray();
    return packages.find({
      _id: { $in: packageIds },
      isPublished: true,
      managerId: { $nin: bannedManagers.map((manager) => manager._id) },
    }).toArray();
  }

  router.use(authorization.requireAuth, authorization.requireRole("customer"));

  router.get("/", async (request, response) => {
    const userId = objectIdFrom(request.authUser!.id);
    if (!userId) {
      response.status(401).json({ success: false, message: "Invalid authenticated user" });
      return;
    }
    const saved = await wishlists.find({ userId }).sort({ createdAt: -1 }).limit(MAX_SAVED_PACKAGES).toArray();
    const found = await availablePackages(saved.map((entry) => entry.packageId));
    const byId = new Map(found.map((item) => [item._id.toHexString(), item]));
    // Keep the "most recently saved first" order.
    const ordered = saved
      .map((entry) => byId.get(entry.packageId.toHexString()))
      .filter((item): item is CateringPackage => Boolean(item));
    const savedAt = new Map(saved.map((entry) => [entry.packageId.toHexString(), entry.createdAt]));
    const serialized = await serializePackageList(database, ordered);
    response.json({
      success: true,
      packageIds: ordered.map((item) => item._id.toHexString()),
      packages: serialized.map((item) => ({ ...item, savedAt: savedAt.get(item._id) ?? null })),
      unavailableCount: saved.length - ordered.length,
    });
  });

  router.post("/", async (request, response) => {
    const userId = objectIdFrom(request.authUser!.id);
    if (!userId) {
      response.status(401).json({ success: false, message: "Invalid authenticated user" });
      return;
    }
    const body: unknown = request.body;
    const rawId = typeof body === "object" && body !== null && "packageId" in body
      ? (body as { packageId?: unknown }).packageId
      : undefined;
    const packageId = typeof rawId === "string" ? objectIdFrom(rawId) : null;
    if (!packageId) {
      response.status(400).json({ success: false, message: "A valid package is required" });
      return;
    }
    const [item] = await availablePackages([packageId]);
    if (!item) {
      response.status(404).json({ success: false, message: "Package not found" });
      return;
    }
    const total = await wishlists.countDocuments({ userId });
    if (total >= MAX_SAVED_PACKAGES) {
      response.status(409).json({ success: false, message: `You can save up to ${MAX_SAVED_PACKAGES} packages` });
      return;
    }
    await ensureIndex();
    try {
      await wishlists.updateOne(
        { userId, packageId },
        { $setOnInsert: { _id: new ObjectId(), userId, packageId, createdAt: new Date() } },
        { upsert: true },
      );
    } catch (error) {
      // A parallel save of the same package hit the unique index: already saved.
      if (!(typeof error === "object" && error !== null && "code" in error && error.code === 11000)) throw error;
    }
    response.status(201).json({ success: true, packageId: packageId.toHexString(), message: "Saved to your wishlist" });
  });

  router.delete("/:packageId", async (request, response) => {
    const userId = objectIdFrom(request.authUser!.id);
    const packageId = objectIdFrom(String(request.params.packageId));
    if (!userId) {
      response.status(401).json({ success: false, message: "Invalid authenticated user" });
      return;
    }
    if (!packageId) {
      response.status(400).json({ success: false, message: "A valid package is required" });
      return;
    }
    await wishlists.deleteOne({ userId, packageId });
    response.json({ success: true, packageId: packageId.toHexString(), message: "Removed from your wishlist" });
  });

  return router;
}
