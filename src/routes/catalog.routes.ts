import { ObjectId, type Db, type Filter } from "mongodb";
import { Router } from "express";
import type { CateringCategory, CateringPackage } from "../types/catalog.js";
import type { StoredAuthUser } from "../types/auth.js";

const DEFAULT_PAGE_SIZE = 12;
const MAX_PAGE_SIZE = 50;

function parsePositiveInteger(value: unknown, fallback: number): number | null {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function serializePackages(
  database: Db,
  packages: CateringPackage[],
) {
  const categoryIds = [...new Set(packages.map((item) => item.categoryId.toHexString()))]
    .map((id) => new ObjectId(id));
  const managerIds = [...new Set(packages.map((item) => item.managerId.toHexString()))]
    .map((id) => new ObjectId(id));
  const [categories, managers] = await Promise.all([
    categoryIds.length
      ? database.collection<CateringCategory>("categories").find({ _id: { $in: categoryIds } }).toArray()
      : [],
    managerIds.length
      ? database.collection<StoredAuthUser>("user").find({ _id: { $in: managerIds } }).toArray()
      : [],
  ]);
  const categoryById = new Map(categories.map((item) => [item._id.toHexString(), item]));
  const managerById = new Map(managers.map((item) => [String(item._id), item]));

  return packages.map((item) => {
    const category = categoryById.get(item.categoryId.toHexString());
    const manager = managerById.get(item.managerId.toHexString());
    return {
      ...item,
      _id: item._id.toHexString(),
      categoryId: item.categoryId.toHexString(),
      managerId: item.managerId.toHexString(),
      category: category
        ? { id: category._id.toHexString(), name: category.name, slug: category.slug }
        : null,
      manager: manager
        ? { id: item.managerId.toHexString(), name: manager.name ?? "Catering Manager", image: manager.image ?? null }
        : null,
    };
  });
}

export function createCatalogRouter(database: Db) {
  const router = Router();

  router.get("/categories", async (_request, response) => {
    const categories = await database
      .collection<CateringCategory>("categories")
      .find({ isActive: true })
      .sort({ name: 1 })
      .project({ name: 1, slug: 1, description: 1, image: 1 })
      .toArray();
    response.json({
      success: true,
      categories: categories.map((category) => ({ ...category, _id: category._id.toHexString() })),
    });
  });

  router.get("/", async (request, response) => {
    const page = parsePositiveInteger(request.query.page, 1);
    const requestedLimit = parsePositiveInteger(request.query.limit, DEFAULT_PAGE_SIZE);
    const minPrice = request.query.minPrice === undefined
      ? undefined
      : Number(request.query.minPrice);
    const maxPrice = request.query.maxPrice === undefined
      ? undefined
      : Number(request.query.maxPrice);
    const categoryId = request.query.categoryId;
    const search = request.query.search;
    const sort = request.query.sort ?? "newest";

    if (
      page === null ||
      requestedLimit === null ||
      (typeof minPrice === "number" && (!Number.isFinite(minPrice) || minPrice < 0)) ||
      (typeof maxPrice === "number" && (!Number.isFinite(maxPrice) || maxPrice < 0)) ||
      (typeof minPrice === "number" && typeof maxPrice === "number" && minPrice > maxPrice) ||
      (categoryId !== undefined && (typeof categoryId !== "string" || !ObjectId.isValid(categoryId))) ||
      (search !== undefined && (typeof search !== "string" || search.length > 100)) ||
      !["newest", "price_asc", "price_desc"].includes(String(sort))
    ) {
      response.status(400).json({ success: false, message: "Invalid package query parameters" });
      return;
    }

    const limit = Math.min(requestedLimit, MAX_PAGE_SIZE);
    const filter: Filter<CateringPackage> = { isPublished: true };
    if (typeof search === "string" && search.trim()) {
      filter.name = { $regex: escapeRegex(search.trim()), $options: "i" };
    }
    if (typeof categoryId === "string") filter.categoryId = new ObjectId(categoryId);
    if (typeof minPrice === "number" || typeof maxPrice === "number") {
      filter.pricePerPerson = {
        ...(typeof minPrice === "number" ? { $gte: minPrice } : {}),
        ...(typeof maxPrice === "number" ? { $lte: maxPrice } : {}),
      };
    }

    const sortOption = sort === "price_asc"
      ? { pricePerPerson: 1 as const, _id: 1 as const }
      : sort === "price_desc"
        ? { pricePerPerson: -1 as const, _id: 1 as const }
        : { createdAt: -1 as const, _id: -1 as const };
    const collection = database.collection<CateringPackage>("cateringPackages");
    const [total, packages] = await Promise.all([
      collection.countDocuments(filter),
      collection.find(filter)
        .sort(sortOption)
        .skip((page - 1) * limit)
        .limit(limit)
        .toArray(),
    ]);

    response.json({
      success: true,
      packages: await serializePackages(database, packages),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    });
  });

  router.get("/:packageId", async (request, response) => {
    const packageId = String(request.params.packageId);
    if (!ObjectId.isValid(packageId)) {
      response.status(404).json({ success: false, message: "Package not found" });
      return;
    }
    const item = await database.collection<CateringPackage>("cateringPackages").findOne({
      _id: new ObjectId(packageId),
      isPublished: true,
    });
    if (!item) {
      response.status(404).json({ success: false, message: "Package not found" });
      return;
    }
    const [serialized] = await serializePackages(database, [item]);
    response.json({ success: true, package: serialized });
  });

  return router;
}
