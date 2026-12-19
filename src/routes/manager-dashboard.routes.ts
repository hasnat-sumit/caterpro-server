import { ObjectId, type Db } from "mongodb";
import { Router } from "express";
import type { AuthMiddleware } from "../middleware/auth.js";
import type { BookingRecord } from "../types/booking.js";
import type { CateringPackage } from "../types/catalog.js";
import type { PaymentTransaction } from "../types/payment.js";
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

    const [totalCateringPackages, bookingStats, monthlyRevenue, statusDistribution, popularPackages] = await Promise.all([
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
      database.collection<PaymentTransaction>("transactions").aggregate<{
        _id: { year: number; month: number };
        revenue: number;
        successfulTransactions: number;
      }>([
        { $match: { managerId, status: "paid" } },
        { $group: {
          _id: { year: { $year: "$updatedAt" }, month: { $month: "$updatedAt" } },
          revenue: { $sum: "$amount" },
          successfulTransactions: { $sum: 1 },
        } },
        { $sort: { "_id.year": 1, "_id.month": 1 } },
      ]).toArray(),
      database.collection<BookingRecord>("bookings").aggregate<{ _id: string; count: number }>([
        { $match: { managerId } },
        { $group: { _id: "$status", count: { $sum: 1 } } },
        { $sort: { count: -1 } },
      ]).toArray(),
      database.collection<BookingRecord>("bookings").aggregate<{
        _id: ObjectId;
        packageName: string;
        bookingCount: number;
      }>([
        { $match: { managerId } },
        { $group: { _id: "$packageId", packageName: { $first: "$package.name" }, bookingCount: { $sum: 1 } } },
        { $sort: { bookingCount: -1, packageName: 1 } },
        { $limit: 5 },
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
        monthlyRevenue: monthlyRevenue.map((item) => ({ year: item._id.year, month: item._id.month, revenue: item.revenue, successfulTransactions: item.successfulTransactions })),
        statusDistribution: statusDistribution.map((item) => ({ status: item._id, count: item.count })),
        popularPackages: popularPackages.map((item) => ({ packageId: item._id.toHexString(), packageName: item.packageName, bookingCount: item.bookingCount })),
      },
    });
  });

  return router;
}
