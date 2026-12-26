import type { Db, Filter, ObjectId } from "mongodb";
import type { BookingRecord, BookingStatus, BookingStatusChange } from "../types/booking.js";
import { notifyUser } from "../notifications.js";

/** The booking workflow. Managers and admins follow the same steps. */
export const ALLOWED_TRANSITIONS: Partial<Record<BookingStatus, BookingStatus[]>> = {
  pending: ["confirmed", "rejected"],
  confirmed: ["preparation"],
  preparation: ["in_progress"],
  in_progress: ["completed"],
};

const STATUS_MESSAGES: Record<BookingStatus, string> = {
  pending: "Your booking request is pending review.",
  confirmed: "Your booking has been confirmed by the catering team. Your approved quotation is ready to download as a PDF from your booking page.",
  rejected: "The catering team could not accept this booking request.",
  preparation: "The catering team has started preparing for your event.",
  in_progress: "Your catering service is now in progress.",
  completed: "Your event is complete. Payment is now available in your dashboard.",
  cancelled: "Your booking has been cancelled.",
};

export function parseNextStatus(value: unknown): BookingStatus | null {
  return value === "confirmed" || value === "rejected" || value === "preparation" ||
    value === "in_progress" || value === "completed"
    ? value
    : null;
}

function statusLabel(status: BookingStatus) {
  return status.replace("_", " ");
}

export type StatusChangeResult =
  | { ok: true; booking: BookingRecord }
  | { ok: false; status: 404 | 409; message: string };

/**
 * Move a booking to its next status, record who did it, and notify the people involved.
 * `scope` limits which bookings the actor may touch (a manager: only their own).
 */
export async function changeBookingStatus(
  database: Db,
  options: {
    bookingId: ObjectId;
    scope: Filter<BookingRecord>;
    nextStatus: BookingStatus;
    actorId: string;
    actorRole: "catering_manager" | "admin";
  },
): Promise<StatusChangeResult> {
  const bookings = database.collection<BookingRecord>("bookings");
  const { bookingId, scope, nextStatus, actorId, actorRole } = options;

  const current = await bookings.findOne({ ...scope, _id: bookingId });
  if (!current) return { ok: false, status: 404, message: "Booking not found" };
  if (!ALLOWED_TRANSITIONS[current.status]?.includes(nextStatus)) {
    return { ok: false, status: 409, message: `A booking cannot move from ${current.status} to ${nextStatus}` };
  }

  const now = new Date();
  const change: BookingStatusChange = { status: nextStatus, actorId, actorRole, changedAt: now };
  const result = await bookings.updateOne(
    { ...scope, _id: bookingId, status: current.status },
    { $set: { status: nextStatus, updatedAt: now }, $push: { statusHistory: change } },
  );
  if (result.modifiedCount === 0) {
    return { ok: false, status: 409, message: "Booking status changed; refresh and try again" };
  }

  const updated = await bookings.findOne({ _id: bookingId });
  if (!updated) return { ok: false, status: 404, message: "Booking not found" };

  const id = bookingId.toHexString();
  const notifications = [
    notifyUser(database, updated.customerId, {
      type: "booking",
      title: nextStatus === "confirmed" ? "Booking confirmed: your quotation is ready" : `Booking ${statusLabel(nextStatus)}`,
      message: `${updated.package.name}: ${STATUS_MESSAGES[nextStatus]}`,
      link: `/dashboard/customer/bookings/${id}`,
    }),
  ];
  if (actorRole === "admin") {
    // Keep the caterer informed when the platform acts on their booking.
    notifications.push(notifyUser(database, updated.managerId, {
      type: "booking",
      title: `Booking ${statusLabel(nextStatus)} by administrator`,
      message: `A CaterPro administrator marked ${updated.customerName}'s booking for ${updated.package.name} as ${statusLabel(nextStatus)}.`,
      link: "/dashboard/manager/bookings",
    }));
  }
  await Promise.all(notifications);
  return { ok: true, booking: updated };
}
