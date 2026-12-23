import type { ObjectId } from "mongodb";

export type TransactionStatus = "pending" | "paid" | "failed" | "refunded";

export type PaymentTransaction = {
  _id: ObjectId;
  tranId: string;
  bookingId: ObjectId;
  customerId: ObjectId;
  managerId: ObjectId;
  customerName: string;
  customerEmail: string;
  managerName: string;
  amount: number;
  currency: "BDT";
  provider: "stripe" | "sslcommerz";
  status: TransactionStatus;
  stripeSessionId?: string;
  gatewayValId?: string;
  paymentMethod?: string;
  bankTransactionId?: string;
  createdAt: Date;
  updatedAt: Date;
};
