import { Router } from "express";
import type { Db } from "mongodb";
import { userIdFilter } from "../db/userIds.js";
import type { createAuthMiddleware } from "../middleware/auth.js";
import type { StoredAuthUser } from "../types/auth.js";

type AuthMiddleware = ReturnType<typeof createAuthMiddleware>;

export function createAdminRouter(database: Db, middleware: AuthMiddleware) {
  const router = Router();

  router.patch(
    "/users/:userId/role",
    middleware.requireAuth,
    middleware.requireRole("admin"),
    async (request, response) => {
      const targetUserId = String(request.params.userId);
      const requestedRole = request.body?.role;

      if (targetUserId === request.authUser?.id) {
        response.status(403).json({
          success: false,
          message: "Users cannot promote themselves",
        });
        return;
      }

      if (requestedRole !== "catering_manager") {
        response.status(403).json({
          success: false,
          message: "Only catering_manager promotion is permitted",
        });
        return;
      }

      const users = database.collection<StoredAuthUser>("user");
      const result = await users.updateOne(
        {
          $and: [userIdFilter(targetUserId), { role: { $ne: "admin" } }],
        },
        { $set: { role: "catering_manager" } },
      );

      if (result.matchedCount === 0) {
        const targetExists = await users.findOne(userIdFilter(targetUserId), {
          projection: { id: 1, _id: 1 },
        });
        response.status(targetExists ? 403 : 404).json({
          success: false,
          message: targetExists
            ? "Administrator roles cannot be changed through this endpoint"
            : "User not found",
        });
        return;
      }

      response.json({
        success: true,
        userId: targetUserId,
        role: "catering_manager",
      });
    },
  );

  return router;
}
