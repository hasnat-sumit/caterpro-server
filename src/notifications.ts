import { ObjectId, type Db } from "mongodb";
import { isEmailConfigured, sendEmail } from "./email.js";
import type { StoredAuthUser } from "./types/auth.js";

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
  /** Set to false to keep a notification in-app only. Defaults to true. */
  email?: boolean;
};

const EMAIL_ACTION_LABELS: Record<NotificationType, string> = {
  booking: "View booking",
  payment: "View payment",
  review: "View review",
  system: "Open CaterPro",
};

async function emailUser(database: Db, recipientId: ObjectId, input: NotificationInput) {
  if (input.email === false || !isEmailConfigured()) return;
  try {
    const user = await database.collection<StoredAuthUser>("user").findOne(
      { _id: recipientId },
      { projection: { email: 1, name: 1 } },
    );
    if (!user?.email) return;
    await sendEmail({
      to: user.email,
      name: user.name,
      subject: `CaterPro: ${input.title}`,
      heading: input.title,
      message: input.message,
      actionLabel: EMAIL_ACTION_LABELS[input.type],
      actionPath: input.link,
    });
  } catch {
    // Email is best-effort, like in-app notifications.
  }
}

/**
 * Store an in-app notification for a user and, when SMTP is configured, email
 * it too. Notifications are best-effort and never interrupt the booking or
 * payment action that triggered them.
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
  const emailing = emailUser(database, recipientId, input);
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
  await emailing;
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
