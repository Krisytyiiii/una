import type { NotificationPayload } from "@dorsu/shared-types";

/**
 * Display-level grouping for repeated notifications (QA 1.6).
 *
 * Exact duplicates are already impossible — UNIQUE(profile_id, dedupe_key)
 * means five "Referral update" rows are five real events. Collapsing them is
 * therefore presentation only: every child keeps its own id, timestamp and
 * link, and expanding a group restores the individual rows.
 *
 * Rules (deliberate, from the QA acceptance criteria):
 *  - same `type` AND same reference (the entity id inside `dedupe_key`),
 *  - consecutive in the newest-first list, so unrelated events never merge,
 *  - total span inside `windowHours` (default 24h, D13),
 *  - action-required rows and rows without a dedupe key never merge.
 */

/** The minimum a row needs to be groupable. */
export type GroupableNotification = {
  id: string;
  type: string;
  created_at: string;
  dedupe_key?: string | null;
  payload?: NotificationPayload | null;
};

export type NotificationGroupEntry<T> = {
  kind: "group";
  /** Stable UI key: type + reference + newest child id (lists may repeat a ref). */
  key: string;
  type: string;
  /** `dedupe_key` prefix:entityId, e.g. `referral:<uuid>`. */
  reference: string;
  /** Newest first. */
  items: T[];
  latestAt: string;
  /** True when any child is unread. */
  unread: boolean;
  /** True when any child is an escalated/urgent event. */
  urgent: boolean;
  actionRequired: false;
};

export type NotificationSingleEntry<T> = {
  kind: "single";
  row: T;
};

export type NotificationEntry<T> = NotificationGroupEntry<T> | NotificationSingleEntry<T>;

export type GroupNotificationsOptions<T> = {
  /** D13: grouping window in hours. Defaults to 24. */
  windowHours?: number;
  /** Bell items call their flag `read`; inbox rows call it `is_read`. */
  isRead?: (row: T) => boolean;
  /** Inbox rows carry `is_action_required`; bell previews expose it explicitly. */
  isActionRequired?: (row: T) => boolean;
  /** Escalation travels in `payload.urgent`; bell items expose `urgent`. */
  isUrgent?: (row: T) => boolean;
};

export const DEFAULT_NOTIFICATION_GROUP_WINDOW_HOURS = 24;

/**
 * Reference key from a dedupe key: first two segments (`referral:<id>`,
 * `appt:<id>`, `announcement:<id>`). The third segment is the event name, so
 * five status changes on one referral share a reference; two referrals don't.
 * Returns null when a row has no usable key — such rows always render alone.
 */
export function notificationReference(dedupeKey: string | null | undefined): string | null {
  if (!dedupeKey) return null;
  const parts = dedupeKey.split(":");
  if (parts.length < 2) return null;
  const [kind, id] = parts;
  if (!kind?.trim() || !id?.trim()) return null;
  return `${kind}:${id}`;
}

function time(value: string): number {
  const ms = +new Date(value);
  return Number.isFinite(ms) ? ms : 0;
}

const urgentOf = (row: GroupableNotification) => row.payload?.urgent === true;
/**
 * Collapse consecutive notifications into groups, newest first.
 *
 * The input is sorted defensively by `created_at` desc (a caller's unread-first
 * ordering must not silently split or reorder groups). Entries keep the
 * position of their newest child, so the list stays newest-first.
 */
export function groupNotifications<T extends GroupableNotification>(
  rows: T[],
  options: GroupNotificationsOptions<T> = {},
): NotificationEntry<T>[] {
  const windowHours = options.windowHours ?? DEFAULT_NOTIFICATION_GROUP_WINDOW_HOURS;
  const windowMs = (Number.isFinite(windowHours) && windowHours > 0 ? windowHours : DEFAULT_NOTIFICATION_GROUP_WINDOW_HOURS) * 3_600_000;
  const isRead = options.isRead ?? ((row: T) => (row as unknown as { is_read?: boolean }).is_read === true);
  const isActionRequired =
    options.isActionRequired ??
    ((row: T) => (row as unknown as { is_action_required?: boolean }).is_action_required === true);
  const isUrgent = options.isUrgent ?? urgentOf;

  const sorted = [...rows].sort((a, b) => time(b.created_at) - time(a.created_at));
  const out: NotificationEntry<T>[] = [];
  let current: NotificationGroupEntry<T> | null = null;

  const flush = () => {
    if (!current) return;
    // A "group" of one is just a row — never render an expander for it.
    out.push(current.items.length > 1 ? current : { kind: "single", row: current.items[0] });
    current = null;
  };

  for (const row of sorted) {
    const reference = notificationReference(row.dedupe_key);
    const mergeable = !isActionRequired(row) && !!reference;

    if (!mergeable) {
      flush();
      out.push({ kind: "single", row });
      continue;
    }

    const mergeKey = `${row.type}:${reference}`;
    if (
      current &&
      `${current.type}:${current.reference}` === mergeKey &&
      time(current.items[0]!.created_at) - time(row.created_at) <= windowMs
    ) {
      current.items.push(row);
      current.unread = current.unread || !isRead(row);
      current.urgent = current.urgent || isUrgent(row);
      continue;
    }

    flush();
    current = {
      kind: "group",
      key: `${mergeKey}#${row.id}`,
      type: row.type,
      reference: reference as string,
      items: [row],
      latestAt: row.created_at,
      unread: !isRead(row),
      urgent: isUrgent(row),
      actionRequired: false,
    };
  }

  flush();
  return out;
}
