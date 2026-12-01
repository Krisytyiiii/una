import type { DbClient } from "../platform";
import type { NotificationPayload } from "@dorsu/shared-types";
import { isUniqueViolation } from "../platform";

/**
 * Notifications are service-written only (no client insert policy in RLS).
 *
 * Idempotency: pass `dedupeKey` (one per event, e.g. `appt:<id>:<status>`).
 * A replayed event hits UNIQUE(notifications.profile_id, dedupe_key) and
 * resolves to the existing row instead of duplicating the inbox.
 */
export async function createNotification(
  db: DbClient,
  input: {
    profileId: string;
    type: "appointment" | "referral" | "announcement" | "chat" | "assessment" | "system";
    title: string;
    body?: string | null;
    link?: string | null;
    dedupeKey?: string | null;
    /** Structured detail only — never prose or clinical content (00082). */
    payload?: NotificationPayload | null;
  },
) {
  const { data, error } = await db
    .from("notifications")
    .insert({
      profile_id: input.profileId,
      type: input.type,
      title: input.title,
      body: input.body ?? null,
      link: input.link ?? null,
      dedupe_key: input.dedupeKey ?? null,
      payload: input.payload ?? null,
    })
    .select()
    .single();
  if (!error) return data;
  if (isUniqueViolation(error) && input.dedupeKey) {
    const { data: existing, error: lookupError } = await db
      .from("notifications")
      .select()
      .eq("profile_id", input.profileId)
      .eq("dedupe_key", input.dedupeKey)
      .single();
    if (!lookupError && existing) return existing;
  }
  throw error;
}

/** Notify a student that their appointment status changed. */
export async function notifyAppointmentChange(
  db: DbClient,
  input: { studentProfileId: string; appointmentId: string; status: string },
) {
  return createNotification(db, {
    profileId: input.studentProfileId,
    type: "appointment",
    title: `Appointment ${input.status}`,
    body: `Your appointment is now ${input.status}.`,
    link: `/appointments/${input.appointmentId}`,
    // One event = one row: replays of the same status change dedupe.
    dedupeKey: `appt:${input.appointmentId}:${input.status}`,
  });
}

/** Mark one notification read (owner-only via RLS). */
export async function markNotificationRead(db: DbClient, notificationId: string) {
  const { data, error } = await db
    .from("notifications")
    .update({ is_read: true, read_at: new Date().toISOString() })
    .eq("id", notificationId)
    .select()
    .single();
  if (error) throw error;
  return data;
}

/**
 * Mark many notifications read in ONE query (owner-only via RLS — rows the
 * caller doesn't own are simply not matched, never an error).
 * Returns the updated rows so callers can reconcile optimistic UI.
 *
 * Action-required rows are excluded: viewing a request is not acting on it
 * (00063). Single-item reads may still dismiss them explicitly.
 */
export async function markNotificationsRead(db: DbClient, notificationIds: string[]) {
  const ids = [...new Set(notificationIds.filter(Boolean))];
  if (!ids.length) return [];
  const { data, error } = await db
    .from("notifications")
    .update({ is_read: true, read_at: new Date().toISOString() })
    .in("id", ids)
    .eq("is_action_required", false)
    .select("id");
  if (error) throw error;
  return (data ?? []) as { id: string }[];
}

/**
 * "Mark all as read" for informational rows only — server-side so it is not
 * limited to the 50 rows currently loaded in the inbox, and so action-required
 * requests are never silently cleared (00063).
 */
export async function markAllInformationalRead(db: DbClient): Promise<number> {
  if (!db.rpc) throw new Error("RPC support is required to mark notifications read.");
  const { data, error } = await db.rpc("mark_informational_read");
  if (error) throw error;
  return typeof data === "number" ? data : 0;
}

/**
 * "Mark all as read" for the inbox as a whole — clears every unread row the
 * caller owns, including appointment notices the DB flags action-required.
 *
 * Those notices are informational: the real triage queue is derived from the
 * appointments/referrals tables (00081 sidebar_counts), so dismissing the
 * inbox never hides a student waiting for triage — the Appointments badge and
 * board still show it. Owner scoping comes from the notifications_update_own
 * RLS policy; the is_read guard keeps the write small.
 */
