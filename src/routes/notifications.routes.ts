import { ObjectId, type Db } from "mongodb";
import { Router } from "express";
import type { AuthMiddleware } from "../middleware/auth.js";
import { serializeNotification, type NotificationRecord } from "../notifications.js";

export function createNotificationsRouter(database: Db, authorization: AuthMiddleware) {
  const router = Router();
  const notifications = database.collection<NotificationRecord>("notifications");

  router.use(authorization.requireAuth);

  router.get("/", async (request, response) => {
    if (!ObjectId.isValid(request.authUser!.id)) {
      response.status(401).json({ success: false, message: "Invalid authenticated user" });
      return;
    }
    const userId = new ObjectId(request.authUser!.id);
    const [items, unreadCount] = await Promise.all([
      notifications.find({ userId }).sort({ createdAt: -1 }).limit(25).toArray(),
      notifications.countDocuments({ userId, read: false }),
    ]);
    response.json({
      success: true,
      notifications: items.map(serializeNotification),
      unreadCount,
    });
  });

  router.patch("/read-all", async (request, response) => {
    if (!ObjectId.isValid(request.authUser!.id)) {
      response.status(401).json({ success: false, message: "Invalid authenticated user" });
      return;
    }
    const userId = new ObjectId(request.authUser!.id);
    await notifications.updateMany({ userId, read: false }, { $set: { read: true } });
    response.json({ success: true, unreadCount: 0 });
  });

  router.patch("/:notificationId/read", async (request, response) => {
    if (!ObjectId.isValid(request.authUser!.id)) {
      response.status(401).json({ success: false, message: "Invalid authenticated user" });
      return;
    }
    const notificationId = ObjectId.isValid(String(request.params.notificationId))
      ? new ObjectId(String(request.params.notificationId))
      : null;
    if (!notificationId) {
      response.status(404).json({ success: false, message: "Notification not found" });
      return;
    }
    const result = await notifications.updateOne(
      { _id: notificationId, userId: new ObjectId(request.authUser!.id) },
      { $set: { read: true } },
    );
    if (!result.matchedCount) {
      response.status(404).json({ success: false, message: "Notification not found" });
      return;
    }
    response.json({ success: true });
  });

  return router;
}
