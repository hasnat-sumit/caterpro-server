import { ObjectId, type Db } from "mongodb";
import { Router } from "express";
import type { AuthMiddleware } from "../middleware/auth.js";
import type { StoredAuthUser } from "../types/auth.js";
import type { CateringCategory, CateringPackage } from "../types/catalog.js";
import type { BookingRecord, BookingStatusChange } from "../types/booking.js";
import { notifyUser } from "../notifications.js";
import { buildQuotationPdf, QUOTATION_STATUSES, quotationNumber } from "../pdf/quotation-pdf.js";
import { objectIdFrom, parseEventDate, serializeBooking } from "./booking-utils.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function badRequest(response: import("express").Response) {
  response.status(400).json({ success: false, message: "Invalid booking details" });
}

export function createCustomerBookingsRouter(database: Db, authorization: AuthMiddleware) {
  const router = Router();
  const bookings = database.collection<BookingRecord>("bookings");

  router.use(authorization.requireAuth, authorization.requireRole("customer"));

  router.get("/dashboard/summary", async (request, response) => {
    const customerId = objectIdFrom(request.authUser!.id);
    if (!customerId) {
      response.status(401).json({ success: false, message: "Invalid authenticated user" });
      return;
    }
    const [aggregated, recentBookings] = await Promise.all([
      bookings.aggregate<{
        totalBookings: number;
        pendingRequests: number;
        confirmedBookings: number;
        completedEvents: number;
        totalAmountPaid: number;
      }>([
        { $match: { customerId } },
        { $group: {
          _id: null,
          totalBookings: { $sum: 1 },
          pendingRequests: { $sum: { $cond: [{ $eq: ["$status", "pending"] }, 1, 0] } },
          confirmedBookings: { $sum: { $cond: [{ $in: ["$status", ["confirmed", "preparation", "in_progress"]] }, 1, 0] } },
          completedEvents: { $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] } },
          totalAmountPaid: { $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, "$totalAmount", 0] } },
        } },
      ]).toArray(),
      bookings.find({ customerId }).sort({ createdAt: -1 }).limit(5).toArray(),
    ]);
    response.json({
      success: true,
      stats: aggregated[0] ?? { totalBookings: 0, pendingRequests: 0, confirmedBookings: 0, completedEvents: 0, totalAmountPaid: 0 },
      recentBookings: recentBookings.map(serializeBooking),
    });
  });

  router.post("/", async (request, response) => {
    const customer = request.authUser!;
    const customerId = objectIdFrom(customer.id);
    if (!customerId) {
      response.status(401).json({ success: false, message: "Invalid authenticated user" });
      return;
    }

    const body: unknown = request.body;
    if (!isRecord(body)) {
      badRequest(response);
      return;
    }

    const packageId = typeof body.packageId === "string" ? objectIdFrom(body.packageId) : null;
    const eventDate = parseEventDate(body.eventDate);
    const eventLocation = typeof body.eventLocation === "string" ? body.eventLocation.trim() : "";
    const guestCount = body.guestCount;
    const specialRequirements = body.specialRequirements === undefined
      ? ""
      : typeof body.specialRequirements === "string"
        ? body.specialRequirements.trim()
        : null;

    if (
      !packageId ||
      !eventDate ||
      eventLocation.length < 3 || eventLocation.length > 500 ||
      typeof guestCount !== "number" || !Number.isSafeInteger(guestCount) || guestCount < 1 ||
      specialRequirements === null || specialRequirements.length > 2000
    ) {
      badRequest(response);
      return;
    }

    const packageItem = await database.collection<CateringPackage>("cateringPackages").findOne({
      _id: packageId,
      isPublished: true,
    });
    if (!packageItem) {
      response.status(404).json({ success: false, message: "Catering package not found" });
      return;
    }
    const activeManager = await database.collection<StoredAuthUser>("user").findOne({
      _id: packageItem.managerId,
      role: "catering_manager",
      banned: { $ne: true },
    }, {
      projection: {
        id: 1, _id: 1, name: 1, email: 1,
        businessName: 1, businessPhone: 1, businessAddress: 1,
      },
    });
    if (!activeManager) {
      response.status(404).json({ success: false, message: "Catering package not found" });
      return;
    }
    if (guestCount < packageItem.minimumGuests) {
      response.status(400).json({
        success: false,
        message: `This package requires at least ${packageItem.minimumGuests} guests`,
      });
      return;
    }

    const totalAmount = packageItem.pricePerPerson * guestCount;
    if (!Number.isSafeInteger(totalAmount)) {
      badRequest(response);
      return;
    }

    const category = await database.collection<CateringCategory>("categories").findOne(
      { _id: packageItem.categoryId },
      { projection: { name: 1 } },
    );
    const now = new Date();
    const statusHistory: BookingStatusChange[] = [{
      status: "pending",
      actorId: customer.id,
      actorRole: "customer",
      changedAt: now,
    }];
    const booking: BookingRecord = {
      _id: new ObjectId(),
      customerId,
      customerName: customer.name,
      customerEmail: customer.email,
      managerId: packageItem.managerId,
      manager: {
        name: activeManager.name ?? "",
        businessName: activeManager.businessName ?? "",
        businessPhone: activeManager.businessPhone ?? "",
        businessAddress: activeManager.businessAddress ?? "",
        businessEmail: activeManager.email ?? "",
      },
      packageId: packageItem._id,
      package: {
        name: packageItem.name,
        description: packageItem.description,
        categoryName: category?.name ?? null,
        images: packageItem.images,
        pricePerPerson: packageItem.pricePerPerson,
        minimumGuests: packageItem.minimumGuests,
        menuItems: packageItem.menuItems,
        additionalInfo: packageItem.additionalInfo,
      },
      eventDate,
      eventLocation,
      guestCount,
      specialRequirements: specialRequirements || "",
      pricePerPerson: packageItem.pricePerPerson,
      totalAmount,
      status: "pending",
      paymentStatus: "pending",
      statusHistory,
      createdAt: now,
      updatedAt: now,
    };

    await bookings.insertOne(booking);
    const newBookingId = booking._id.toHexString();
    await Promise.all([
      notifyUser(database, booking.managerId, {
        type: "booking",
        title: "New booking request",
        message: `${booking.customerName} requested ${booking.package.name} for ${booking.guestCount} guests.`,
        link: "/dashboard/manager/bookings",
      }),
      notifyUser(database, booking.customerId, {
        type: "booking",
        title: "Booking request submitted",
        message: `We sent your request for ${booking.package.name} to the catering team.`,
        link: `/dashboard/customer/bookings/${newBookingId}`,
      }),
    ]);
    response.status(201).json({ success: true, booking: serializeBooking(booking) });
  });

  router.get("/", async (request, response) => {
    const customerId = objectIdFrom(request.authUser!.id);
    if (!customerId) {
      response.status(401).json({ success: false, message: "Invalid authenticated user" });
      return;
    }
    const results = await bookings.find({ customerId }).sort({ createdAt: -1 }).toArray();
    response.json({ success: true, bookings: results.map(serializeBooking) });
  });

  router.get("/:bookingId", async (request, response) => {
    const bookingId = objectIdFrom(String(request.params.bookingId));
    const customerId = objectIdFrom(request.authUser!.id);
    if (!bookingId || !customerId) {
      response.status(404).json({ success: false, message: "Booking not found" });
      return;
    }
    const booking = await bookings.findOne({ _id: bookingId, customerId });
    if (!booking) {
      response.status(404).json({ success: false, message: "Booking not found" });
      return;
    }
    response.json({ success: true, booking: serializeBooking(booking) });
  });

  // Approved quotation as a downloadable PDF (only after the caterer accepts the booking).
  router.get("/:bookingId/quotation.pdf", async (request, response) => {
    const bookingId = objectIdFrom(String(request.params.bookingId));
    const customerId = objectIdFrom(request.authUser!.id);
    if (!bookingId || !customerId) {
      response.status(404).json({ success: false, message: "Booking not found" });
      return;
    }
    const booking = await bookings.findOne({ _id: bookingId, customerId });
    if (!booking) {
      response.status(404).json({ success: false, message: "Booking not found" });
      return;
    }
    if (!(QUOTATION_STATUSES as readonly string[]).includes(booking.status)) {
      response.status(409).json({
        success: false,
        message: "The quotation is available once the catering manager approves your booking",
      });
      return;
    }
    let manager = booking.manager;
    if (!manager) {
      const managerUser = await database.collection<StoredAuthUser>("user").findOne({ _id: booking.managerId });
      manager = {
        name: managerUser?.name ?? "Catering Manager",
        businessName: managerUser?.businessName ?? "",
        businessPhone: managerUser?.businessPhone ?? "",
        businessAddress: managerUser?.businessAddress ?? "",
        businessEmail: managerUser?.email ?? "",
      };
    }
    const pdf = buildQuotationPdf(booking, manager);
    response.setHeader("Content-Type", "application/pdf");
    response.setHeader("Content-Disposition", `attachment; filename="${quotationNumber(booking)}.pdf"`);
    response.setHeader("Content-Length", String(pdf.length));
    response.setHeader("Cache-Control", "private, no-store");
    response.end(pdf);
  });

  router.post("/:bookingId/review", async (request, response) => {
    const bookingId = objectIdFrom(String(request.params.bookingId));
    const customerId = objectIdFrom(request.authUser!.id);
    const { rating, comment } = request.body ?? {};
    if (!bookingId || !customerId || typeof rating !== "number" || !Number.isInteger(rating) || rating < 1 || rating > 5 || typeof comment !== "string" || comment.trim().length < 10 || comment.length > 1000) {
      response.status(400).json({ success: false, message: "Provide a 1–5 star rating and a review between 10 and 1000 characters" });
      return;
    }
    const review = { rating, comment: comment.trim(), createdAt: new Date() };
    const result = await bookings.updateOne(
      { _id: bookingId, customerId, status: "completed", review: { $exists: false } },
      { $set: { review, updatedAt: new Date() } },
    );
    if (!result.modifiedCount) {
      const booking = await bookings.findOne({ _id: bookingId, customerId }, { projection: { status: 1, review: 1, managerId: 1, package: 1 } });
      if (!booking) {
        response.status(404).json({ success: false, message: "Booking not found" });
      } else if (booking.status !== "completed") {
        response.status(409).json({ success: false, message: "Reviews are available after event completion" });
      } else {
        response.status(409).json({ success: false, message: "A review has already been submitted for this booking" });
      }
      return;
    }
    if (result.modifiedCount) {
      const reviewed = await bookings.findOne({ _id: bookingId, customerId }, { projection: { managerId: 1, package: 1 } });
      if (reviewed) {
        await notifyUser(database, reviewed.managerId, {
          type: "review",
          title: "New customer review",
          message: `${reviewed.package.name} received a ${rating}-star review.`,
          link: "/dashboard/manager",
        });
      }
    }
    response.status(201).json({ success: true, review });
  });

  router.patch("/:bookingId/cancel", async (request, response) => {
    const bookingId = objectIdFrom(String(request.params.bookingId));
    const customerId = objectIdFrom(request.authUser!.id);
    if (!bookingId || !customerId) {
      response.status(404).json({ success: false, message: "Booking not found" });
      return;
    }

    const existing = await bookings.findOne({ _id: bookingId, customerId });
    if (!existing) {
      response.status(404).json({ success: false, message: "Booking not found" });
      return;
    }
    if (existing.status !== "pending") {
      response.status(409).json({
        success: false,
        message: "Only pending booking requests can be cancelled",
      });
      return;
    }

    const now = new Date();
    const result = await bookings.updateOne(
      { _id: bookingId, customerId, status: "pending" },
      {
        $set: { status: "cancelled", updatedAt: now },
        $push: {
          statusHistory: {
            status: "cancelled",
            actorId: request.authUser!.id,
            actorRole: "customer",
            changedAt: now,
          },
        },
      },
    );
    if (result.modifiedCount === 0) {
      response.status(409).json({ success: false, message: "Booking status changed; refresh and try again" });
      return;
    }

    const cancelled = await bookings.findOne({ _id: bookingId, customerId });
    if (cancelled) {
      await notifyUser(database, cancelled.managerId, {
        type: "booking",
        title: "Booking request cancelled",
        message: `${cancelled.customerName} cancelled the pending request for ${cancelled.package.name}.`,
        link: "/dashboard/manager/bookings",
      });
    }
    response.json({ success: true, booking: cancelled ? serializeBooking(cancelled) : null });
  });

  return router;
}
