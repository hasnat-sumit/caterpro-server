import type { ObjectId } from "mongodb";

export const MENU_CATEGORIES = [
  "Appetizer",
  "Main Course",
  "Dessert",
  "Beverage",
] as const;

export type MenuCategory = (typeof MENU_CATEGORIES)[number];

export type PackageMenuItem = {
  name: string;
  description: string;
  category: MenuCategory;
  image?: string;
};

export type CateringPackage = {
  _id: ObjectId;
  name: string;
  description: string;
  categoryId: ObjectId;
  images: string[];
  pricePerPerson: number;
  minimumGuests: number;
  menuItems: PackageMenuItem[];
  additionalInfo: string;
  isPublished: boolean;
  managerId: ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export type CateringCategory = {
  _id: ObjectId;
  name: string;
  slug: string;
  description: string;
  image?: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
};
