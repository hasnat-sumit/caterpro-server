import { type Db } from "mongodb";
import { Router } from "express";
import type { AuthMiddleware } from "../middleware/auth.js";
import type { BookingRecord } from "../types/booking.js";
import type { CateringPackage } from "../types/catalog.js";
import { objectIdFrom } from "./booking-utils.js";

type ManagerBookingStats = {
  _id: null;
  totalBookingRequests: number;
  pendingRequests: number;
  confirmedBookings: number;
  completedEvents: number;
  completedAwaitingPayment: number;
  totalRevenueReceived: number;
  successfulTransactions: number;
};

const emptyStats = {
  totalBookingRequests: 0,
  pendingRequests: 0,
  confirmedBookings: 0,
  completedEvents: 0,
  completedAwaitingPayment: 0,
  totalRevenueReceived: 0,
  successfulTransactions: 0,
};

export function createManagerDashboardRouter(database: Db, authorization: AuthMiddleware) {
  const router = Router();

  router.use(authorization.requireAuth, authorization.requireRole("catering_manager"));

  router.get("/summary", async (request, response) => {
    const managerId = objectIdFrom(request.authUser!.id);
    if (!managerId) {
      response.status(401).json({ success: false, message: "Invalid authenticated user" });
      return;
    }

    const [totalCateringPackages, bookingStats] = await Promise.all([
      database.collection<CateringPackage>("cateringPackages").countDocuments({ managerId }),
      database.collection<BookingRecord>("bookings").aggregate<ManagerBookingStats>([
        { $match: { managerId } },
        {
          $group: {
            _id: null,
            totalBookingRequests: { $sum: 1 },
            pendingRequests: {
              $sum: { $cond: [{ $eq: ["$status", "pending"] }, 1, 0] },
            },
            confirmedBookings: {
              $sum: {
                $cond: [
                  { $in: ["$status", ["confirmed", "preparation", "in_progress"]] },
                  1,
                  0,
                ],
              },
            },
            completedEvents: {
              $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] },
            },
            completedAwaitingPayment: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $eq: ["$status", "completed"] },
                      { $ne: ["$paymentStatus", "paid"] },
                    ],
                  },
                  1,
                  0,
                ],
              },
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
            successfulTransactions: {
              $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, 1, 0] },
            },
          },
        },
      ]).toArray(),
    ]);

    const stats = bookingStats[0] ?? { _id: null, ...emptyStats };
    response.json({
      success: true,
      stats: {
        totalCateringPackages,
        totalBookingRequests: stats.totalBookingRequests,
        pendingRequests: stats.pendingRequests,
        confirmedBookings: stats.confirmedBookings,
        completedEvents: stats.completedEvents,
        completedAwaitingPayment: stats.completedAwaitingPayment,
        totalRevenueReceived: stats.totalRevenueReceived,
        successfulTransactions: stats.successfulTransactions,
      },
    });
  });

  return router;
}
