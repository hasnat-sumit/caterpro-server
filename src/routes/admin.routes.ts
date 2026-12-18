import { ObjectId, type Db } from "mongodb";
import { Router } from "express";
import { userIdFilter } from "../db/userIds.js";
import type { AuthMiddleware } from "../middleware/auth.js";
import type { CateringCategory, CateringPackage } from "../types/catalog.js";
import type { StoredAuthUser } from "../types/auth.js";
import type { BookingRecord } from "../types/booking.js";
import { serializeBooking } from "./booking-utils.js";
import { serializePackageList } from "./package-serialization.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function categorySlug(name: string): string {
  return name.trim().toLowerCase().normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function parseCategoryInput(value: unknown, partial: boolean) {
  if (!isRecord(value)) return null;
  const result: { name?: string; description?: string; image?: string; isActive?: boolean } = {};
  if (Object.hasOwn(value, "name")) {
    if (typeof value.name !== "string" || value.name.trim().length < 2 || value.name.length > 80) return null;
    result.name = value.name.trim();
  } else if (!partial) return null;
  if (Object.hasOwn(value, "description")) {
    if (typeof value.description !== "string" || value.description.length > 500) return null;
    result.description = value.description.trim();
  } else if (!partial) result.description = "";
  if (Object.hasOwn(value, "image")) {
    if (typeof value.image !== "string" || !isHttpUrl(value.image)) return null;
    result.image = value.image;
  }
  if (Object.hasOwn(value, "isActive")) {
    if (typeof value.isActive !== "boolean") return null;
    result.isActive = value.isActive;
  }
  return Object.keys(result).length > 0 ? result : null;
}