export async function markAllRead(db: DbClient): Promise<number> {
  const { data, error } = await db
    .from("notifications")
    .update({ is_read: true, read_at: new Date().toISOString() })
    .eq("is_read", false)
    .select("id");
  if (error) throw error;
  return (data ?? []).length;
}

/** List a user's notifications newest-first (pure read). */
export async function listNotifications(db: DbClient, profileId: string) {
  const { data, error } = await db
    .from("notifications")
    .select("*")
    .eq("profile_id", profileId)
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) throw error;
  return data;
}

/** Keyset position for the next page of the inbox (created_at desc, id desc). */
export type NotificationCursor = { created_at: string; id: string };

const NOTIFICATION_PAGE_COLUMNS =
  "id, type, title, body, link, dedupe_key, is_read, created_at, payload, is_action_required, read_at, ref_type, ref_id";

/**
 * One page of the caller's inbox, newest first. Keyset (created_at, id) rather
 * than OFFSET so new arrivals never shift the rows already on screen and the
 * last page is reached without a count scan (QA 1.5).
 */
export async function listNotificationsPage(
  db: DbClient,
  input: { limit?: number; cursor?: NotificationCursor | null } = {},
) {
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 100);
  let query = db
    .from("notifications")
    .select(NOTIFICATION_PAGE_COLUMNS)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit);
  if (input.cursor) {
    const { created_at, id } = input.cursor;
    query = query.or(
      `created_at.lt.${created_at},and(created_at.eq.${created_at},id.lt.${id})`,
    );
  }
  const { data, error } = await query;
  if (error) throw error;
  const rows = (data ?? []) as {
    id: string;
    created_at: string;
    is_read: boolean;
  }[];
  const last = rows[rows.length - 1];
  return {
    rows,
    nextCursor: last ? { created_at: last.created_at, id: last.id } : null,
    hasMore: rows.length === limit,
  };
}

/**
 * Exact head count (no rows transferred, no 200/50 cap) — the number the tabs
 * and the bell badge display. RLS scopes it to the caller.
 */
export async function countNotifications(
  db: DbClient,
  input: { unreadOnly?: boolean } = {},
): Promise<number> {
  let query = db
    .from("notifications")
    .select("id", { count: "exact", head: true });
  if (input.unreadOnly) query = query.eq("is_read", false);
  const { count, error } = await query;
  if (error) throw error;
  return count ?? 0;
}

/** Total + unread for the caller in one call (two head counts). */
export async function notificationCounts(db: DbClient) {
  const [total, unread] = await Promise.all([
    countNotifications(db),
    countNotifications(db, { unreadOnly: true }),
  ]);
  return { total, unread };
}

/**
 * Push fan-out ledger (exactly-once boundary per device per event).
 *
 * Contract for the push worker: for each active `device_tokens` row, insert
 * a `notification_deliveries` row FIRST, then send. A replayed worker run
 * hits UNIQUE(notification_deliveries.notification_id, push_token) and must
 * SKIP the send, returning the existing row. Expo/FCM delivery itself is
 * at-least-once — this table, not the provider, is the dedupe point.
 */
export async function recordDelivery(
  db: DbClient,
  input: {
    notificationId: string;
    pushToken: string;
    status?: "queued" | "sent" | "failed" | "skipped";
    providerResponse?: Record<string, unknown> | null;
  },
) {
  const { data, error } = await db
    .from("notification_deliveries")
    .insert({
      notification_id: input.notificationId,
      push_token: input.pushToken,
      status: input.status ?? "queued",
      provider_response: input.providerResponse ?? null,
    })
    .select()
    .single();
  if (!error) return { row: data, duplicate: false as const };
  if (isUniqueViolation(error)) {
    const { data: existing, error: lookupError } = await db
      .from("notification_deliveries")
      .select()
      .eq("notification_id", input.notificationId)
      .eq("push_token", input.pushToken)
      .single();
    // Already recorded → the send already happened (or was claimed by a
    // concurrent worker): caller MUST skip sending.
    if (!lookupError && existing) return { row: existing, duplicate: true as const };
  }
  throw error;
}
