import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { ObjectId, type Db, type Filter } from "mongodb";
import { Router, type Request } from "express";
import Stripe from "stripe";
import { getApiPublicURL, getClientOrigins } from "../auth.js";
import type { AuthMiddleware } from "../middleware/auth.js";
import { notifyUser } from "../notifications.js";
import type { BookingRecord, BookingStatus } from "../types/booking.js";
import { refundTransaction, stripeClient } from "../stripe.js";
import type { PaymentTransaction, TransactionStatus } from "../types/payment.js";

/** Bookings the caterer has accepted can be paid: in advance or after the event. */
const PAYABLE_STATUSES: readonly BookingStatus[] = ["confirmed", "preparation", "in_progress", "completed"];

type CallbackResult = { ok: boolean; tranId: string; bookingId?: string; message: string };

type PaidDetails = {
  stripeSessionId: string;
  gatewayValId?: string;
  paymentMethod?: string;
  bankTransactionId?: string;
};

function apiPublicUrl() {
  return getApiPublicURL();
}

function clientUrl() {
  return getClientOrigins()[0];
}

function callbackSignature(tranId: string) {
  return createHmac("sha256", process.env.BETTER_AUTH_SECRET || "").update(tranId).digest("hex");
}

function hasValidCallbackSignature(request: Request, tranId: string) {
  const signature = typeof request.query.token === "string" ? request.query.token : "";
  const expected = callbackSignature(tranId);
  if (!signature || signature.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
}

function queryValue(request: Request, key: string) {
  const value = request.query[key];
  return typeof value === "string" ? value : "";
}

function amountInSmallestUnit(amount: number) {
  return Math.round(amount * 100);
}

function isSessionPaidForTransaction(session: Stripe.Checkout.Session, transaction: PaymentTransaction) {
  return (
    session.client_reference_id === transaction.tranId &&
    session.payment_status === "paid" &&
    session.amount_total === amountInSmallestUnit(transaction.amount) &&
    (session.currency ?? "").toLowerCase() === transaction.currency.toLowerCase()
  );
}

async function paidDetailsFromSession(stripe: Stripe, session: Stripe.Checkout.Session): Promise<PaidDetails> {
  const details: PaidDetails = { stripeSessionId: session.id };
  const paymentIntent = session.payment_intent;
  const intentId = typeof paymentIntent === "string" ? paymentIntent : paymentIntent?.id;
  if (!intentId) return details;
  details.gatewayValId = intentId;
  try {
    const intent = await stripe.paymentIntents.retrieve(intentId, { expand: ["latest_charge"] });
    const latestCharge = intent.latest_charge;
    if (latestCharge && typeof latestCharge !== "string") {
      details.bankTransactionId = latestCharge.id;
      const brand = latestCharge.payment_method_details?.card?.brand;
      if (brand) details.paymentMethod = brand.charAt(0).toUpperCase() + brand.slice(1);
    }
  } catch {
    // Card metadata is optional; payment confirmation does not depend on it.
  }
  return details;
}

function serializeTransaction(transaction: PaymentTransaction) {
  return {
    ...transaction,
    _id: transaction._id.toHexString(),
    bookingId: transaction.bookingId.toHexString(),
    customerId: transaction.customerId.toHexString(),
    managerId: transaction.managerId.toHexString(),
  };
}

export function createPaymentRouter(database: Db, authorization: AuthMiddleware) {
  const router = Router();
  const bookings = database.collection<BookingRecord>("bookings");
  const transactions = database.collection<PaymentTransaction>("transactions");

  async function failPendingTransaction(transaction: PaymentTransaction): Promise<void> {
    const failed = await transactions.updateOne(
      { tranId: transaction.tranId, status: "pending" },
      { $set: { status: "failed", updatedAt: new Date() } },
    );
    if (!failed.modifiedCount) return;
    await bookings.updateOne(
      { _id: transaction.bookingId, paymentAttemptId: transaction.tranId },
      { $unset: { paymentAttemptId: "" }, $set: { paymentStatus: "failed", updatedAt: new Date() } },
    );
  }

  async function confirmPayment(transaction: PaymentTransaction, details: PaidDetails): Promise<CallbackResult> {
    const tranId = transaction.tranId;
    const bookingId = transaction.bookingId.toHexString();
    if (transaction.status === "paid") {
      return { ok: true, tranId, bookingId, message: "Payment already confirmed" };
    }
    if (transaction.status !== "pending") {
      return { ok: false, tranId, bookingId, message: "Transaction is not pending" };
    }

    const bookingUpdated = await bookings.updateOne(
      {
        _id: transaction.bookingId,
        customerId: transaction.customerId,
        status: { $in: [...PAYABLE_STATUSES] },
        paymentStatus: { $ne: "paid" },
        paymentAttemptId: tranId,
      },
      { $set: { paymentStatus: "paid", updatedAt: new Date() }, $unset: { paymentAttemptId: "" } },
    );
    if (!bookingUpdated.modifiedCount) {
      // The webhook and the browser redirect can confirm the same session at
      // the same time; treat an already-paid booking as a successful replay.
      const current = await bookings.findOne({ _id: transaction.bookingId }, { projection: { paymentStatus: 1, status: 1 } });
      if (current?.paymentStatus !== "paid") {
        if (current && (current.status === "cancelled" || current.status === "rejected")) {
          // The booking was cancelled while the customer was paying: record the
          // payment and give the money straight back.
          await transactions.updateOne(
            { tranId, status: "pending" },
            { $set: { status: "paid", stripeSessionId: details.stripeSessionId, ...(details.gatewayValId ? { gatewayValId: details.gatewayValId } : {}), updatedAt: new Date() } },
          );
          const refunded = await refundTransaction(database, { ...transaction, ...details, status: "paid" }, "Booking was cancelled during checkout");
          await bookings.updateOne({ _id: transaction.bookingId, paymentAttemptId: tranId }, { $unset: { paymentAttemptId: "" } });
          await notifyUser(database, transaction.customerId, {
            type: "payment",
            title: refunded ? "Payment refunded" : "Payment needs a refund",
            message: refunded
              ? `This booking was cancelled, so your payment of BDT ${transaction.amount} has been refunded to your card.`
              : `This booking was cancelled after you paid BDT ${transaction.amount}. CaterPro will refund you shortly.`,
            link: `/dashboard/customer/bookings/${bookingId}`,
          });
          return { ok: false, tranId, bookingId, message: "This booking was cancelled, so the payment was refunded" };
        }
        return { ok: false, tranId, bookingId, message: "Booking is not eligible for payment confirmation" };
      }
    }

    const marked = await transactions.updateOne(
      { tranId, status: "pending" },
      {
        $set: {
          status: "paid",
          stripeSessionId: details.stripeSessionId,
          ...(details.gatewayValId ? { gatewayValId: details.gatewayValId } : {}),
          ...(details.paymentMethod ? { paymentMethod: details.paymentMethod } : {}),
          ...(details.bankTransactionId ? { bankTransactionId: details.bankTransactionId } : {}),
          updatedAt: new Date(),
        },
      },
    );
    if (marked.modifiedCount) {
      await Promise.all([
        notifyUser(database, transaction.customerId, {
          type: "payment",
          title: "Payment confirmed",
          message: `Your payment of BDT ${transaction.amount} was verified successfully. Thank you!`,
          link: `/dashboard/customer/bookings/${bookingId}`,
        }),
        notifyUser(database, transaction.managerId, {
          type: "payment",
          title: "Payment received",
          message: `${transaction.customerName} paid BDT ${transaction.amount} for their booking.`,
          link: "/dashboard/manager/payments",
        }),
      ]);
    }
    return { ok: true, tranId, bookingId, message: "Payment verified" };
  }

  /**
   * A customer can abandon Stripe Checkout without returning to the cancel URL,
   * which would otherwise leave the booking locked to that attempt. Resolve the
   * earlier attempt against Stripe: resume an open session, confirm a paid one,
   * or release the lock so a fresh checkout can start.
   */
  async function resolvePreviousAttempt(
    stripe: Stripe,
    attemptId: string,
  ): Promise<{ kind: "released" } | { kind: "resume"; checkoutUrl: string } | { kind: "paid" } | { kind: "busy" }> {
    const previous = await transactions.findOne({ tranId: attemptId });
    if (!previous || previous.status !== "pending") {
      await bookings.updateOne({ paymentAttemptId: attemptId }, { $unset: { paymentAttemptId: "" } });
      return previous?.status === "paid" ? { kind: "paid" } : { kind: "released" };
    }
    if (!previous.stripeSessionId) {
      // The session may still be being created by a concurrent request.
      if (Date.now() - previous.createdAt.getTime() < 2 * 60 * 1000) return { kind: "busy" };
      await failPendingTransaction(previous);
      return { kind: "released" };
    }
    try {
      const session = await stripe.checkout.sessions.retrieve(previous.stripeSessionId);
      if (session.status === "open" && session.url) {
        return { kind: "resume", checkoutUrl: session.url };
      }
      if (isSessionPaidForTransaction(session, previous)) {
        const result = await confirmPayment(previous, await paidDetailsFromSession(stripe, session));
        if (result.ok) return { kind: "paid" };
      }
      await failPendingTransaction(previous);
      return { kind: "released" };
    } catch (error) {
      // The session no longer exists for this key, e.g. after switching between
      // live and test keys. It can never be paid, so free the booking.
      const missing = typeof error === "object" && error !== null &&
        ((error as { code?: unknown }).code === "resource_missing" || (error as { statusCode?: unknown }).statusCode === 404);
      if (missing) {
        await failPendingTransaction(previous);
        return { kind: "released" };
      }
      console.error("Could not resolve previous Stripe attempt:", error instanceof Error ? error.message : error);
      return { kind: "busy" };
    }
  }

  router.post("/customer/bookings/:bookingId", authorization.requireAuth, authorization.requireRole("customer"), async (request, response) => {
    const customerId = ObjectId.isValid(request.authUser!.id) ? new ObjectId(request.authUser!.id) : null;
    const bookingIdRaw = String(request.params.bookingId);
    const bookingId = ObjectId.isValid(bookingIdRaw) ? new ObjectId(bookingIdRaw) : null;
    if (!customerId || !bookingId) {
      response.status(404).json({ success: false, message: "Booking not found" });
      return;
    }
    const stripe = stripeClient();
    if (!stripe) {
      response.status(503).json({ success: false, message: "Online payment is not configured yet" });
      return;
    }
    const booking = await bookings.findOne({ _id: bookingId, customerId });
    if (!booking) {
      response.status(404).json({ success: false, message: "Booking not found" });
      return;
    }
    // Customers may pay in advance once the caterer confirms, or after the event.
    if (!PAYABLE_STATUSES.includes(booking.status)) {
      response.status(409).json({ success: false, message: "Payment opens once the catering team confirms your booking" });
      return;
    }
    if (booking.paymentStatus === "paid") {
      response.status(409).json({ success: false, message: "This booking has already been paid" });
      return;
    }
    const amount = amountInSmallestUnit(booking.totalAmount);
    if (!Number.isSafeInteger(amount) || amount < 50) {
      response.status(409).json({ success: false, message: "This booking amount is not supported for online payment" });
      return;
    }

    if (booking.paymentAttemptId) {
      const resolution = await resolvePreviousAttempt(stripe, booking.paymentAttemptId);
      if (resolution.kind === "resume") {
        response.status(200).json({ success: true, tranId: booking.paymentAttemptId, checkoutUrl: resolution.checkoutUrl });
        return;
      }
      if (resolution.kind === "paid") {
        response.status(409).json({ success: false, message: "This booking has already been paid" });
        return;
      }
      if (resolution.kind === "busy") {
        response.status(409).json({ success: false, message: "A payment attempt is already in progress. Please try again in a moment." });
        return;
      }
    }

    const tranId = `CP-${randomUUID()}`;
    const now = new Date();
    const locked = await bookings.updateOne(
      {
        _id: bookingId,
        customerId,
        status: { $in: [...PAYABLE_STATUSES] },
        paymentStatus: { $ne: "paid" },
        paymentAttemptId: { $exists: false },
      },
      { $set: { paymentAttemptId: tranId, updatedAt: now } },
    );
    if (!locked.modifiedCount) {
      response.status(409).json({ success: false, message: "A payment attempt is already in progress" });
      return;
    }

    const managerAccount = await database.collection("user").findOne({ _id: booking.managerId }, { projection: { name: 1, businessName: 1 } });
    const transaction: PaymentTransaction = {
      _id: new ObjectId(),
      tranId,
      bookingId,
      customerId,
      managerId: booking.managerId,
      customerName: booking.customerName,
      customerEmail: booking.customerEmail,
      managerName: managerAccount && typeof managerAccount.businessName === "string" && managerAccount.businessName
        ? managerAccount.businessName
        : managerAccount && typeof managerAccount.name === "string" ? managerAccount.name : "Catering manager",
      amount: booking.totalAmount,
      currency: "BDT",
      provider: "stripe",
      status: "pending",
      createdAt: now,
      updatedAt: now,
    };
    await transactions.insertOne(transaction);

    const callbackBase = `${apiPublicUrl()}/api/payments/stripe`;
    const callbackToken = callbackSignature(tranId);
    try {
      const session = await stripe.checkout.sessions.create({
        mode: "payment",
        allowed_payment_method_types: ["card"],
        // Stripe's minimum lifetime; abandoned sessions release the booking sooner.
        expires_at: Math.floor(Date.now() / 1000) + 31 * 60,
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: "bdt",
              unit_amount: amount,
              product_data: {
                name: booking.package.name.slice(0, 250),
                description: `Catering booking for ${booking.eventDate} · ${booking.guestCount} guests`,
              },
            },
          },
        ],
        customer_email: booking.customerEmail,
        client_reference_id: tranId,
        metadata: {
          tranId,
          bookingId: bookingId.toHexString(),
        },
        success_url: `${callbackBase}/success?session_id={CHECKOUT_SESSION_ID}&tran_id=${encodeURIComponent(tranId)}&token=${callbackToken}`,
        cancel_url: `${callbackBase}/cancel?tran_id=${encodeURIComponent(tranId)}&token=${callbackToken}`,
      });
      if (!session.url || !session.url.startsWith("https://")) {
        throw new Error("Stripe did not return a hosted checkout URL");
      }
      await transactions.updateOne(
        { tranId },
        { $set: { stripeSessionId: session.id, updatedAt: new Date() } },
      );
      response.status(201).json({ success: true, tranId, checkoutUrl: session.url });
    } catch (error) {
      console.error("Stripe checkout session creation failed:", error instanceof Error ? error.message : error);
      await failPendingTransaction(transaction);
      response.status(502).json({ success: false, message: "Payment gateway could not start checkout" });
    }
  });

  router.get("/stripe/success", async (request, response) => {
    const tranId = queryValue(request, "tran_id");
    const sessionId = queryValue(request, "session_id");
    const redirect = (bookingId: string | undefined, outcome: "success" | "failed") => {
      const target = bookingId
        ? `${clientUrl()}/dashboard/customer/bookings/${encodeURIComponent(bookingId)}?payment=${outcome}`
        : `${clientUrl()}/dashboard/customer/bookings?payment=${outcome}`;
      response.redirect(303, target);
    };

    if (!tranId || !hasValidCallbackSignature(request, tranId)) {
      response.status(403).json({ success: false, message: "Invalid payment callback" });
      return;
    }
    const transaction = await transactions.findOne({ tranId });
    if (!transaction) {
      redirect(undefined, "failed");
      return;
    }
    const bookingId = transaction.bookingId.toHexString();
    if (transaction.status === "paid") {
      redirect(bookingId, "success");
      return;
    }
    if (transaction.status !== "pending") {
      redirect(bookingId, "failed");
      return;
    }
    const stripe = stripeClient();
    if (!stripe || !sessionId) {
      await failPendingTransaction(transaction);
      redirect(bookingId, "failed");
      return;
    }
    try {
      const session = await stripe.checkout.sessions.retrieve(sessionId);
      if (!isSessionPaidForTransaction(session, transaction)) {
        await failPendingTransaction(transaction);
        redirect(bookingId, "failed");
        return;
      }
      const details = await paidDetailsFromSession(stripe, session);
      const result = await confirmPayment(transaction, details);
      redirect(bookingId, result.ok ? "success" : "failed");
    } catch (error) {
      console.error("Stripe payment verification failed:", error instanceof Error ? error.message : error);
      // Leave the transaction pending: the webhook can still confirm it later.
      redirect(bookingId, "failed");
    }
  });

  router.get("/stripe/cancel", async (request, response) => {
    const tranId = queryValue(request, "tran_id");
    if (!tranId || !hasValidCallbackSignature(request, tranId)) {
      response.status(403).json({ success: false, message: "Invalid payment callback" });
      return;
    }
    const transaction = await transactions.findOne({ tranId });
    const bookingId = transaction?.bookingId.toHexString();
    if (transaction) await failPendingTransaction(transaction);
    const target = bookingId
      ? `${clientUrl()}/dashboard/customer/bookings/${encodeURIComponent(bookingId)}?payment=cancelled`
      : `${clientUrl()}/dashboard/customer/bookings?payment=cancelled`;
    response.redirect(303, target);
  });

  router.post("/stripe/webhook", async (request, response) => {
    const stripe = stripeClient();
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
    const signature = request.headers["stripe-signature"];
    if (!stripe || !webhookSecret) {
      response.status(503).json({ success: false, message: "Stripe webhook is not configured" });
      return;
    }
    if (typeof signature !== "string") {
      response.status(400).json({ success: false, message: "Missing Stripe signature" });
      return;
    }
    let event: Stripe.Event;
    try {
      const payload = Buffer.isBuffer(request.body)
        ? request.body
        : Buffer.from(typeof request.body === "string" ? request.body : JSON.stringify(request.body ?? {}));
      event = stripe.webhooks.constructEvent(payload, signature, webhookSecret);
    } catch {
      response.status(400).json({ success: false, message: "Invalid Stripe webhook signature" });
      return;
    }

    try {
      if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
        const session = event.data.object as Stripe.Checkout.Session;
        const tranId = session.client_reference_id ?? session.metadata?.tranId ?? "";
        if (tranId) {
          const transaction = await transactions.findOne({ tranId });
          if (transaction && transaction.status === "pending" && session.payment_status === "paid") {
            if (isSessionPaidForTransaction(session, transaction)) {
              const details = await paidDetailsFromSession(stripe, session);
              await confirmPayment(transaction, details);
            } else {
              console.warn(`Stripe session ${session.id} did not match transaction ${tranId}`);
              await failPendingTransaction(transaction);
            }
          }
        }
      } else if (event.type === "charge.refunded") {
        // Refunds are issued from the Stripe dashboard; only a fully refunded,
        // signature-verified charge moves a paid transaction to "refunded".
        const charge = event.data.object as Stripe.Charge;
        const intentId = typeof charge.payment_intent === "string" ? charge.payment_intent : charge.payment_intent?.id;
        if (charge.refunded) {
          const transaction = await transactions.findOne({
            status: "paid",
            $or: [{ bankTransactionId: charge.id }, ...(intentId ? [{ gatewayValId: intentId }] : [])],
          });
          if (transaction) {
            const marked = await transactions.updateOne(
              { _id: transaction._id, status: "paid" },
              { $set: { status: "refunded", updatedAt: new Date() } },
            );
            if (marked.modifiedCount) {
              await bookings.updateOne(
                { _id: transaction.bookingId, paymentStatus: "paid" },
                { $set: { paymentStatus: "refunded", updatedAt: new Date() } },
              );
              await notifyUser(database, transaction.customerId, {
                type: "payment",
                title: "Payment refunded",
                message: `Your payment of BDT ${transaction.amount} has been refunded to your original payment method.`,
                link: `/dashboard/customer/bookings/${transaction.bookingId.toHexString()}`,
              });
            }
          }
        }
      } else if (event.type === "checkout.session.expired" || event.type === "checkout.session.async_payment_failed") {
        const session = event.data.object as Stripe.Checkout.Session;
        const tranId = session.client_reference_id ?? session.metadata?.tranId ?? "";
        if (tranId) {
          const transaction = await transactions.findOne({ tranId });
          if (transaction && transaction.status === "pending") {
            await failPendingTransaction(transaction);
          }
        }
      }
    } catch (error) {
      console.error("Stripe webhook handling failed:", error instanceof Error ? error.message : error);
      response.status(500).json({ success: false, message: "Webhook handling failed" });
      return;
    }

    response.json({ received: true });
  });

  router.get("/customer/transactions", authorization.requireAuth, authorization.requireRole("customer"), async (request, response) => {
    if (!ObjectId.isValid(request.authUser!.id)) {
      response.status(401).json({ success: false, message: "Invalid authenticated user" });
      return;
    }
    const results = await transactions.find({ customerId: new ObjectId(request.authUser!.id) }).sort({ createdAt: -1 }).toArray();
    response.json({ success: true, transactions: results.map(serializeTransaction) });
  });

  router.get("/manager/transactions", authorization.requireAuth, authorization.requireRole("catering_manager"), async (request, response) => {
    if (!ObjectId.isValid(request.authUser!.id)) {
      response.status(401).json({ success: false, message: "Invalid authenticated user" });
      return;
    }
    const results = await transactions.find({ managerId: new ObjectId(request.authUser!.id) }).sort({ createdAt: -1 }).toArray();
    response.json({ success: true, transactions: results.map(serializeTransaction) });
  });

  router.get("/admin/transactions", authorization.requireAuth, authorization.requireRole("admin"), async (request, response) => {
    const statusParam = typeof request.query.status === "string" ? request.query.status : "";
    if (statusParam && !["pending", "paid", "failed", "refunded"].includes(statusParam)) {
      response.status(400).json({ success: false, message: "Invalid transaction status" });
      return;
    }
    const status = statusParam as TransactionStatus | "";
    const filter: Filter<PaymentTransaction> = status ? { status } : {};
    const results = await transactions.find(filter).sort({ createdAt: -1 }).limit(200).toArray();
    response.json({ success: true, transactions: results.map(serializeTransaction) });
  });

  return router;
}