export function createAdminRouter(database: Db, middleware: AuthMiddleware) {
  const router = Router();

  router.get(
    "/managers",
    middleware.requireAuth,
    middleware.requireRole("admin"),
    async (_request, response) => {
      const managers = await database.collection<StoredAuthUser>("user")
        .find({ role: "catering_manager" })
        .project({ _id: 1, id: 1, name: 1, email: 1, image: 1, createdAt: 1, banned: 1 })
        .sort({ createdAt: -1 })
        .toArray();
      const managerIds = managers
        .map((manager) => manager._id instanceof ObjectId
          ? manager._id
          : ObjectId.isValid(String(manager._id)) ? new ObjectId(String(manager._id)) : null)
        .filter((id): id is ObjectId => id !== null);
      type ManagerCount = { _id: ObjectId; count: number };
      let packageCounts: ManagerCount[] = [];
      let bookingCounts: ManagerCount[] = [];
      if (managerIds.length) {
        [packageCounts, bookingCounts] = await Promise.all([
          database.collection<CateringPackage>("cateringPackages").aggregate<ManagerCount>([
            { $match: { managerId: { $in: managerIds } } },
            { $group: { _id: "$managerId", count: { $sum: 1 } } },
          ]).toArray(),
          database.collection<BookingRecord>("bookings").aggregate<ManagerCount>([
            { $match: { managerId: { $in: managerIds } } },
            { $group: { _id: "$managerId", count: { $sum: 1 } } },
          ]).toArray(),
        ]);
      }
      const packagesByManager = new Map(packageCounts.map((entry) => [entry._id.toHexString(), entry.count]));
      const bookingsByManager = new Map(bookingCounts.map((entry) => [entry._id.toHexString(), entry.count]));

      response.json({
        success: true,
        managers: managers.map((manager) => {
          const id = manager.id ?? String(manager._id);
          const countKey = ObjectId.isValid(id) ? new ObjectId(id).toHexString() : id;
          return {
            id,
            name: manager.name ?? "",
            email: manager.email ?? "",
            image: manager.image ?? null,
            createdAt: manager.createdAt ?? null,
            isActive: manager.banned !== true,
            packageCount: packagesByManager.get(countKey) ?? 0,
            bookingCount: bookingsByManager.get(countKey) ?? 0,
          };
        }),
      });
    },
  );

  router.get(
    "/managers/:managerId",
    middleware.requireAuth,
    middleware.requireRole("admin"),
    async (request, response) => {
      const managerId = String(request.params.managerId);
      const manager = await database.collection<StoredAuthUser>("user").findOne(
        userIdFilter(managerId),
        { projection: { _id: 1, id: 1, name: 1, email: 1, image: 1, createdAt: 1, banned: 1, banReason: 1, role: 1 } },
      );
      if (!manager || manager.role !== "catering_manager") {
        response.status(404).json({ success: false, message: "Catering manager not found" });
        return;
      }
      const managerObjectId = ObjectId.isValid(managerId) ? new ObjectId(managerId) : null;
      let packages: CateringPackage[] = [];
      let bookings: BookingRecord[] = [];
      if (managerObjectId) {
        [packages, bookings] = await Promise.all([
            database.collection<CateringPackage>("cateringPackages").find({ managerId: managerObjectId }).sort({ createdAt: -1 }).toArray(),
            database.collection<BookingRecord>("bookings").find({ managerId: managerObjectId }).sort({ createdAt: -1 }).toArray(),
          ]);
      }

      response.json({
        success: true,
        manager: {
          id: manager.id ?? String(manager._id),
          name: manager.name ?? "",
          email: manager.email ?? "",
          image: manager.image ?? null,
          createdAt: manager.createdAt ?? null,
          isActive: manager.banned !== true,
          banReason: manager.banReason ?? null,
        },
        packages: await serializePackageList(database, packages),
        bookings: bookings.map(serializeBooking),
      });
    },
  );

  router.patch(
    "/managers/:managerId/status",
    middleware.requireAuth,
    middleware.requireRole("admin"),
    async (request, response) => {
      const managerId = String(request.params.managerId);
      if (managerId === request.authUser?.id) {
        response.status(403).json({ success: false, message: "Administrators cannot deactivate their own account here" });
        return;
      }
      if (typeof request.body?.isActive !== "boolean") {
        response.status(400).json({ success: false, message: "isActive must be a boolean" });
        return;
      }

      const users = database.collection<StoredAuthUser>("user");
      const manager = await users.findOne(userIdFilter(managerId), {
        projection: { id: 1, _id: 1, role: 1 },
      });
      if (!manager || manager.role !== "catering_manager") {
        response.status(404).json({ success: false, message: "Catering manager not found" });
        return;
      }

      const isActive = request.body.isActive;
      await users.updateOne(userIdFilter(managerId), {
        $set: {
          banned: !isActive,
          banReason: isActive ? null : "Account deactivated by a platform administrator",
          banExpires: null,
          updatedAt: new Date(),
        },
      });
      if (!isActive) {
        const authUserId = manager.id ?? String(manager._id);
        await database.collection("session").deleteMany({ userId: authUserId });
      }

      response.json({ success: true, managerId, isActive });
    },
  );

  router.get(
    "/dashboard/summary",
    middleware.requireAuth,
    middleware.requireRole("admin"),
    async (_request, response) => {
      const users = database.collection<StoredAuthUser>("user");
      const [totalRegisteredCustomers, totalCateringManagers, totalCateringPackages, bookingStats] = await Promise.all([
        users.countDocuments({ role: "customer" }),
        users.countDocuments({ role: "catering_manager" }),
        database.collection<CateringPackage>("cateringPackages").countDocuments(),
        database.collection("bookings").aggregate<{
          totalBookings: number;
          totalCompletedEvents: number;
          totalRevenueReceived: number;
        }>([
          {
            $group: {
              _id: null,
              totalBookings: { $sum: 1 },
              totalCompletedEvents: {
                $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] },
              },
              totalRevenueReceived: {
                $sum: {
                  $cond: [
                    { $eq: ["$paymentStatus", "paid"] },
                    "$totalAmount",
                    0,
                  ],
                },
              },
            },
          },
        ]).toArray(),
      ]);
      const stats = bookingStats[0];

      response.json({
        success: true,
        stats: {
          totalRegisteredCustomers,
          totalCateringManagers,
          totalCateringPackages,
          totalBookings: stats?.totalBookings ?? 0,
          totalCompletedEvents: stats?.totalCompletedEvents ?? 0,
          totalRevenueReceived: stats?.totalRevenueReceived ?? 0,
        },
      });
    },
  );

  router.patch(
    "/users/:userId/role",
    middleware.requireAuth,
    middleware.requireRole("admin"),
    async (request, response) => {
      const targetUserId = String(request.params.userId);
      const requestedRole = request.body?.role;

      if (targetUserId === request.authUser?.id) {
        response.status(403).json({
          success: false,
          message: "Users cannot promote themselves",
        });
        return;
      }

      if (requestedRole !== "catering_manager") {
        response.status(403).json({
          success: false,
          message: "Only catering_manager promotion is permitted",
        });
        return;
      }

      const users = database.collection<StoredAuthUser>("user");
      const result = await users.updateOne(
        {
          $and: [userIdFilter(targetUserId), { role: { $ne: "admin" } }],
        },
        { $set: { role: "catering_manager" } },
      );

      if (result.matchedCount === 0) {
        const targetExists = await users.findOne(userIdFilter(targetUserId), {
          projection: { id: 1, _id: 1 },
        });
        response.status(targetExists ? 403 : 404).json({
          success: false,
          message: targetExists
            ? "Administrator roles cannot be changed through this endpoint"
            : "User not found",
        });
        return;
      }

      response.json({
        success: true,
        userId: targetUserId,
        role: "catering_manager",
      });
    },
  );

  router.get(
    "/categories",
    middleware.requireAuth,
    middleware.requireRole("admin"),
    async (_request, response) => {
      const categories = await database.collection<CateringCategory>("categories")
        .find().sort({ name: 1 }).toArray();
      response.json({
        success: true,
        categories: categories.map((category) => ({ ...category, _id: category._id.toHexString() })),
      });
    },
  );

  router.post(
    "/categories",
    middleware.requireAuth,
    middleware.requireRole("admin"),
    async (request, response) => {
      const input = parseCategoryInput(request.body, false);
      if (!input?.name) {
        response.status(400).json({ success: false, message: "Invalid category details" });
        return;
      }
      const categories = database.collection<CateringCategory>("categories");
      const slug = categorySlug(input.name);
      if (await categories.findOne({ slug }, { projection: { _id: 1 } })) {
        response.status(409).json({ success: false, message: "Category name already exists" });
        return;
      }
      const now = new Date();
      const category: Omit<CateringCategory, "_id"> = {
        name: input.name,
        slug,
        description: input.description ?? "",
        ...(input.image ? { image: input.image } : {}),
        isActive: true,
        createdAt: now,
        updatedAt: now,
      };
      const inserted = await categories.insertOne({ ...category, _id: new ObjectId() });
      response.status(201).json({
        success: true,
        category: { ...category, _id: inserted.insertedId.toHexString() },
      });
    },
  );

  router.patch(
    "/categories/:categoryId",
    middleware.requireAuth,
    middleware.requireRole("admin"),
    async (request, response) => {
      const categoryId = String(request.params.categoryId);
      if (!ObjectId.isValid(categoryId)) {
        response.status(404).json({ success: false, message: "Category not found" });
        return;
      }
      const input = parseCategoryInput(request.body, true);
      if (!input) {
        response.status(400).json({ success: false, message: "Invalid category details" });
        return;
      }
      const categories = database.collection<CateringCategory>("categories");
      const id = new ObjectId(categoryId);
      const existing = await categories.findOne({ _id: id });
      if (!existing) {
        response.status(404).json({ success: false, message: "Category not found" });
        return;
      }
      const slug = input.name ? categorySlug(input.name) : existing.slug;
      if (slug !== existing.slug && await categories.findOne({ slug, _id: { $ne: id } }, { projection: { _id: 1 } })) {
        response.status(409).json({ success: false, message: "Category name already exists" });
        return;
      }
      await categories.updateOne({ _id: id }, { $set: { ...input, slug, updatedAt: new Date() } });
      const updated = await categories.findOne({ _id: id });
      response.json({
        success: true,
        category: updated ? { ...updated, _id: updated._id.toHexString() } : null,
      });
    },
  );

  router.delete(
    "/categories/:categoryId",
    middleware.requireAuth,
    middleware.requireRole("admin"),
    async (request, response) => {
      const categoryId = String(request.params.categoryId);
      if (!ObjectId.isValid(categoryId)) {
        response.status(404).json({ success: false, message: "Category not found" });
        return;
      }
      const id = new ObjectId(categoryId);
      const category = await database.collection<CateringCategory>("categories").findOne({ _id: id });
      if (!category) {
        response.status(404).json({ success: false, message: "Category not found" });
        return;
      }
      const packageCount = await database.collection<CateringPackage>("cateringPackages").countDocuments({ categoryId: id });
      if (packageCount > 0) {
        response.status(409).json({
          success: false,
          message: "Category is used by packages; deactivate it instead of deleting it",
        });
        return;
      }
      await database.collection<CateringCategory>("categories").deleteOne({ _id: id });
      response.json({ success: true });
    },
  );

  return router;
}
