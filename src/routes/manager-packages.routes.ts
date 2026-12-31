import { ObjectId } from "mongodb";
import { Router, type Request } from "express";
import type { Db } from "mongodb";
import type { AuthMiddleware } from "../middleware/auth.js";
import type {
  CateringCategory,
  CateringPackage,
  MenuCategory,
  PackageMenuItem,
} from "../types/catalog.js";
import { MENU_CATEGORIES } from "../types/catalog.js";
import { serializePackageList } from "./package-serialization.js";

type PackageInput = {
  name?: string;
  description?: string;
  categoryId?: ObjectId;
  images?: string[];
  pricePerPerson?: number;
  minimumGuests?: number;
  menuItems?: PackageMenuItem[];
  additionalInfo?: string;
  isPublished?: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isWebUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function parseMenuItems(value: unknown): PackageMenuItem[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 40) return null;
  const items: PackageMenuItem[] = [];
  for (const item of value) {
    if (!isRecord(item)) return null;
    const { name, description, category, image } = item;
    if (
      typeof name !== "string" || name.trim().length < 2 || name.length > 100 ||
      typeof description !== "string" || description.trim().length === 0 || description.length > 500 ||
      typeof category !== "string" || !MENU_CATEGORIES.includes(category as MenuCategory) ||
      (image !== undefined && (typeof image !== "string" || !isWebUrl(image)))
    ) return null;
    items.push({
      name: name.trim(),
      description: description.trim(),
      category: category as MenuCategory,
      ...(typeof image === "string" ? { image } : {}),
    });
  }
  return items;
}

export function parsePackageInput(value: unknown, partial: boolean): PackageInput | null {
  if (!isRecord(value)) return null;
  const result: PackageInput = {};
  const has = (key: string) => Object.hasOwn(value, key);

  if (has("name")) {
    if (typeof value.name !== "string" || value.name.trim().length < 3 || value.name.length > 100) return null;
    result.name = value.name.trim();
  } else if (!partial) return null;

  if (has("description")) {
    if (typeof value.description !== "string" || value.description.trim().length < 10 || value.description.length > 3000) return null;
    result.description = value.description.trim();
  } else if (!partial) return null;

  if (has("categoryId")) {
    if (typeof value.categoryId !== "string" || !ObjectId.isValid(value.categoryId)) return null;
    result.categoryId = new ObjectId(value.categoryId);
  } else if (!partial) return null;

  if (has("images")) {
    if (!Array.isArray(value.images) || value.images.length === 0 || value.images.length > 8 ||
      !value.images.every((image) => typeof image === "string" && isWebUrl(image))) return null;
    result.images = value.images as string[];
  } else if (!partial) return null;

  if (has("pricePerPerson")) {
    if (typeof value.pricePerPerson !== "number" || !Number.isSafeInteger(value.pricePerPerson) || value.pricePerPerson < 1 || value.pricePerPerson > 10000000) return null;
    result.pricePerPerson = value.pricePerPerson;
  } else if (!partial) return null;

  if (has("minimumGuests")) {
    if (typeof value.minimumGuests !== "number" || !Number.isSafeInteger(value.minimumGuests) || value.minimumGuests < 1 || value.minimumGuests > 100000) return null;
    result.minimumGuests = value.minimumGuests;
  } else if (!partial) return null;

  if (has("menuItems")) {
    const items = parseMenuItems(value.menuItems);
    if (!items) return null;
    result.menuItems = items;
  } else if (!partial) return null;

  if (has("additionalInfo")) {
    if (typeof value.additionalInfo !== "string" || value.additionalInfo.length > 2000) return null;
    result.additionalInfo = value.additionalInfo.trim();
  } else if (!partial) result.additionalInfo = "";

  if (has("isPublished")) {
    if (typeof value.isPublished !== "boolean") return null;
    result.isPublished = value.isPublished;
  }

  return Object.keys(result).length > 0 ? result : null;
}

export async function validateCategory(database: Db, categoryId: ObjectId): Promise<boolean> {
  return Boolean(await database.collection<CateringCategory>("categories").findOne({
    _id: categoryId,
    isActive: true,
  }, { projection: { _id: 1 } }));
}

