"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { createClient } from "@/lib/supabase/client";
import {
  listNotificationsPage,
  notificationCounts,
  type NotificationCursor,
} from "@dorsu/shared-services";
import type { NotificationPayload } from "@dorsu/shared-types";
import { resolveNotificationLinks } from "@/lib/notification-links";

export type NotificationsRow = {
  id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  is_read: boolean;
  created_at: string;
  /** Structured detail (00082) — alias + timestamps only. */
  payload?: NotificationPayload | null;
  is_action_required?: boolean;
  read_at?: string | null;
  /** Entity the notice is about (00063) — used to recover a deep link. */
  ref_type?: string | null;
  ref_id?: string | null;
  /** Entity+event key (`chat:<messageId>:thread`); legacy chat link recovery. */
  dedupe_key?: string | null;
};

export type NotificationsBoardData = {
  me: string | null;
  rows: NotificationsRow[];
  /** Keyset position for the next older page; null when the inbox is empty. */
  nextCursor: NotificationCursor | null;
  /** True while the last fetched page came back full. */
  hasMore: boolean;
};

export type NotificationCounts = { total: number; unread: number };

export const NOTIFICATIONS_BOARD_KEY = ["notifications", "board"] as const;
export const NOTIFICATION_COUNTS_KEY = ["notifications", "counts"] as const;

/** Fresh window — inside it, going back to /notifications renders zero-fetch. */
export const NOTIFICATIONS_BOARD_STALE_MS = 60_000;

/** First page size; "Load more" walks older pages with a keyset cursor. */
export const NOTIFICATIONS_PAGE_SIZE = 50;

const EMPTY_ROWS: NotificationsRow[] = [];

export async function fetchNotificationsBoard(): Promise<NotificationsBoardData> {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { me: null, rows: EMPTY_ROWS, nextCursor: null, hasMore: false };
  const page = await listNotificationsPage(supabase, { limit: NOTIFICATIONS_PAGE_SIZE });
  const rows = await resolveNotificationLinks(
    supabase,
    (page.rows as NotificationsRow[]) ?? EMPTY_ROWS,
    user.id
  );
  return {
    me: user.id,
    rows,
    nextCursor: page.nextCursor,
    hasMore: page.hasMore,
  };
}

/** Older page for the page's "Load more" control (same keyset contract). */
export async function fetchOlderNotifications(cursor: NotificationCursor | null) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const page = await listNotificationsPage(supabase, {
    limit: NOTIFICATIONS_PAGE_SIZE,
    cursor,
  });
  return {
    ...page,
    rows: await resolveNotificationLinks(supabase, page.rows as NotificationsRow[], user?.id ?? null),
  };
}

export async function fetchNotificationCounts(): Promise<NotificationCounts> {
  const supabase = createClient();
  return notificationCounts(supabase);
}

/**
 * Cached notifications inbox — stale-while-revalidate.
 * The QueryClient lives in the root layout and survives in-app navigation,
 * so the second visit to /notifications shows cached rows instantly while a
 * background refetch (only if stale) refreshes them without blocking.
 * Realtime arrivals and read receipts patch the cache in place.
 * Filters and search stay local on purpose; only "Load more" hits the server,
 * and it appends the next keyset page without replacing what is on screen.
 */
export function useNotificationsBoard() {
  return useQuery({
    queryKey: [...NOTIFICATIONS_BOARD_KEY],
    queryFn: fetchNotificationsBoard,
    staleTime: NOTIFICATIONS_BOARD_STALE_MS,
    gcTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    retry: 1,
    placeholderData: keepPreviousData,
  });
}

/**
 * Exact All/Unread totals (head count, RLS-scoped). Kept separate from the
 * page rows so the tabs stay correct even when only one page is loaded.
 */
export function useNotificationCounts() {
  return useQuery({
    queryKey: [...NOTIFICATION_COUNTS_KEY],
    queryFn: fetchNotificationCounts,
    staleTime: 15_000,
    refetchOnWindowFocus: true,
    retry: 1,
  });
}
