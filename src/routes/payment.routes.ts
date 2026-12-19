import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { ObjectId, type Db, type Filter } from "mongodb";
import { Router, type Request, type Response } from "express";
import type { AuthMiddleware } from "../middleware/auth.js";
import { notifyUser } from "../notifications.js";
import type { BookingRecord } from "../types/booking.js";
import type { PaymentTransaction, TransactionStatus } from "../types/payment.js";

type CallbackResult = { ok: boolean; tranId: string; bookingId?: string; message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function apiPublicUrl() {
  return (process.env.API_PUBLIC_URL || process.env.BETTER_AUTH_URL || "http://localhost:5000").replace(/\/$/, "");
}

function clientUrl() {
  return (process.env.CLIENT_URL || "http://localhost:3000").replace(/\/$/, "");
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

function gatewayRoot() {
  return process.env.SSLCOMMERZ_SANDBOX === "false"
    ? "https://securepay.sslcommerz.com"
    : "https://sandbox.sslcommerz.com";
}

function credentials() {
  const storeId = process.env.SSLCOMMERZ_STORE_ID;
  const storePassword = process.env.SSLCOMMERZ_STORE_PASSWORD;
  return storeId && storePassword ? { storeId, storePassword } : null;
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

function callbackData(request: Request): Record<string, unknown> {
  return isRecord(request.body) ? request.body : request.query as Record<string, unknown>;
}

export function createPaymentRouter(database: Db, authorization: AuthMiddleware) {
  const router = Router();
  const bookings = database.collection<BookingRecord>("bookings");
  const transactions = database.collection<PaymentTransaction>("transactions");

  router.post("/customer/bookings/:bookingId", authorization.requireAuth, authorization.requireRole("customer"), async (request, response) => {
    const customerId = ObjectId.isValid(request.authUser!.id) ? new ObjectId(request.authUser!.id) : null;
    const bookingIdRaw = String(request.params.bookingId);
    const bookingId = ObjectId.isValid(bookingIdRaw) ? new ObjectId(bookingIdRaw) : null;
    const body: unknown = request.body;
    const phone = isRecord(body) && typeof body.phone === "string" ? body.phone.trim() : "";
    const address = isRecord(body) && typeof body.address === "string" ? body.address.trim() : "";
    const city = isRecord(body) && typeof body.city === "string" ? body.city.trim() : "";
    if (!customerId || !bookingId) {
      response.status(404).json({ success: false, message: "Booking not found" });
      return;
    }
    if (!/^\+?[0-9][0-9\s()-]{7,19}$/.test(phone) || address.length < 5 || address.length > 200 || city.length < 2 || city.length > 80) {
      response.status(400).json({ success: false, message: "Enter a valid phone number, billing address, and city" });
      return;
    }
    const paymentCredentials = credentials();
    if (!paymentCredentials) {
      response.status(503).json({ success: false, message: "Online payment is not configured yet" });
      return;
    }
    const booking = await bookings.findOne({ _id: bookingId, customerId });
    if (!booking) {
      response.status(404).json({ success: false, message: "Booking not found" });
      return;
    }
    if (booking.status !== "completed") {
      response.status(409).json({ success: false, message: "Payment is available after the event is completed" });
      return;
    }
    if (booking.paymentStatus === "paid") {
      response.status(409).json({ success: false, message: "This booking has already been paid" });
      return;
    }

    const tranId = `CP-${randomUUID()}`;
    const now = new Date();
    const locked = await bookings.updateOne(
      {
        _id: bookingId,
        customerId,
        status: "completed",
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
      provider: "sslcommerz",
      status: "pending",
      createdAt: now,
      updatedAt: now,
    };
    await transactions.insertOne(transaction);

    const callbackBase = `${apiPublicUrl()}/api/payments/sslcommerz`;
    const callbackToken = callbackSignature(tranId);
    const params = new URLSearchParams({
      store_id: paymentCredentials.storeId,
      store_passwd: paymentCredentials.storePassword,
      total_amount: String(booking.totalAmount),
      currency: "BDT",
      tran_id: tranId,
      success_url: `${callbackBase}/success?token=${callbackToken}`,
      fail_url: `${callbackBase}/fail?token=${callbackToken}`,
      cancel_url: `${callbackBase}/cancel?token=${callbackToken}`,
      ipn_url: `${callbackBase}/ipn?token=${callbackToken}`,
      shipping_method: "NO",
      product_name: booking.package.name.slice(0, 200),
      product_category: (booking.package.categoryName || "Catering").slice(0, 50),
      product_profile: "general",
      cus_name: booking.customerName.slice(0, 50),
      cus_email: booking.customerEmail.slice(0, 50),
      cus_add1: address.slice(0, 100),
      cus_city: city.slice(0, 50),
      cus_country: "Bangladesh",
      cus_phone: phone.slice(0, 20),
    });

    try {
      const gatewayResponse = await fetch(`${gatewayRoot()}/gwprocess/v4/api.php`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: params,
      });
      const gatewayResult: unknown = await gatewayResponse.json();
      let gatewayPageUrl: URL | null = null;
      if (isRecord(gatewayResult) && typeof gatewayResult.GatewayPageURL === "string") {
        try {
          gatewayPageUrl = new URL(gatewayResult.GatewayPageURL);
        } catch {
          gatewayPageUrl = null;
        }
      }
      if (!gatewayResponse.ok || !gatewayPageUrl || gatewayPageUrl.protocol !== "https:" || !gatewayPageUrl.hostname.endsWith(".sslcommerz.com")) {
        await transactions.updateOne({ tranId, status: "pending" }, { $set: { status: "failed", updatedAt: new Date() } });
        await bookings.updateOne({ _id: bookingId, paymentAttemptId: tranId }, { $unset: { paymentAttemptId: "" }, $set: { updatedAt: new Date() } });
        response.status(502).json({ success: false, message: "Payment gateway could not start checkout" });
        return;
      }
      response.status(201).json({ success: true, tranId, checkoutUrl: gatewayPageUrl.toString() });
    } catch {
      await transactions.updateOne({ tranId, status: "pending" }, { $set: { status: "failed", updatedAt: new Date() } });
      await bookings.updateOne({ _id: bookingId, paymentAttemptId: tranId }, { $unset: { paymentAttemptId: "" }, $set: { updatedAt: new Date() } });
      response.status(502).json({ success: false, message: "Payment gateway is temporarily unavailable" });
    }
  });

  async function processGatewayResult(data: Record<string, unknown>): Promise<CallbackResult> {
    const tranId = typeof data.tran_id === "string" ? data.tran_id : "";
    const transaction = tranId ? await transactions.findOne({ tranId }) : null;
    if (!transaction) return { ok: false, tranId, message: "Transaction not found" };
    if (transaction.status === "paid") return { ok: true, tranId, bookingId: transaction.bookingId.toHexString(), message: "Payment already confirmed" };
    if (transaction.status !== "pending") return { ok: false, tranId, bookingId: transaction.bookingId.toHexString(), message: "Transaction is not pending" };
    const paymentCredentials = credentials();
    const valId = typeof data.val_id === "string" ? data.val_id : "";
    if (!paymentCredentials || !valId) {
      await transactions.updateOne({ tranId, status: "pending" }, { $set: { status: "failed", updatedAt: new Date() } });
      await bookings.updateOne({ _id: transaction.bookingId, paymentAttemptId: tranId }, { $unset: { paymentAttemptId: "" }, $set: { paymentStatus: "failed", updatedAt: new Date() } });
      return { ok: false, tranId, bookingId: transaction.bookingId.toHexString(), message: "Missing gateway validation details" };
    }

    const validationUrl = new URL(`${gatewayRoot()}/validator/api/validationserverAPI.php`);
    validationUrl.search = new URLSearchParams({
      val_id: valId,
      store_id: paymentCredentials.storeId,
      store_passwd: paymentCredentials.storePassword,
      format: "json",
    }).toString();
    let validation: unknown;
    try {
      const validationResponse = await fetch(validationUrl);
      if (!validationResponse.ok) throw new Error("Gateway validation failed");
      validation = await validationResponse.json();
    } catch {
      return { ok: false, tranId, bookingId: transaction.bookingId.toHexString(), message: "Could not validate gateway payment" };
    }
    if (!isRecord(validation) || !["VALID", "VALIDATED"].includes(String(validation.status)) || validation.tran_id !== tranId || Number(validation.amount) !== transaction.amount || validation.currency !== transaction.currency) {
      await transactions.updateOne({ tranId, status: "pending" }, { $set: { status: "failed", updatedAt: new Date() } });
      await bookings.updateOne({ _id: transaction.bookingId, paymentAttemptId: tranId }, { $unset: { paymentAttemptId: "" }, $set: { paymentStatus: "failed", updatedAt: new Date() } });
      return { ok: false, tranId, bookingId: transaction.bookingId.toHexString(), message: "Gateway validation did not match the pending transaction" };
    }

    const paid = await bookings.updateOne(
      { _id: transaction.bookingId, customerId: transaction.customerId, status: "completed", paymentStatus: { $ne: "paid" }, paymentAttemptId: tranId },
      { $set: { paymentStatus: "paid", updatedAt: new Date() }, $unset: { paymentAttemptId: "" } },
    );
    if (!paid.modifiedCount) {
      const current = await bookings.findOne({ _id: transaction.bookingId }, { projection: { paymentStatus: 1 } });
      if (current?.paymentStatus !== "paid") return { ok: false, tranId, bookingId: transaction.bookingId.toHexString(), message: "Booking is not eligible for payment confirmation" };
    }
    await transactions.updateOne({ tranId, status: "pending" }, {
      $set: {
        status: "paid",
        gatewayValId: valId,
        ...(typeof validation.card_type === "string" ? { paymentMethod: validation.card_type } : {}),
        ...(typeof validation.bank_tran_id === "string" ? { bankTransactionId: validation.bank_tran_id } : {}),
        updatedAt: new Date(),
      },
    });
    await Promise.all([
      notifyUser(database, transaction.customerId, {
        type: "payment",
        title: "Payment confirmed",
        message: `Your payment of BDT ${transaction.amount} was verified successfully. Thank you!`,
        link: `/dashboard/customer/bookings/${transaction.bookingId.toHexString()}`,
      }),
      notifyUser(database, transaction.managerId, {
        type: "payment",
        title: "Payment received",
        message: `${transaction.customerName} paid BDT ${transaction.amount} for a completed booking.`,
        link: "/dashboard/manager/payments",
      }),
    ]);
    return { ok: true, tranId, bookingId: transaction.bookingId.toHexString(), message: "Payment verified" };
  }

  async function callback(request: Request, response: Response, mode: "redirect" | "ipn") {
    const data = callbackData(request);
    const tranId = typeof data.tran_id === "string" ? data.tran_id : "";
    if (!hasValidCallbackSignature(request, tranId)) {
      response.status(403).json({ success: false, message: "Invalid payment callback" });
      return;
    }
    const result = await processGatewayResult(data);
    if (mode === "ipn") {
      response.status(result.ok ? 200 : 400).json({ success: result.ok, message: result.message });
      return;
    }
    const outcome = result.ok ? "success" : "failed";
    const returnUrl = result.bookingId
      ? `${clientUrl()}/dashboard/customer/bookings/${encodeURIComponent(result.bookingId)}?payment=${outcome}`
      : `${clientUrl()}/dashboard/customer/bookings?payment=${outcome}`;
    response.redirect(303, returnUrl);
  }

  router.post("/sslcommerz/success", async (request, response) => callback(request, response, "redirect"));
  router.post("/sslcommerz/fail", async (request, response) => {
    const data = callbackData(request);
    const tranId = typeof data.tran_id === "string" ? data.tran_id : "";
    if (!hasValidCallbackSignature(request, tranId)) {
      response.status(403).json({ success: false, message: "Invalid payment callback" });
      return;
    }
    const transaction = tranId ? await transactions.findOne({ tranId, status: "pending" }) : null;
    if (transaction) {
      await Promise.all([
        transactions.updateOne({ tranId, status: "pending" }, { $set: { status: "failed", updatedAt: new Date() } }),
        bookings.updateOne({ _id: transaction.bookingId, paymentAttemptId: tranId }, { $unset: { paymentAttemptId: "" }, $set: { paymentStatus: "failed", updatedAt: new Date() } }),
        notifyUser(database, transaction.customerId, {
          type: "payment",
          title: "Payment not completed",
          message: "Your payment was not completed. You can try again from your booking details.",
          link: `/dashboard/customer/bookings/${transaction.bookingId.toHexString()}`,
        }),
      ]);
    }
    response.redirect(303, `${clientUrl()}/dashboard/customer/bookings?payment=failed`);
  });
  router.post("/sslcommerz/cancel", async (request, response) => {
    const data = callbackData(request);
    const tranId = typeof data.tran_id === "string" ? data.tran_id : "";
    if (!hasValidCallbackSignature(request, tranId)) {
      response.status(403).json({ success: false, message: "Invalid payment callback" });
      return;
    }
    const transaction = tranId ? await transactions.findOne({ tranId, status: "pending" }) : null;
    if (transaction) {
      await Promise.all([
        transactions.updateOne({ tranId, status: "pending" }, { $set: { status: "failed", updatedAt: new Date() } }),
        bookings.updateOne({ _id: transaction.bookingId, paymentAttemptId: tranId }, { $unset: { paymentAttemptId: "" }, $set: { paymentStatus: "failed", updatedAt: new Date() } }),
        notifyUser(database, transaction.customerId, {
          type: "payment",
          title: "Payment cancelled",
          message: "Your payment was cancelled. You can try again from your booking details.",
          link: `/dashboard/customer/bookings/${transaction.bookingId.toHexString()}`,
        }),
      ]);
    }
    response.redirect(303, `${clientUrl()}/dashboard/customer/bookings?payment=cancelled`);
  });
  router.post("/sslcommerz/ipn", async (request, response) => callback(request, response, "ipn"));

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
