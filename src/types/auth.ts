import type { ObjectId } from "mongodb";

export type UserRole = "admin" | "catering_manager" | "customer";

export type AuthenticatedUser = {
  id: string;
  name: string;
  email: string;
  role: UserRole;
};

export type StoredAuthUser = {
  _id: ObjectId | string;
  id?: string;
  name?: string;
  email?: string;
  image?: string | null;
  role?: unknown;
  createdAt?: Date;
  banned?: boolean;
  banReason?: string | null;
  businessName?: string;
  businessDescription?: string;
  businessPhone?: string;
  businessAddress?: string;
  businessImage?: string;
  phone?: string;
  address?: string;
  updatedAt?: Date;
};

export function isUserRole(role: unknown): role is UserRole {
  return (
    role === "admin" || role === "catering_manager" || role === "customer"
  );
}
