import { ObjectId, type Db, type Filter } from "mongodb";
import { Router } from "express";
import { userIdFilter } from "../db/userIds.js";
import type { AuthMiddleware } from "../middleware/auth.js";
import { notifyUser } from "../notifications.js";
import type { CateringCategory, CateringPackage } from "../types/catalog.js";
import type { StoredAuthUser } from "../types/auth.js";
import type { BookingRecord, BookingStatus, BookingStatusChange, PaymentStatus } from "../types/booking.js";
import type { PaymentTransaction } from "../types/payment.js";
import { serializeBooking } from "./booking-utils.js";
import { changeBookingStatus, parseNextStatus } from "./booking-status.js";
import { settlePaymentsForCancelledBooking } from "../stripe.js";
import { serializePackageList } from "./package-serialization.js";
import { createPackageForManager } from "./manager-packages.routes.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function categorySlug(name: string): string {
  return name.trim().toLowerCase().normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
    "/customers",
    middleware.requireAuth,
    middleware.requireRole("admin"),
    async (request, response) => {
      const search = typeof request.query.search === "string" ? request.query.search.trim() : "";
      if (search.length > 100) {
        response.status(400).json({ success: false, message: "Search text is too long" });
        return;
      }
      const filter: Filter<StoredAuthUser> = { role: "customer" };
      if (search) {
        const pattern = new RegExp(escapeRegex(search), "i");
        filter.$or = [{ name: pattern }, { email: pattern }];
      }
      const customers = await database.collection<StoredAuthUser>("user")
        .find(filter)
        .project({ _id: 1, id: 1, name: 1, email: 1, image: 1, createdAt: 1 })
        .sort({ createdAt: -1 })
        .limit(100)
        .toArray();
      const customerIds = customers
        .map((customer) => customer._id instanceof ObjectId
          ? customer._id
          : ObjectId.isValid(String(customer._id)) ? new ObjectId(String(customer._id)) : null)
        .filter((id): id is ObjectId => id !== null);
      let bookingCounts: { _id: ObjectId; count: number }[] = [];
      if (customerIds.length) {
        bookingCounts = await database.collection<BookingRecord>("bookings").aggregate<{ _id: ObjectId; count: number }>([
          { $match: { customerId: { $in: customerIds } } },
          { $group: { _id: "$customerId", count: { $sum: 1 } } },
        ]).toArray();
      }
      const counts = new Map(bookingCounts.map((entry) => [entry._id.toHexString(), entry.count]));
      response.json({
        success: true,
        customers: customers.map((customer) => {
          const id = customer.id ?? String(customer._id);
          const key = ObjectId.isValid(id) ? new ObjectId(id).toHexString() : id;
          return {
            id,
            name: customer.name ?? "",
            email: customer.email ?? "",
            image: customer.image ?? null,
            createdAt: customer.createdAt ?? null,
            bookingCount: counts.get(key) ?? 0,
          };
        }),
      });
    },
  );

  router.get(
    "/customers/:customerId",
    middleware.requireAuth,
    middleware.requireRole("admin"),
    async (request, response) => {
      const customerId = String(request.params.customerId);
      const customer = await database.collection<StoredAuthUser>("user").findOne(
        userIdFilter(customerId),
        { projection: { _id: 1, id: 1, name: 1, email: 1, image: 1, createdAt: 1, role: 1 } },
      );
      if (!customer || customer.role !== "customer") {
        response.status(404).json({ success: false, message: "Customer not found" });
        return;
      }
      const customerObjectId = ObjectId.isValid(customerId) ? new ObjectId(customerId) : null;
      const bookings = customerObjectId
        ? await database.collection<BookingRecord>("bookings").find({ customerId: customerObjectId }).sort({ createdAt: -1 }).toArray()
        : [];
      response.json({
        success: true,
        customer: {
          id: customer.id ?? String(customer._id),
          name: customer.name ?? "",
          email: customer.email ?? "",
          image: customer.image ?? null,
          createdAt: customer.createdAt ?? null,
        },
        bookings: bookings.map(serializeBooking),
      });
    },
  );

  // Admins can create a package on behalf of an active catering manager.
  router.post(
    "/packages",
    middleware.requireAuth,
    middleware.requireRole("admin"),
    async (request, response) => {
      const body: unknown = request.body;
      const rawManagerId = typeof body === "object" && body !== null && "managerId" in body
        ? (body as { managerId?: unknown }).managerId
        : undefined;
      if (typeof rawManagerId !== "string" || !ObjectId.isValid(rawManagerId)) {
        response.status(400).json({ success: false, message: "Choose the catering manager this package belongs to" });
        return;
      }
      const managerId = new ObjectId(rawManagerId);
      const manager = await database.collection<StoredAuthUser>("user").findOne(
        { _id: managerId, role: "catering_manager" },
        { projection: { banned: 1, name: 1 } },
      );
      if (!manager) {
        response.status(400).json({ success: false, message: "That catering manager was not found" });
        return;
      }
      if (manager.banned === true) {
        response.status(409).json({ success: false, message: "That catering manager is deactivated. Reactivate them first." });
        return;
      }
      const { managerId: _ignored, ...packageBody } = body as Record<string, unknown>;
      const created = await createPackageForManager(database, packageBody, managerId);
      if (!created) {
        response.status(400).json({ success: false, message: "Invalid catering package details" });
        return;
      }
      response.status(201).json({ success: true, package: created });
    },
  );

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
      const [totalRegisteredCustomers, totalCateringManagers, totalCateringPackages, bookingStats, revenueStats, monthlyRevenue, statusDistribution, popularPackages] = await Promise.all([
        users.countDocuments({ role: "customer" }),
        users.countDocuments({ role: "catering_manager" }),
        database.collection<CateringPackage>("cateringPackages").countDocuments(),
        database.collection("bookings").aggregate<{
          totalBookings: number;
          totalCompletedEvents: number;
          completedAwaitingPayment: number;
        }>([
          {
            $group: {
              _id: null,
              totalBookings: { $sum: 1 },
              totalCompletedEvents: {
                $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] },
              },
              completedAwaitingPayment: {
                $sum: { $cond: [{ $and: [{ $eq: ["$status", "completed"] }, { $ne: ["$paymentStatus", "paid"] }] }, 1, 0] },
              },
            },
          },
        ]).toArray(),
        database.collection<PaymentTransaction>("transactions").aggregate<{
          totalRevenueReceived: number;
          successfulTransactions: number;
        }>([
          { $match: { status: "paid" } },
          { $group: { _id: null, totalRevenueReceived: { $sum: "$amount" }, successfulTransactions: { $sum: 1 } } },
        ]).toArray(),
        database.collection<PaymentTransaction>("transactions").aggregate<{
          _id: { year: number; month: number };
          revenue: number;
        }>([
          { $match: { status: "paid" } },
          { $group: { _id: { year: { $year: "$updatedAt" }, month: { $month: "$updatedAt" } }, revenue: { $sum: "$amount" } } },
          { $sort: { "_id.year": 1, "_id.month": 1 } },
        ]).toArray(),
        database.collection<BookingRecord>("bookings").aggregate<{ _id: string; count: number }>([
          { $group: { _id: "$status", count: { $sum: 1 } } },
          { $sort: { count: -1 } },
        ]).toArray(),
        database.collection<BookingRecord>("bookings").aggregate<{
          _id: ObjectId;
          packageName: string;
          bookingCount: number;
        }>([
          { $group: { _id: "$packageId", packageName: { $first: "$package.name" }, bookingCount: { $sum: 1 } } },
          { $sort: { bookingCount: -1, packageName: 1 } },
          { $limit: 5 },
        ]).toArray(),
      ]);
      const stats = bookingStats[0];
      const revenue = revenueStats[0];

      response.json({
        success: true,
        stats: {
          totalRegisteredCustomers,
          totalCateringManagers,
          totalCateringPackages,
          totalBookings: stats?.totalBookings ?? 0,
          totalCompletedEvents: stats?.totalCompletedEvents ?? 0,
          totalRevenueReceived: revenue?.totalRevenueReceived ?? 0,
          successfulTransactions: revenue?.successfulTransactions ?? 0,
          completedAwaitingPayment: stats?.completedAwaitingPayment ?? 0,
          monthlyRevenue: monthlyRevenue.map((item) => ({ year: item._id.year, month: item._id.month, revenue: item.revenue })),
          statusDistribution: statusDistribution.map((item) => ({ status: item._id, count: item.count })),
          popularPackages: popularPackages.map((item) => ({ packageId: item._id.toHexString(), packageName: item.packageName, bookingCount: item.bookingCount })),
        },
      });
    },
  );

  router.get(
    "/packages",
    middleware.requireAuth,
    middleware.requireRole("admin"),
    async (request, response) => {
      const search = typeof request.query.search === "string" ? request.query.search.trim() : "";
      const categoryId = typeof request.query.categoryId === "string" ? request.query.categoryId : "";
      const managerId = typeof request.query.managerId === "string" ? request.query.managerId : "";
      const published = typeof request.query.published === "string" ? request.query.published : "";
      if (search.length > 100 || (categoryId && !ObjectId.isValid(categoryId)) || (managerId && !ObjectId.isValid(managerId)) || (published && published !== "true" && published !== "false")) {
        response.status(400).json({ success: false, message: "Invalid package filters" });
        return;
      }
      const filter: Filter<CateringPackage> = {};
      if (search) filter.name = { $regex: escapeRegex(search), $options: "i" };
      if (categoryId) filter.categoryId = new ObjectId(categoryId);
      if (managerId) filter.managerId = new ObjectId(managerId);
      if (published) filter.isPublished = published === "true";
      const packages = await database.collection<CateringPackage>("cateringPackages")
        .find(filter).sort({ createdAt: -1 }).limit(100).toArray();
      response.json({ success: true, packages: await serializePackageList(database, packages) });
    },
  );

  router.patch(
    "/packages/:packageId",
    middleware.requireAuth,
    middleware.requireRole("admin"),
    async (request, response) => {
      const packageId = String(request.params.packageId);
      if (!ObjectId.isValid(packageId) || !isRecord(request.body)) {
        response.status(404).json({ success: false, message: "Package not found" });
        return;
      }
      const updates: Partial<Pick<CateringPackage, "name" | "description" | "pricePerPerson" | "images" | "isPublished">> = {};
      const body = request.body;
      if (Object.hasOwn(body, "name")) {
        if (typeof body.name !== "string" || body.name.trim().length < 3 || body.name.length > 100) {
          response.status(400).json({ success: false, message: "Package name must be between 3 and 100 characters" });
          return;
        }
        updates.name = body.name.trim();
      }
      if (Object.hasOwn(body, "description")) {
        if (typeof body.description !== "string" || body.description.trim().length < 10 || body.description.length > 3000) {
          response.status(400).json({ success: false, message: "Package description must be between 10 and 3000 characters" });
          return;
        }
        updates.description = body.description.trim();
      }
      if (Object.hasOwn(body, "pricePerPerson")) {
        if (typeof body.pricePerPerson !== "number" || !Number.isSafeInteger(body.pricePerPerson) || body.pricePerPerson < 1 || body.pricePerPerson > 10000000) {
          response.status(400).json({ success: false, message: "Invalid price per person" });
          return;
        }
        updates.pricePerPerson = body.pricePerPerson;
      }
      if (Object.hasOwn(body, "images")) {
        if (!Array.isArray(body.images) || body.images.length < 1 || body.images.length > 8 || !body.images.every((image) => typeof image === "string" && isHttpUrl(image))) {
          response.status(400).json({ success: false, message: "Package images must contain 1 to 8 valid URLs" });
          return;
        }
        updates.images = body.images as string[];
      }
      if (Object.hasOwn(body, "isPublished")) {
        if (typeof body.isPublished !== "boolean") {
          response.status(400).json({ success: false, message: "isPublished must be a boolean" });
          return;
        }
        updates.isPublished = body.isPublished;
      }
      if (!Object.keys(updates).length) {
        response.status(400).json({ success: false, message: "No valid package changes provided" });
        return;
      }
      const id = new ObjectId(packageId);
      const result = await database.collection<CateringPackage>("cateringPackages").updateOne(
        { _id: id },
        { $set: { ...updates, updatedAt: new Date() } },
      );
      if (!result.matchedCount) {
        response.status(404).json({ success: false, message: "Package not found" });
        return;
      }
      const updated = await database.collection<CateringPackage>("cateringPackages").findOne({ _id: id });
      const [serialized] = await serializePackageList(database, updated ? [updated] : []);
      response.json({ success: true, package: serialized ?? null });
    },
  );

  router.delete(
    "/packages/:packageId",
    middleware.requireAuth,
    middleware.requireRole("admin"),
    async (request, response) => {
      const packageId = String(request.params.packageId);
      if (!ObjectId.isValid(packageId)) {
        response.status(404).json({ success: false, message: "Package not found" });
        return;
      }
      const id = new ObjectId(packageId);
      const packages = database.collection<CateringPackage>("cateringPackages");
      if (!await packages.findOne({ _id: id }, { projection: { _id: 1 } })) {
        response.status(404).json({ success: false, message: "Package not found" });
        return;
      }
      const hasBookings = await database.collection<BookingRecord>("bookings").countDocuments({ packageId: id });
      if (hasBookings) {
        await packages.updateOne({ _id: id }, { $set: { isPublished: false, updatedAt: new Date() } });
        response.json({ success: true, archived: true });
      } else {
        await packages.deleteOne({ _id: id });
        response.json({ success: true, archived: false });
      }
    },
  );

  router.get(
    "/bookings",
    middleware.requireAuth,
    middleware.requireRole("admin"),
    async (request, response) => {
      const search = typeof request.query.search === "string" ? request.query.search.trim() : "";
      const managerId = typeof request.query.managerId === "string" ? request.query.managerId : "";
      const status = typeof request.query.status === "string" ? request.query.status : "";
      const paymentStatus = typeof request.query.paymentStatus === "string" ? request.query.paymentStatus : "";
      const eventDate = typeof request.query.eventDate === "string" ? request.query.eventDate : "";
      if (
        search.length > 100 || (managerId && !ObjectId.isValid(managerId)) ||
        (status && !["pending", "confirmed", "rejected", "preparation", "in_progress", "completed", "cancelled"].includes(status)) ||
        (paymentStatus && !["pending", "paid", "failed", "refunded"].includes(paymentStatus)) ||
        (eventDate && !/^\d{4}-\d{2}-\d{2}$/.test(eventDate))
      ) {
        response.status(400).json({ success: false, message: "Invalid booking filters" });
        return;
      }
      const filter: Filter<BookingRecord> = {};
      if (search) filter.customerName = { $regex: escapeRegex(search), $options: "i" };
      if (managerId) filter.managerId = new ObjectId(managerId);
      if (status) filter.status = status as BookingStatus;
      if (paymentStatus) filter.paymentStatus = paymentStatus as PaymentStatus;
      if (eventDate) filter.eventDate = eventDate;
      const bookings = await database.collection<BookingRecord>("bookings").find(filter).sort({ eventDate: -1 }).limit(200).toArray();
      response.json({ success: true, bookings: bookings.map(serializeBooking) });
    },
  );

  router.get(
    "/bookings/:bookingId",
    middleware.requireAuth,
    middleware.requireRole("admin"),
    async (request, response) => {
      const bookingId = String(request.params.bookingId);
      if (!ObjectId.isValid(bookingId)) {
        response.status(404).json({ success: false, message: "Booking not found" });
        return;
      }
      const booking = await database.collection<BookingRecord>("bookings").findOne({ _id: new ObjectId(bookingId) });
      if (!booking) {
        response.status(404).json({ success: false, message: "Booking not found" });
        return;
      }
      response.json({ success: true, booking: serializeBooking(booking) });
    },
  );

  // Admins can run the same booking workflow as the package's manager.
  router.patch(
    "/bookings/:bookingId/status",
    middleware.requireAuth,
    middleware.requireRole("admin"),
    async (request, response) => {
      const bookingIdRaw = String(request.params.bookingId);
      if (!ObjectId.isValid(bookingIdRaw)) {
        response.status(404).json({ success: false, message: "Booking not found" });
        return;
      }
      const nextStatus = parseNextStatus(request.body?.status);
      if (!nextStatus) {
        response.status(400).json({ success: false, message: "Invalid booking status" });
        return;
      }
      const result = await changeBookingStatus(database, {
        bookingId: new ObjectId(bookingIdRaw),
        scope: {},
        nextStatus,
        actorId: request.authUser!.id,
        actorRole: "admin",
      });
      if (!result.ok) {
        response.status(result.status).json({ success: false, message: result.message });
        return;
      }
      response.json({ success: true, booking: serializeBooking(result.booking) });
    },
  );

  router.patch(
    "/bookings/:bookingId/cancel",
    middleware.requireAuth,
    middleware.requireRole("admin"),
    async (request, response) => {
      const bookingIdRaw = String(request.params.bookingId);
      if (!ObjectId.isValid(bookingIdRaw)) {
        response.status(404).json({ success: false, message: "Booking not found" });
        return;
      }
      const bookings = database.collection<BookingRecord>("bookings");
      const bookingId = new ObjectId(bookingIdRaw);
      const existing = await bookings.findOne({ _id: bookingId });
      if (!existing) {
        response.status(404).json({ success: false, message: "Booking not found" });
        return;
      }
      if (!["pending", "confirmed", "preparation", "in_progress"].includes(existing.status)) {
        response.status(409).json({
          success: false,
          message: `Bookings that are ${existing.status.replaceAll("_", " ")} cannot be cancelled`,
        });
        return;
      }
      const now = new Date();
      const change: BookingStatusChange = {
        status: "cancelled",
        actorId: request.authUser!.id,
        actorRole: "admin",
        changedAt: now,
      };
      const result = await bookings.updateOne(
        { _id: bookingId, status: existing.status },
        {
          $set: { status: "cancelled", updatedAt: now },
          $push: { statusHistory: change },
        },
      );
      if (!result.modifiedCount) {
        response.status(409).json({ success: false, message: "Booking status changed; refresh and try again" });
        return;
      }
      // Close any open checkout and refund an advance payment.
      const { refunded } = await settlePaymentsForCancelledBooking(database, existing);
      const wasPaid = existing.paymentStatus === "paid";
      const refundNote = wasPaid
        ? refunded
          ? ` Your payment of BDT ${existing.totalAmount} has been refunded to your card.`
          : ` Your payment of BDT ${existing.totalAmount} will be refunded shortly.`
        : "";
      await Promise.all([
        notifyUser(database, existing.customerId, {
          type: "booking",
          title: "Booking cancelled by CaterPro",
          message: `Your booking for ${existing.package.name} was cancelled by a platform administrator.${refundNote}`,
          link: `/dashboard/customer/bookings/${bookingIdRaw}`,
        }),
        notifyUser(database, existing.managerId, {
          type: "booking",
          title: "Booking cancelled by administrator",
          message: `The booking for ${existing.package.name} (${existing.customerName}) was cancelled by a platform administrator.${wasPaid ? (refunded ? " The customer's advance payment was refunded." : " The customer's advance payment still needs a refund.") : ""}`,
          link: "/dashboard/manager/bookings",
        }),
      ]);
      const updated = await bookings.findOne({ _id: bookingId });
      response.json({ success: true, refunded, booking: updated ? serializeBooking(updated) : null });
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

      if (requestedRole !== "admin" && requestedRole !== "catering_manager") {
        response.status(400).json({ success: false, message: "Role must be admin or catering_manager" });
        return;
      }

      const users = database.collection<StoredAuthUser>("user");
      const result = await users.updateOne(
        {
          $and: [userIdFilter(targetUserId), { role: "customer" }],
        },
        { $set: { role: requestedRole, updatedAt: new Date() } },
      );

      if (result.matchedCount === 0) {
        const targetExists = await users.findOne(userIdFilter(targetUserId), {
          projection: { id: 1, _id: 1 },
        });
        response.status(targetExists ? 403 : 404).json({
          success: false,
          message: targetExists
            ? "Only customer accounts can be promoted through this endpoint"
            : "User not found",
        });
        return;
      }

      response.json({
        success: true,
        userId: targetUserId,
        role: requestedRole,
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
