import type { ObjectId } from "mongodb";
import type { PackageMenuItem } from "./catalog.js";

export const BOOKING_STATUSES = [
  "pending",
  "confirmed",
  "rejected",
  "preparation",
  "in_progress",
  "completed",
  "cancelled",
] as const;

export type BookingStatus = (typeof BOOKING_STATUSES)[number];
export type PaymentStatus = "pending" | "paid" | "failed" | "refunded";

export type BookingStatusChange = {
  status: BookingStatus;
  actorId: string;
  actorRole: "customer" | "catering_manager" | "admin";
  changedAt: Date;
};

export type BookingReview = {
  rating: number;
  comment: string;
  createdAt: Date;
};

export type BookingPackageSnapshot = {
  name: string;
  description: string;
  categoryName: string | null;
  images: string[];
  pricePerPerson: number;
  minimumGuests: number;
  menuItems: PackageMenuItem[];
  additionalInfo: string;
};

export type BookingManagerSnapshot = {
  name: string;
  businessName: string;
  businessPhone: string;
  businessAddress: string;
  businessEmail: string;
};

export type BookingRecord = {
  _id: ObjectId;
  customerId: ObjectId;
  customerName: string;
  customerEmail: string;
  managerId: ObjectId;
  manager?: BookingManagerSnapshot;
  packageId: ObjectId;
  package: BookingPackageSnapshot;
  eventDate: string;
  eventLocation: string;
  guestCount: number;
  specialRequirements: string;
  pricePerPerson: number;
  totalAmount: number;
  status: BookingStatus;
  paymentStatus: PaymentStatus;
  paymentAttemptId?: string;
  review?: BookingReview;
  statusHistory: BookingStatusChange[];
  createdAt: Date;
  updatedAt: Date;
};
