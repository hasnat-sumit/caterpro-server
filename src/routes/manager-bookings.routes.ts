import { type Db } from "mongodb";
import { Router } from "express";
import type { AuthMiddleware } from "../middleware/auth.js";
import type { BookingRecord } from "../types/booking.js";
import { changeBookingStatus, parseNextStatus } from "./booking-status.js";
import { objectIdFrom, serializeBooking } from "./booking-utils.js";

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
    const nextStatus = parseNextStatus(request.body?.status);
    if (!nextStatus) {
      response.status(400).json({ success: false, message: "Invalid booking status" });
      return;
    }
    const result = await changeBookingStatus(database, {
      bookingId,
      scope: { managerId },
      nextStatus,
      actorId: request.authUser!.id,
      actorRole: "catering_manager",
    });
    if (!result.ok) {
      response.status(result.status).json({ success: false, message: result.message });
      return;
    }
    response.json({ success: true, booking: serializeBooking(result.booking) });
  });

  return router;
}
