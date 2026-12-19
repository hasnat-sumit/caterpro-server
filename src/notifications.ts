import { ObjectId, type Db } from "mongodb";

export type NotificationType = "booking" | "payment" | "review" | "system";

export type NotificationRecord = {
  _id: ObjectId;
  userId: ObjectId;
  type: NotificationType;
  title: string;
  message: string;
  link: string;
  read: boolean;
  createdAt: Date;
};

export type NotificationInput = {
  type: NotificationType;
  title: string;
  message: string;
  link: string;
};

/**
 * Store an in-app notification for a user. Notifications are best-effort and
 * never interrupt the booking or payment action that triggered them.
 */
export async function notifyUser(
  database: Db,
  userId: ObjectId | string | null | undefined,
  input: NotificationInput,
): Promise<void> {
  const recipientId = userId instanceof ObjectId
    ? userId
    : typeof userId === "string" && ObjectId.isValid(userId)
      ? new ObjectId(userId)
      : null;
  if (!recipientId) return;
  try {
    await database.collection<NotificationRecord>("notifications").insertOne({
      _id: new ObjectId(),
      userId: recipientId,
      type: input.type,
      title: input.title.slice(0, 120),
      message: input.message.slice(0, 500),
      link: input.link.slice(0, 300),
      read: false,
      createdAt: new Date(),
    });
  } catch {
    // In-app notifications should not fail the primary user action.
  }
}

export function serializeNotification(notification: NotificationRecord) {
  return {
    _id: notification._id.toHexString(),
    type: notification.type,
    title: notification.title,
    message: notification.message,
    link: notification.link,
    read: notification.read,
    createdAt: notification.createdAt,
  };
}
