import { ObjectId, type Db, type Filter, type Sort } from "mongodb";
import { Router } from "express";
import type { CateringCategory, CateringPackage } from "../types/catalog.js";
import { serializePackageList } from "./package-serialization.js";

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

    const sortOption: Sort = sort === "price_asc"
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
      packages: await serializePackageList(database, packages),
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
    const [serialized] = await serializePackageList(database, [item]);
    response.json({ success: true, package: serialized });
  });

  return router;
}
