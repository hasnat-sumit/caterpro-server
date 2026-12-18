import { type Db } from "mongodb";
import { Router } from "express";
import type { AuthMiddleware } from "../middleware/auth.js";
import type { BookingRecord, BookingStatus, BookingStatusChange } from "../types/booking.js";
import { objectIdFrom, serializeBooking } from "./booking-utils.js";

const allowedTransitions: Partial<Record<BookingStatus, BookingStatus[]>> = {
  pending: ["confirmed", "rejected"],
  confirmed: ["preparation"],
  preparation: ["in_progress"],
  in_progress: ["completed"],
};

export function createManagerBookingsRouter(database: Db, authorization: AuthMiddleware) {
  const router = Router();
  const bookings = database.collection<BookingRecord>("bookings");

  router.use(authorization.requireAuth, authorization.requireRole("catering_manager"));

  router.get("/", async (request, response) => {
    const managerId = objectIdFrom(request.authUser!.id);
    if (!managerId) {
      response.status(401).json({ success: false, message: "Invalid authenticated user" });
      return;
    }
    const results = await bookings.find({ managerId }).sort({ createdAt: -1 }).toArray();
    response.json({ success: true, bookings: results.map(serializeBooking) });
  });

  router.get("/:bookingId", async (request, response) => {
    const bookingId = objectIdFrom(String(request.params.bookingId));
    const managerId = objectIdFrom(request.authUser!.id);
    if (!bookingId || !managerId) {
      response.status(404).json({ success: false, message: "Booking not found" });
      return;
    }
    const booking = await bookings.findOne({ _id: bookingId, managerId });
    if (!booking) {
      response.status(404).json({ success: false, message: "Booking not found" });
      return;
    }
    response.json({ success: true, booking: serializeBooking(booking) });
  });

  router.patch("/:bookingId/status", async (request, response) => {
    const bookingId = objectIdFrom(String(request.params.bookingId));
    const managerId = objectIdFrom(request.authUser!.id);
    if (!bookingId || !managerId) {
      response.status(404).json({ success: false, message: "Booking not found" });
      return;
    }

    const requestedStatus = request.body?.status;
    const nextStatus: BookingStatus | null =
      requestedStatus === "confirmed" || requestedStatus === "rejected" ||
      requestedStatus === "preparation" || requestedStatus === "in_progress" ||
      requestedStatus === "completed"
        ? requestedStatus
        : null;
    if (!nextStatus) {
      response.status(400).json({ success: false, message: "Invalid booking status" });
      return;
    }

    const current = await bookings.findOne({ _id: bookingId, managerId });
    if (!current) {
      response.status(404).json({ success: false, message: "Booking not found" });
      return;
    }
    if (!allowedTransitions[current.status]?.includes(nextStatus)) {
      response.status(409).json({
        success: false,
        message: `A booking cannot move from ${current.status} to ${nextStatus}`,
      });
      return;
    }

    const now = new Date();
    const change: BookingStatusChange = {
      status: nextStatus,
      actorId: request.authUser!.id,
      actorRole: "catering_manager",
      changedAt: now,
    };
    const result = await bookings.updateOne(
      { _id: bookingId, managerId, status: current.status },
      {
        $set: { status: nextStatus, updatedAt: now },
        $push: { statusHistory: change },
      },
    );
    if (result.modifiedCount === 0) {
      response.status(409).json({ success: false, message: "Booking status changed; refresh and try again" });
      return;
    }

    const updated = await bookings.findOne({ _id: bookingId, managerId });
    response.json({ success: true, booking: updated ? serializeBooking(updated) : null });
  });

  return router;
}
