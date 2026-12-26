import Stripe from "stripe";
import type { Db } from "mongodb";
import type { BookingRecord } from "./types/booking.js";
import type { PaymentTransaction } from "./types/payment.js";

export function stripeClient(): Stripe | null {
  const secretKey = process.env.STRIPE_SECRET_KEY;
  return secretKey ? new Stripe(secretKey) : null;
}

/** Refund a paid transaction in full. Returns true when Stripe accepted the refund. */
export async function refundTransaction(database: Db, transaction: PaymentTransaction, reason: string): Promise<boolean> {
  const stripe = stripeClient();
  if (!stripe || !transaction.gatewayValId) return false;
  try {
    await stripe.refunds.create(
      { payment_intent: transaction.gatewayValId, reason: "requested_by_customer", metadata: { tranId: transaction.tranId, note: reason.slice(0, 450) } },
      // The same refund is never created twice, even if this runs again.
      { idempotencyKey: `refund-${transaction.tranId}` },
    );
  } catch (error) {
    console.error("Stripe refund failed:", error instanceof Error ? error.message : error);
    return false;
  }
  // The charge.refunded webhook records this too; mark it now so the UI is right immediately.
  const now = new Date();
  await database.collection<PaymentTransaction>("transactions").updateOne(
    { tranId: transaction.tranId, status: "paid" },
    { $set: { status: "refunded", updatedAt: now } },
  );
  await database.collection<BookingRecord>("bookings").updateOne(
    { _id: transaction.bookingId, paymentStatus: "paid" },
    { $set: { paymentStatus: "refunded", updatedAt: now } },
  );
  return true;
}

/**
 * Called when a booking is cancelled: closes an open checkout so it can no longer be
 * paid, and refunds a payment that was already made in advance.
 */
export async function settlePaymentsForCancelledBooking(database: Db, booking: BookingRecord): Promise<{ refunded: boolean }> {
  const transactions = database.collection<PaymentTransaction>("transactions");
  const stripe = stripeClient();

  if (booking.paymentAttemptId) {
    const open = await transactions.findOne({ tranId: booking.paymentAttemptId, status: "pending" });
    if (open?.stripeSessionId && stripe) {
      try {
        await stripe.checkout.sessions.expire(open.stripeSessionId);
      } catch {
        // Already expired or completed; the webhook handles the outcome.
      }
    }
    if (open) {
      await transactions.updateOne({ tranId: open.tranId, status: "pending" }, { $set: { status: "failed", updatedAt: new Date() } });
    }
    await database.collection<BookingRecord>("bookings").updateOne(
      { _id: booking._id, paymentAttemptId: booking.paymentAttemptId },
      { $unset: { paymentAttemptId: "" } },
    );
  }

  if (booking.paymentStatus === "paid") {
    const paid = await transactions.findOne({ bookingId: booking._id, status: "paid" }, { sort: { updatedAt: -1 } });
    if (paid) return { refunded: await refundTransaction(database, paid, "Booking cancelled by CaterPro") };
  }
  return { refunded: false };
}
