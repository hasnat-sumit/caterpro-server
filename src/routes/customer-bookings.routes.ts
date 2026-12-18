import { ObjectId, type Db } from "mongodb";
import { Router } from "express";
import type { AuthMiddleware } from "../middleware/auth.js";
import type { CateringCategory, CateringPackage } from "../types/catalog.js";
import type { BookingRecord, BookingStatusChange } from "../types/booking.js";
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
    response.json({ success: true, booking: cancelled ? serializeBooking(cancelled) : null });
  });

  return router;
}
