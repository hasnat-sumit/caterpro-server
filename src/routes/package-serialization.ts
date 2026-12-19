import { ObjectId, type Db } from "mongodb";
import type { CateringCategory, CateringPackage } from "../types/catalog.js";
import type { StoredAuthUser } from "../types/auth.js";

export async function serializePackageList(database: Db, packages: CateringPackage[]) {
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
        ? {
            id: item.managerId.toHexString(),
            name: manager.name ?? "Catering Manager",
            image: manager.image ?? null,
            businessName: manager.businessName ?? "",
            businessDescription: manager.businessDescription ?? "",
            businessPhone: manager.businessPhone ?? "",
            businessAddress: manager.businessAddress ?? "",
            businessImage: manager.businessImage ?? "",
          }
        : null,
    };
  });
}
