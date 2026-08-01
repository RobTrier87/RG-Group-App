import { env } from "cloudflare:workers";
import webpush from "web-push";
import { and, eq, gte, inArray, isNull, lte, or } from "drizzle-orm";
import { getDb } from "./index";
import { accountingTodos, pushSubscriptions, reminders, users } from "./schema";

type RuntimeEnv = typeof env & {
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
};

type PushKind = "chat" | "task";
type PushMessage = {
  recipientIds: number[];
  kind: PushKind;
  title: string;
  body: string;
  tag: string;
  url: string;
  urgency?: "normal" | "high";
};

export function pushPublicKey() {
  return (env as RuntimeEnv).VAPID_PUBLIC_KEY?.trim() ?? "";
}

function pushConfig() {
  const runtime = env as RuntimeEnv;
  const publicKey = runtime.VAPID_PUBLIC_KEY?.trim();
  const privateKey = runtime.VAPID_PRIVATE_KEY?.trim();
  const subject = runtime.VAPID_SUBJECT?.trim();
  return publicKey && privateKey && subject ? { publicKey, privateKey, subject } : null;
}

export async function sendPushNotifications(input: PushMessage) {
  const config = pushConfig();
  const recipientIds = [...new Set(input.recipientIds)].filter(Number.isInteger);
  if (!config || !recipientIds.length) return 0;
  const db = getDb();
  const categoryEnabled = input.kind === "chat"
    ? eq(pushSubscriptions.chatEnabled, true)
    : eq(pushSubscriptions.taskEnabled, true);
  const subscriptions = await db.select().from(pushSubscriptions).where(and(
    inArray(pushSubscriptions.userId, recipientIds),
    eq(pushSubscriptions.enabled, true),
    categoryEnabled,
  ));
  if (!subscriptions.length) return 0;

  webpush.setVapidDetails(config.subject, config.publicKey, config.privateKey);
  let delivered = 0;
  await Promise.all(subscriptions.map(async (subscription) => {
    try {
      const payload = JSON.stringify({
        title: input.title,
        body: input.body,
        tag: input.tag,
        url: input.url,
        silent: !subscription.sound,
        vibrate: subscription.vibration ? [120, 60, 120] : [],
      });
      await webpush.sendNotification(
        { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
        payload,
        { TTL: 60 * 60, urgency: input.urgency ?? "normal" },
      );
      delivered += 1;
    } catch (error) {
      const statusCode = typeof error === "object" && error && "statusCode" in error ? Number(error.statusCode) : 0;
      if (statusCode === 404 || statusCode === 410) {
        await db.delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, subscription.endpoint));
      }
    }
  }));
  return delivered;
}

export async function sendChatPushNotifications(input: { recipientIds: number[]; roomId: number }) {
  return sendPushNotifications({
    recipientIds: input.recipientIds,
    kind: "chat",
    title: "Firmenchat",
    body: "Neue Nachricht",
    tag: `firmenchat-${input.roomId}`,
    url: "/",
    urgency: "high",
  });
}

async function accountingRecipientIds(assignedUserId: number | null, excludedUserId?: number) {
  if (assignedUserId) return assignedUserId === excludedUserId ? [] : [assignedUserId];
  const rows = await getDb().select({ id: users.id }).from(users).where(and(
    eq(users.active, true),
    or(eq(users.role, "admin"), eq(users.role, "accounting")),
  ));
  return rows.map((row) => row.id).filter((id) => id !== excludedUserId);
}

export async function notifyNewAccountingTodo(todo: {
  id: number;
  assignedUserId: number | null;
  createdBy: number;
}) {
  const delivered = await sendPushNotifications({
    recipientIds: await accountingRecipientIds(todo.assignedUserId, todo.createdBy),
    kind: "task",
    title: "Neue Aufgabe",
    body: "Eine neue Aufgabe wartet in RG Group auf dich.",
    tag: `aufgabe-neu-${todo.id}`,
    url: "/",
  });
  if (delivered > 0) {
    await getDb().update(accountingTodos).set({ newPushSentAt: new Date().toISOString() }).where(eq(accountingTodos.id, todo.id));
  }
  return delivered;
}

async function notifyDueAccountingTodo(todo: { id: number; assignedUserId: number | null }) {
  const delivered = await sendPushNotifications({
    recipientIds: await accountingRecipientIds(todo.assignedUserId),
    kind: "task",
    title: "Aufgabe fällig",
    body: "Eine relevante Aufgabe ist jetzt fällig. Details findest du geschützt in RG Group.",
    tag: `aufgabe-faellig-${todo.id}`,
    url: "/",
    urgency: "high",
  });
  if (delivered > 0) {
    await getDb().update(accountingTodos).set({ duePushSentAt: new Date().toISOString() }).where(eq(accountingTodos.id, todo.id));
  }
}

async function notifyDueReminder(reminder: { id: number; recipientUserId: number }) {
  const delivered = await sendPushNotifications({
    recipientIds: [reminder.recipientUserId],
    kind: "task",
    title: "Erinnerung fällig",
    body: "Deine persönliche Erinnerung ist jetzt fällig. Öffne RG Group für die Details.",
    tag: `erinnerung-${reminder.id}`,
    url: "/",
    urgency: "high",
  });
  if (delivered > 0) {
    await getDb().update(reminders).set({ duePushSentAt: new Date().toISOString() }).where(eq(reminders.id, reminder.id));
  }
}

export async function dispatchDueWorkNotifications(now = new Date()) {
  const db = getDb();
  const nowIso = now.toISOString();
  const dueCutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const newCutoff = new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString();

  const newTasks = await db.select({
    id: accountingTodos.id,
    assignedUserId: accountingTodos.assignedUserId,
    createdBy: accountingTodos.createdBy,
  }).from(accountingTodos).where(and(
    eq(accountingTodos.status, "open"),
    isNull(accountingTodos.newPushSentAt),
    gte(accountingTodos.createdAt, newCutoff),
  ));
  for (const todo of newTasks) await notifyNewAccountingTodo(todo);

  const dueTasks = await db.select({
    id: accountingTodos.id,
    assignedUserId: accountingTodos.assignedUserId,
  }).from(accountingTodos).where(and(
    eq(accountingTodos.status, "open"),
    isNull(accountingTodos.duePushSentAt),
    gte(accountingTodos.dueAt, dueCutoff),
    lte(accountingTodos.dueAt, nowIso),
  ));
  for (const todo of dueTasks) await notifyDueAccountingTodo(todo);

  const dueReminders = await db.select({
    id: reminders.id,
    recipientUserId: reminders.recipientUserId,
  }).from(reminders).where(and(
    eq(reminders.status, "open"),
    isNull(reminders.duePushSentAt),
    gte(reminders.dueAt, dueCutoff),
    lte(reminders.dueAt, nowIso),
  ));
  for (const reminder of dueReminders) await notifyDueReminder(reminder);

  return { newTasks: newTasks.length, dueTasks: dueTasks.length, dueReminders: dueReminders.length };
}