/**
 * Validate and store a new package for a manager. Used by managers for their own
 * packages and by admins creating a package on a manager's behalf.
 */
export async function createPackageForManager(database: Db, body: unknown, managerId: ObjectId) {
  const input = parsePackageInput(body, false);
  if (!input || !input.categoryId || !(await validateCategory(database, input.categoryId))) return null;
  const packages = database.collection<CateringPackage>("cateringPackages");
  const now = new Date();
  const item: CateringPackage = {
    _id: new ObjectId(),
    name: input.name!,
    description: input.description!,
    categoryId: input.categoryId,
    images: input.images!,
    pricePerPerson: input.pricePerPerson!,
    minimumGuests: input.minimumGuests!,
    menuItems: input.menuItems!,
    additionalInfo: input.additionalInfo ?? "",
    isPublished: input.isPublished ?? true,
    managerId,
    createdAt: now,
    updatedAt: now,
  };
  await packages.insertOne(item);
  return (await serializePackageList(database, [item]))[0];
}

function packageIdFromRequest(request: Request): ObjectId | null {
  const id = String(request.params.packageId ?? "");
  return ObjectId.isValid(id) ? new ObjectId(id) : null;
}

export function createManagerPackagesRouter(
  database: Db,
  authorization: AuthMiddleware,
) {
  const router = Router();
  const packages = database.collection<CateringPackage>("cateringPackages");

  router.use(authorization.requireAuth, authorization.requireRole("catering_manager"));

  router.get("/", async (request, response) => {
    const managerId = new ObjectId(request.authUser!.id);
    const results = await packages.find({ managerId }).sort({ createdAt: -1 }).toArray();
    response.json({ success: true, packages: await serializePackageList(database, results) });
  });

  router.post("/", async (request, response) => {
    const created = await createPackageForManager(database, request.body, new ObjectId(request.authUser!.id));
    if (!created) {
      response.status(400).json({ success: false, message: "Invalid catering package details" });
      return;
    }
    response.status(201).json({ success: true, package: created });
  });

  const ownsPackage = authorization.requireResourceAccess(async (request) => {
    const packageId = packageIdFromRequest(request);
    if (!packageId) return null;
    const item = await packages.findOne({ _id: packageId }, { projection: { managerId: 1 } });
    return item
      ? { ownerId: "", assignedManagerId: item.managerId.toHexString() }
      : null;
  });

  router.patch("/:packageId", ownsPackage, async (request, response) => {
    const packageId = packageIdFromRequest(request);
    if (!packageId) {
      response.status(404).json({ success: false, message: "Package not found" });
      return;
    }
    const input = parsePackageInput(request.body, true);
    if (!input || (input.categoryId && !(await validateCategory(database, input.categoryId)))) {
      response.status(400).json({ success: false, message: "Invalid catering package details" });
      return;
    }
    const result = await packages.updateOne(
      { _id: packageId, managerId: new ObjectId(request.authUser!.id) },
      { $set: { ...input, updatedAt: new Date() } },
    );
    if (result.matchedCount === 0) {
      response.status(404).json({ success: false, message: "Package not found" });
      return;
    }
    const updated = await packages.findOne({ _id: packageId });
    response.json({
      success: true,
      package: (await serializePackageList(database, updated ? [updated] : []))[0],
    });
  });

  router.delete("/:packageId", ownsPackage, async (request, response) => {
    const packageId = packageIdFromRequest(request);
    if (!packageId) {
      response.status(404).json({ success: false, message: "Package not found" });
      return;
    }
    const hasBookings = await database.collection("bookings").countDocuments({ packageId });
    if (hasBookings > 0) {
      await packages.updateOne(
        { _id: packageId, managerId: new ObjectId(request.authUser!.id) },
        { $set: { isPublished: false, updatedAt: new Date() } },
      );
      response.json({ success: true, archived: true });
      return;
    }
    await packages.deleteOne({ _id: packageId, managerId: new ObjectId(request.authUser!.id) });
    response.json({ success: true, archived: false });
  });

  return router;
}
