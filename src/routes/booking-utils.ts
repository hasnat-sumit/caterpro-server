import { ObjectId } from "mongodb";
import type { BookingRecord } from "../types/booking.js";

export function objectIdFrom(value: string): ObjectId | null {
  return ObjectId.isValid(value) ? new ObjectId(value) : null;
}

export function parseEventDate(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) return null;
  if (value <= new Date().toISOString().slice(0, 10)) return null;
  return value;
}

export function serializeBooking(booking: BookingRecord) {
  return {
    ...booking,
    _id: booking._id.toHexString(),
    customerId: booking.customerId.toHexString(),
    managerId: booking.managerId.toHexString(),
    packageId: booking.packageId.toHexString(),
  };
}
