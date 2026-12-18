import { ObjectId, type Filter } from "mongodb";
import type { StoredAuthUser } from "../types/auth.js";

export function userIdFilter(userId: string): Filter<StoredAuthUser> {
  if (ObjectId.isValid(userId)) {
    return {
      $or: [{ id: userId }, { _id: new ObjectId(userId) }],
    };
  }

  return { $or: [{ id: userId }, { _id: userId }] };
}
