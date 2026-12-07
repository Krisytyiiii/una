"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { createClient } from "@/lib/supabase/client";
import { subscribeChatPresence } from "@dorsu/supabase-client";
import { patchBoard } from "@/lib/patch-board";
import { logEvent } from "@/lib/log-event";
import { notificationDescription, notificationHref } from "@/lib/notification-detail";
import { resolveNotificationLinks } from "@/lib/notification-links";
import { useNotificationSound } from "@/components/shared/notification-sound";
import { markNotificationRead, notificationCounts, chatCounselorHeartbeat } from "@dorsu/shared-services";
import {
  NOTIFICATIONS_BOARD_KEY,
  NOTIFICATION_COUNTS_KEY,
  type NotificationsBoardData,
  type NotificationsRow,
} from "@/lib/hooks/use-notifications-board";
import { SIDEBAR_COUNTS_KEY } from "@/lib/hooks/use-sidebar-counts";
import {
  APPOINTMENTS_BOARD_KEY,
  type AppointmentsBoardData,
  type BoardAppointment,
} from "@/lib/hooks/use-appointments-board";
import { SESSIONS_CALENDAR_KEY } from "@/lib/hooks/use-sessions-calendar";
import { COUNSELOR_DASHBOARD_KEY } from "@/lib/hooks/use-counselor-dashboard";
import { REFERRALS_BOARD_KEY, upsertReferralRow, type ReferralsRow } from "@/lib/hooks/use-referrals-board";
import {
  ANNOUNCEMENTS_BOARD_KEY,
  type AnnouncementsBoardData,
  type AnnouncementsRow,
} from "@/lib/hooks/use-announcements-board";
import { CHAT_BOARD_KEY } from "@/lib/hooks/use-chat-board";
import { FEEDBACK_BOARD_KEY } from "@/lib/hooks/use-feedback-board";
import { SECURITY_BOARD_KEY } from "@/lib/hooks/use-security-board";

export type RealtimeConnection = "connecting" | "connected" | "reconnecting" | "disconnected";

export type BellItem = {
  id: string;
  title: string;
  link: string | null;
  created_at: string;
  /** Grouping inputs (QA 1.6) — same type + reference collapse into one row. */
  type: string;
  dedupeKey: string | null;
  actionRequired: boolean;
  /** Informative sentence built from title/body + structured payload (00082). */
  detail?: string | null;
  /** Escalated referral (QA 1.3) — renders a red dot, not just colour. */
  urgent?: boolean;
  /** Read rows stay in the dropdown (greyed, no dot); only the badge clears. */
  read: boolean;
};

type RealtimeContextValue = {
  unreadCount: number;
  /** Exact number of inbox rows (head count), not the loaded page length. */
  totalCount: number;
  /** Per-link unread counts (link prefix without query string). */
  linkCounts: Map<string, number>;
  /** Latest notifications regardless of read state — the bell's "All" tab. */
  latestNotices: BellItem[];
  /** Latest unread notifications — the bell's "Unread" tab. */
  latestUnread: BellItem[];
  connection: RealtimeConnection;
  /** Profile ids currently connected to the shared chat presence channel. */
  onlineProfiles: Set<string>;
  /** ISO timestamp of the last processed event (drives PR3 resync). */
  lastSeenAt: string | null;
  /** Re-read the unread snapshot after a bulk action (e.g. mark all read). */
  refreshUnread: () => Promise<void>;
  /**
   * Mark one notice read, optimistically (QA 1.7). Resolves `false` when the
   * write failed and local state was rolled back.
   */
  markRead: (id: string, link?: string | null) => Promise<boolean>;
};

const RealtimeContext = createContext<RealtimeContextValue>({
  unreadCount: 0,
  totalCount: 0,
  linkCounts: new Map(),
  latestNotices: [],
  latestUnread: [],
  connection: "connecting",
  onlineProfiles: new Set(),
  lastSeenAt: null,
  refreshUnread: async () => {},
  markRead: async () => true,
});

export function useRealtime(): RealtimeContextValue {
  return useContext(RealtimeContext);
}

/** Notification types with their own realtime surface — no toast needed. */
const SILENT_TYPES = new Set(["chat"]);

/**
 * Which alert an incoming row earns (QA 1.8 / emergency sound). Importance is
 * a payload/title/link fact only — never clinical content:
 *   emergency — a new break-glass access request (dedicated emer.mp3 alert)
 *   important — escalated referral, session starting now
 *   routine   — everything else, except chat while already on /chat
 */
function soundKindFor(
  row: IncomingNotification
): "important" | "routine" | "emergency" | null {
  const title = (row.title ?? "").toLowerCase();
  if (row.type === "chat") {
    const onChatPage =
      typeof window !== "undefined" && window.location.pathname.startsWith("/chat");
    return onChatPage ? null : "routine";
  }
  // Any break-glass request is the head's review queue — give it the distinct
  // alert. Review/reveal follow-ups are informational, so they keep the
  // normal tone instead of re-alarming.
  if (/emergency|break[- ]?glass/.test(title)) {
    return /reviewed|resolved|revealed/.test(title) ? "important" : "emergency";
  }
  if (row.payload?.urgent === true) return "important";
  if (/session (is )?(starting|starts) (now|soon)/.test(title)) return "important";
  return "routine";
}

/** Burst window: same-type+link events inside it merge into one toast. */
const COALESCE_WINDOW_MS = 3000;

const COALESCE_LABEL: Record<string, string> = {
  appointment: "appointment updates",
  referral: "referral updates",
  announcement: "announcements",
  chat: "new messages",
  assessment: "assessment updates",
  system: "system updates",
};

/** Board cache to refresh in the background when an event link points at it. */
const BOARD_BY_LINK: { prefix: string; key: readonly unknown[] }[] = [
  { prefix: "/appointments", key: APPOINTMENTS_BOARD_KEY },
  // Session outcomes (complete / no-show) also move the /sessions calendar
  // and the counselor's dashboard KPIs — same event, same background refresh.
  { prefix: "/appointments", key: SESSIONS_CALENDAR_KEY },
  { prefix: "/appointments", key: COUNSELOR_DASHBOARD_KEY },
  // Session deep links (?appointment=<id>) land on the calendar.
  { prefix: "/sessions", key: SESSIONS_CALENDAR_KEY },
  { prefix: "/referrals", key: REFERRALS_BOARD_KEY },
  { prefix: "/announcements", key: ANNOUNCEMENTS_BOARD_KEY },
  { prefix: "/chat", key: CHAT_BOARD_KEY },
  { prefix: "/feedback", key: FEEDBACK_BOARD_KEY },
  { prefix: "/security", key: SECURITY_BOARD_KEY },
];

const linkKey = (link: string | null) => (link ? link.split(/[?#]/)[0] : null);

/**
 * One key per chat conversation (`?thread=` or `?dm=`), never per message.
 * The tab title counts people with unread messages, so ten rows from the same
 * thread must read as `(1)`.
 */
const chatConversationKey = (link: string | null): string | null => {
  if (!link || !link.startsWith("/chat?")) return null;
  const params = new URLSearchParams(link.slice(link.indexOf("?") + 1));
  const thread = params.get("thread");
  if (thread) return `thread:${thread}`;
  const dm = params.get("dm");
  if (dm) return `dm:${dm}`;
  return null;
};

type IncomingNotification = NotificationsRow & {
  type?: string | null;
  profile_id?: string;
  /** Migration 00044 — absent until deployed, defaults to success. */
  tone?: string | null;
  /** Encodes entity + event (referral:<id>:… / appt:<id>:…), when present. */
  dedupe_key?: string | null;
};

/** Row → bell preview item. Read rows stay in the list, just lose the dot. */
const toBellItem = (r: IncomingNotification): BellItem => ({
  id: r.id,
  title: r.title,
  link: notificationHref(r),
  created_at: r.created_at,
  type: r.type ?? "system",
  dedupeKey: r.dedupe_key ?? null,
  actionRequired: r.is_action_required === true,
  // Same sentence the /notifications inbox renders, so the bell never shows a
  // bare "No details recorded" while the inbox has a full description.
  detail: notificationDescription(r),
  urgent: r.payload?.urgent === true,
  read: r.is_read === true,
});

const refIdFrom = (key: string | null, prefix: string): string | null => {
  if (!key || !key.startsWith(`${prefix}:`)) return null;
  const id = key.slice(prefix.length + 1).split(":")[0];
  return id || null;
};

/**
 * App-level realtime layer — mounted ONCE in the root layout (inside
 * QueryProvider), never per-page or per-route.
 *
 * Owns exactly one Supabase channel per session (`global-notif-{uid}`,
 * INSERT + UPDATE on `notifications` filtered to the signed-in user —
 * authorization stays server-side via RLS, the filter is defense in depth).
 * On every event it ALWAYS bumps the unread context AND fires a Sonner toast
 * immediately, no matter which page is mounted. The inbox cache is patched
 * in place and the board matching the event link refreshes in the background.
 */
export function RealtimeProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const router = useRouter();
  const { play: playNotificationSound } = useNotificationSound();
  const [unreadCount, setUnreadCount] = useState(0);
  const [totalCount, setTotalCount] = useState(0);
  const [linkCounts, setLinkCounts] = useState<Map<string, number>>(new Map());
  const [chatPeopleCount, setChatPeopleCount] = useState(0);
  const [latestNotices, setLatestNotices] = useState<BellItem[]>([]);
  const [latestUnread, setLatestUnread] = useState<BellItem[]>([]);
  const [connection, setConnection] = useState<RealtimeConnection>("connecting");
  const [onlineProfiles, setOnlineProfiles] = useState<Set<string>>(new Set());
  const [lastSeenAt, setLastSeenAt] = useState<string | null>(null);

  const uidRef = useRef<string | null>(null);
  const unreadIdsRef = useRef<Set<string>>(new Set());
  /** Unread chat notice id → conversation key (thread/dm), for the tab title. */
  const chatPeopleRef = useRef<Map<string, string>>(new Map());
  const seenEventIdsRef = useRef<Set<string>>(new Set());
  const wasConnectedRef = useRef(false);
  const hadDropRef = useRef(false);
  const coalesceRef = useRef(new Map<string, { count: number; timer: ReturnType<typeof setTimeout> }>());
  const sidebarTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const readSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const routerRef = useRef(router);
  routerRef.current = router;
  // The subscription mounts once; keep the latest play() (it closes over the
  // mute preference) without re-subscribing every time sound is toggled.
  const playRef = useRef(playNotificationSound);
  playRef.current = playNotificationSound;

  /**
   * Sidebar counters are derived from appointments/referrals/notifications.
   * Any of those changing can move a number, so refresh the single RPC query
   * (debounced: a burst of inserts costs one round-trip).
   */
  const refreshSidebarCounts = useCallback(() => {
    if (sidebarTimerRef.current) clearTimeout(sidebarTimerRef.current);
    sidebarTimerRef.current = setTimeout(() => {
      sidebarTimerRef.current = null;
      qc.invalidateQueries({ queryKey: [...SIDEBAR_COUNTS_KEY] }).catch(() => {});
    }, 300);
  }, [qc]);

  const bumpLink = useCallback((link: string | null, delta: 1 | -1) => {
    const key = linkKey(link);
    if (!key) return;
    setLinkCounts((prev) => {
      const next = new Map(prev);
      const v = (next.get(key) ?? 0) + delta;
      if (v <= 0) next.delete(key);
      else next.set(key, v);
      return next;
    });
  }, []);

  const fetchUnread = useCallback(async (uid: string) => {
    const supabase = createClient();
    const preview =
      "id, type, title, body, link, dedupe_key, created_at, payload, is_read, is_action_required, ref_type, ref_id";
    // Badge + tab counts are exact head counts (QA 1.5): the 200-row scan below
    // only tracks ids for read receipts, it never decides a number on screen.
    // Two previews (all / unread) so the bell's tabs each stay truthful.
    const [unread, counts, recent, recentUnread] = await Promise.all([
      supabase
        .from("notifications")
        .select(preview)
        .eq("profile_id", uid)
        .eq("is_read", false)
        .order("created_at", { ascending: false })
        .limit(200),
      notificationCounts(supabase),
      supabase
        .from("notifications")
        .select(preview)
        .eq("profile_id", uid)
        .order("created_at", { ascending: false })
        .limit(5),
      supabase
        .from("notifications")
        .select(preview)
        .eq("profile_id", uid)
        .eq("is_read", false)
        .order("created_at", { ascending: false })
        .limit(5),
    ]);
    if (unread.error) throw unread.error;
    if (recent.error) throw recent.error;
    if (recentUnread.error) throw recentUnread.error;
    const unreadRows = (unread.data ?? []) as IncomingNotification[];
    const recentRows = (recent.data ?? []) as IncomingNotification[];
    const recentUnreadRows = (recentUnread.data ?? []) as IncomingNotification[];
    // Legacy chat notices only stored a bare `/chat`; resolve the union once so
    // the three lists share a single pair of lookups.
    const resolved = await resolveNotificationLinks(
      supabase,
      [...unreadRows, ...recentRows, ...recentUnreadRows],
      uid
    );
    const linkById = new Map(resolved.map((row) => [row.id, row.link]));
    const withLink = (rows: IncomingNotification[]) =>
      rows.map((row) => ({ ...row, link: linkById.get(row.id) ?? row.link }));
    return {
      rows: withLink(unreadRows),
      counts,
      recent: withLink(recentRows),
      recentUnread: withLink(recentUnreadRows),
    };
  }, []);

  const applySnapshot = useCallback((
    rows: IncomingNotification[],
    counts: { total: number; unread: number },
    recent: IncomingNotification[],
    recentUnread: IncomingNotification[]
  ) => {
    unreadIdsRef.current = new Set(rows.map((r) => r.id));
    const m = new Map<string, number>();
    // Chat rows are one-per-message; the tab title reads people, so collapse
    // them to distinct conversations (thread/dm) instead of row count.
    const people = new Map<string, string>();
    for (const r of rows) {
      const key = linkKey(r.link);
      if (key) m.set(key, (m.get(key) ?? 0) + 1);
      if (r.type === "chat") {
        const conversation = chatConversationKey(r.link ?? null);
        if (conversation) people.set(r.id, conversation);
      }
    }
    chatPeopleRef.current = people;
    setUnreadCount(counts.unread);
    setTotalCount(counts.total);
    setLinkCounts(m);
    setChatPeopleCount(new Set(people.values()).size);
    setLatestNotices(recent.map(toBellItem));
    setLatestUnread(recentUnread.map(toBellItem));
  }, []);

  const loadUnread = useCallback(
    async (uid: string) => {
      const { rows, counts, recent, recentUnread } = await fetchUnread(uid);
      applySnapshot(rows, counts, recent, recentUnread);
    },
    [fetchUnread, applySnapshot]
  );

  // Bulk actions (the bell's "Mark all read") change rows the provider has
  // already snapshotted; re-reading keeps the badge and the preview in sync
  // without waiting for one realtime UPDATE per row.
  const refreshUnread = useCallback(async () => {
    const uid = uidRef.current;
    if (!uid) return;
    await loadUnread(uid);
  }, [loadUnread]);

  /** Optimistic local clearing used by both realtime UPDATEs and row opens. */
  const removeUnread = useCallback((id: string, link: string | null) => {
    if (!unreadIdsRef.current.has(id)) return;
    unreadIdsRef.current.delete(id);
    if (chatPeopleRef.current.delete(id)) {
      setChatPeopleCount(new Set(chatPeopleRef.current.values()).size);
    }
    setUnreadCount((c) => Math.max(0, c - 1));
    bumpLink(link, -1);
    // Keep the row in the bell preview — it is read, not hidden.
    setLatestNotices((prev) => prev.map((x) => (x.id === id ? { ...x, read: true } : x)));
    setLatestUnread((prev) => prev.filter((x) => x.id !== id));
    patchBoard<NotificationsBoardData>(qc, [...NOTIFICATIONS_BOARD_KEY], (prev) => ({
      ...prev,
      rows: prev.rows.map((n) => (n.id === id ? { ...n, is_read: true } : n)),
    }));
  }, [bumpLink, qc]);

  /**
   * Mark one notice read and open it (QA 1.7). The dot, row highlight and
   * sidebar badge clear immediately; the write goes to the DB so the UPDATE
   * subscription clears every other tab. A failed write re-reads the
   * authoritative unread set, which restores the dot instead of leaving a
   * false "read" behind.
   */
  const markRead = useCallback(
    async (id: string, link?: string | null): Promise<boolean> => {
      const known = latestNotices.find((n) => n.id === id);
      const href = link ?? known?.link ?? null;
      const tracked = unreadIdsRef.current.has(id);
      if (tracked) {
        removeUnread(id, href);
      } else {
        // Rows older than the 200-row unread snapshot are not tracked for
        // badge math, but their inbox row still needs to look read at once.
        setLatestNotices((prev) => prev.map((x) => (x.id === id ? { ...x, read: true } : x)));
        setLatestUnread((prev) => prev.filter((x) => x.id !== id));
        patchBoard<NotificationsBoardData>(qc, [...NOTIFICATIONS_BOARD_KEY], (prev) => ({
          ...prev,
          rows: prev.rows.map((n) => (n.id === id ? { ...n, is_read: true } : n)),
        }));
      }
      try {
        await markNotificationRead(createClient(), id);
        await Promise.all([
          qc.invalidateQueries({ queryKey: [...NOTIFICATION_COUNTS_KEY] }),
          qc.invalidateQueries({ queryKey: [...SIDEBAR_COUNTS_KEY] }),
        ]);
        return true;
      } catch {
        await Promise.all([
          refreshUnread().catch(() => {}),
          qc.invalidateQueries({ queryKey: [...NOTIFICATIONS_BOARD_KEY] }).catch(() => {}),
          qc.invalidateQueries({ queryKey: [...NOTIFICATION_COUNTS_KEY] }).catch(() => {}),
          qc.invalidateQueries({ queryKey: [...SIDEBAR_COUNTS_KEY] }).catch(() => {}),
        ]);
        return false;
      }
    },
    [latestNotices, removeUnread, qc, refreshUnread]
  );

  // Facebook-style tab title — the number of people with unread messages,
  // not the number of messages. "Chekie Message (3)" means three unread
  // conversations; further rows from the same thread keep it at (3).
  useEffect(() => {
    if (typeof document === "undefined") return;
    document.title =
      chatPeopleCount > 0 ? `Chekie Message (${chatPeopleCount})` : "Chekie";
  }, [chatPeopleCount]);

  // Staff heartbeat for the round-robin chat queue (00101). Realtime presence
  // is per-device and invisible to RPCs, so staff clients stamp
  // `counselors.last_seen_at` every 30s; the DB trigger drains waiting
  // students the moment a counselor becomes eligible. Non-counselors are a
  // no-op (the RPC updates zero rows), so this stays mounted once per session.
  useEffect(() => {
    let alive = true;
    const supabase = createClient();
    let timer: ReturnType<typeof setInterval> | null = null;

    const beat = () => {
      if (!alive) return;
      void chatCounselorHeartbeat(supabase).catch(() => {});
    };
    const start = () => {
      if (timer) return;
      beat();
      timer = setInterval(beat, 30_000);
    };
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = null;
    };

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (!alive) return;
      if (event === "SIGNED_OUT" || !session?.user) stop();
      else start();
    });
    supabase.auth
      .getUser()
      .then(({ data: { user } }) => {
        if (alive && user) start();
      })
      .catch(() => undefined);

    return () => {
      alive = false;
      subscription.unsubscribe();
      stop();
    };
  }, []);

  // Chat presence — who currently has the app open, shared with the mobile
  // student app through the same Realtime channel. Profile ids only (never
  // names or message content); the roster is ephemeral and lives entirely in
  // Realtime, not Postgres.
  useEffect(() => {
    let alive = true;
    const supabase = createClient();
    let unsubscribe: (() => void) | null = null;
    let currentUid: string | null = null;

    const start = (uid: string) => {
      if (!alive || currentUid === uid) return;
      currentUid = uid;
      unsubscribe?.();
      unsubscribe = subscribeChatPresence(supabase, uid, (online) => {
        if (alive) setOnlineProfiles(online);
      });
    };

    const stop = () => {
      currentUid = null;
      unsubscribe?.();
      unsubscribe = null;
      if (alive) setOnlineProfiles(new Set());
    };

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (!alive) return;
      if (event === "SIGNED_OUT" || !session?.user) stop();
      else start(session.user.id);
    });
    supabase.auth
      .getUser()
      .then(({ data: { user } }) => {
        if (alive && user) start(user.id);
      })
      .catch(() => undefined);

    return () => {
      alive = false;
      subscription.unsubscribe();
      unsubscribe?.();
    };
  }, []);

  useEffect(() => {
    let alive = true;
    const supabase = createClient();
    let ch: ReturnType<typeof supabase.channel> | null = null;

    const reset = () => {
      uidRef.current = null;
      unreadIdsRef.current = new Set();
      seenEventIdsRef.current = new Set();
      wasConnectedRef.current = false;
      hadDropRef.current = false;
      for (const { timer } of coalesceRef.current.values()) clearTimeout(timer);
      coalesceRef.current.clear();
      if (readSyncTimerRef.current) {
        clearTimeout(readSyncTimerRef.current);
        readSyncTimerRef.current = null;
      }
      setUnreadCount(0);
      setTotalCount(0);
      setLinkCounts(new Map());
      chatPeopleRef.current = new Map();
      setChatPeopleCount(0);
      setLatestNotices([]);
      setLatestUnread([]);
      setLastSeenAt(null);
      setConnection("disconnected");
      logEvent("SUBSCRIPTION_DISCONNECTED", { reason: "sign-out" });
    };

    const teardownChannel = () => {
      if (readSyncTimerRef.current) {
        clearTimeout(readSyncTimerRef.current);
        readSyncTimerRef.current = null;
      }
      if (ch) {
        supabase.removeChannel(ch);
        ch = null;
      }
    };

    // Fast-path row patch — the toast and the data land together. The
    // notification's dedupe_key encodes the entity id, so one indexed fetch
    // upserts the exact row instead of waiting on a full-board refetch.
    // touchBoards still reconciles everything else (aliases, trails, stats)
    // in the background right after.
    const patchEntityRow = async (dedupeKey: string | null) => {
      const supabase = createClient();
      try {
        const referralId = refIdFrom(dedupeKey, "referral");
        if (referralId) {
          const { data } = await supabase
            .from("referrals")
            .select(
              "id, referring_faculty_id, referring_personnel_id, student_id, student_name_text, student_no_text, reason, priority, status, assigned_counselor_id, created_at, updated_at"
            )
            .eq("id", referralId)
            .single();
          const row = data as ReferralsRow | null;
          if (!row?.id) return;
          let alias: string | null = null;
          if (row.student_id) {
            const { data: s } = await supabase.rpc("get_student_identities", { ids: [row.student_id] });
            alias = ((s ?? []) as { full_name: string }[])[0]?.full_name ?? null;
          }
          upsertReferralRow(qc, row, alias);
          return;
        }
        if (dedupeKey?.startsWith("appt:")) {
          const apptId = refIdFrom(dedupeKey, "appt");
          if (!apptId) return;
          const { data } = await supabase
            .from("appointments")
            .select("id, student_id, counselor_id, scheduled_at, ends_at, mode, status, concern, meeting_url, meeting_provider, meeting_event_id, meeting_created_at, is_follow_up, follow_up_of, source_referral_id, share_identity, created_at, pss10_id")
            .eq("id", apptId)
            .single();
          const row = data as BoardAppointment | null;
          if (!row?.id) return;
          // Paged boards: patch every loaded page holding the row (page 1
          // prepends when new); untouched pages are left alone.
          for (const entry of qc.getQueryCache().findAll({ queryKey: [...APPOINTMENTS_BOARD_KEY] })) {
            patchBoard<AppointmentsBoardData>(qc, entry.queryKey, (prev) => ({
              ...prev,
              appointments: prev.appointments.some((a) => a.id === row.id)
                ? prev.appointments.map((a) => (a.id === row.id ? { ...a, ...row } : a))
                : [row, ...prev.appointments],
            }));
          }
          return;
        }
        const announcementId = refIdFrom(dedupeKey, "announcement");
        if (announcementId) {
          const { data } = await supabase
            .from("announcements")
            .select("id, author_profile_id, title, body, audience, image_url, published_at, created_at")
            .eq("id", announcementId)
            .single();
          const row = data as AnnouncementsRow | null;
          if (!row?.id) return;
          patchBoard<AnnouncementsBoardData>(qc, [...ANNOUNCEMENTS_BOARD_KEY], (prev) => ({
            ...prev,
            rows: prev.rows.some((r) => r.id === row.id)
              ? prev.rows.map((r) => (r.id === row.id ? { ...r, ...row } : r))
              : [row, ...prev.rows],
          }));
        }
      } catch {
        // RLS or network said no — the background invalidate still converges.
      }
    };

    const touchBoards = (link: string | null) => {
      const key = linkKey(link);
      if (!key) return;
      for (const { prefix, key: boardKey } of BOARD_BY_LINK) {
        if (key === prefix || key.startsWith(`${prefix}/`)) {
          // Background reconcile only — cached rows stay on screen (the
          // boards use keepPreviousData), so lists never flash.
          qc.invalidateQueries({ queryKey: [...boardKey] }).catch(() => {});
        }
      }
    };

    const onInsert = (row: IncomingNotification) => {
      if (!row?.id || seenEventIdsRef.current.has(row.id)) return;
      seenEventIdsRef.current.add(row.id);
      if (seenEventIdsRef.current.size > 2000) seenEventIdsRef.current.clear();
      logEvent("REALTIME_EVENT_RECEIVED", { entityId: row.id, link: row.link ?? null, kind: "insert" });
      unreadIdsRef.current.add(row.id);
      if (row.type === "chat") {
        const conversation = chatConversationKey(row.link ?? null);
        if (conversation && !chatPeopleRef.current.has(row.id)) {
          chatPeopleRef.current.set(row.id, conversation);
          setChatPeopleCount(new Set(chatPeopleRef.current.values()).size);
        }
      }
      setUnreadCount((c) => c + 1);
      setTotalCount((c) => c + 1);
      bumpLink(row.link ?? null, 1);
      setLatestNotices((prev) =>
        prev.some((x) => x.id === row.id)
          ? prev.map((x) => (x.id === row.id ? { ...toBellItem(row), read: false } : x))
          : [toBellItem(row), ...prev].slice(0, 5)
      );
      setLatestUnread((prev) =>
        prev.some((x) => x.id === row.id)
          ? prev
          : [toBellItem(row), ...prev].slice(0, 5)
      );
      patchBoard<NotificationsBoardData>(qc, [...NOTIFICATIONS_BOARD_KEY], (prev) =>
        prev.rows.some((x) => x.id === row.id)
          ? prev
          : { ...prev, rows: [{ ...(row as NotificationsRow), is_read: false }, ...prev.rows] }
      );
      setLastSeenAt(row.created_at ?? new Date().toISOString());
      // Exact row first (single indexed fetch — lands with the toast), full
      // board reconcile right after (fills aliases, trails, stats).
      void patchEntityRow(row.dedupe_key ?? null).catch(() => {});
      touchBoards(row.link ?? null);
      refreshSidebarCounts();
      if (!row.title?.trim()) return;
      fireToast(row);
      // One tone per event (QA 1.8). Deduped by seenEventIds above, so a
      // retried INSERT or a second listener cannot double-play it.
      const sound = soundKindFor(row);
      if (sound) playRef.current(sound);
    };

    // Toast dispatch with burst coalescing: the first event toasts at once;
    // further same-type+link events inside the window replace it with an
    // aggregate ("3 referral updates") via a stable Sonner id. Counts, badge,
    // and cache still apply per event above — only the visible toast merges.
    // Chat toasts only when the recipient isn't looking at /chat (messages
    // land live there anyway); every other type always toasts, any page.
    const fireToast = (row: IncomingNotification) => {
      const silentChat = !!row.type && SILENT_TYPES.has(row.type);
      if (silentChat) {
        const onChatPage =
          typeof window !== "undefined" && window.location.pathname.startsWith("/chat");
        if (onChatPage) return;
      }
      const key = `${row.type ?? "other"}:${linkKey(row.link) ?? "none"}`;
      const prev = coalesceRef.current.get(key);
      const count = (prev?.count ?? 0) + 1;
      if (prev) clearTimeout(prev.timer);
      const timer = setTimeout(() => {
        const cur = coalesceRef.current.get(key);
        if (cur && cur.timer === timer) coalesceRef.current.delete(key);
      }, COALESCE_WINDOW_MS);
      coalesceRef.current.set(key, { count, timer });
      const action = notificationHref(row)
        ? { label: "Open", onClick: () => routerRef.current.push(notificationHref(row) as string) }
        : undefined;
      const opts = {
        ...(row.body?.trim() ? { description: row.body } : {}),
        position: "top-right" as const,
        ...(action ? { action } : {}),
        id: `evt-${key}`,
        // Notification toasts auto-dismiss after 4s if the user doesn't
        // close them first. (Actor-side mutation toasts keep the global
        // 2s duration; those confirm your own action, these demand attention.)
        duration: 4000,
      };
      if (silentChat) {
        logEvent("NOTIFICATION_DELIVERED", {
          entityId: row.id,
          link: row.link ?? null,
          tone: "message",
          coalesced: count,
        });
        toast.message(count > 1 ? `${count} new messages` : row.title, opts);
        return;
      }
      const tone = row.tone === "info" || row.tone === "error" ? row.tone : "success";
      logEvent("NOTIFICATION_DELIVERED", {
        entityId: row.id,
        link: row.link ?? null,
        tone,
        coalesced: count,
      });
      const show =
        tone === "error" ? toast.error : tone === "info" ? toast.info : toast.success;
      show(
        count > 1 ? `${count} ${COALESCE_LABEL[row.type ?? ""] ?? "updates"}` : row.title,
        opts
      );
    };

    const onUpdate = (row: IncomingNotification) => {
      if (!row?.id) return;
      // The preview list keeps read rows; flip the dot without dropping it.
      setLatestNotices((prev) =>
        prev.some((x) => x.id === row.id)
          ? prev.map((x) => (x.id === row.id ? { ...x, read: row.is_read === true } : x))
          : prev
      );
      if (row.is_read && !unreadIdsRef.current.has(row.id)) {
        // A row older than the unread snapshot window (or read on another
        // device) cannot be incremented/decremented locally without guessing.
        // Re-read the exact counts once the burst settles, so marking hundreds
        // read costs a single head count instead of one per event (QA 1.5).
        const uid = uidRef.current;
        if (uid) {
          if (readSyncTimerRef.current) clearTimeout(readSyncTimerRef.current);
          readSyncTimerRef.current = setTimeout(() => {
            readSyncTimerRef.current = null;
            void loadUnread(uid).catch(() => {});
          }, 400);
        }
        return;
      }
      // Read receipts (the only UPDATE this table sees) clear the badge
      // everywhere, with no extra query — the unread set is tracked locally.
      if (!unreadIdsRef.current.has(row.id)) return;
      if (!row.is_read) return;
      logEvent("REALTIME_EVENT_RECEIVED", { entityId: row.id, link: row.link ?? null, kind: "update" });
      removeUnread(row.id, row.link ?? null);
      setLastSeenAt(new Date().toISOString());
      refreshSidebarCounts();
    };

    // Reconnect reconcile — the DB is the source of truth, realtime is the
    // fast path. Diff current unread against the local set: missed INSERTs
    // replay through onInsert (toast + count + cache, deduped by event id),
    // rows read elsewhere are cleared, and every live board refreshes in the
    // background so no missed data change survives the drop.
    const resync = async (uid: string) => {
      let rows: IncomingNotification[];
      try {
        ({ rows } = await fetchUnread(uid));
      } catch {
        return;
      }
      if (!alive || uidRef.current !== uid) return;
      const fetched = new Set(rows.map((r) => r.id));
      const missed = rows
        .filter((r) => !unreadIdsRef.current.has(r.id))
        .sort((a, b) => +new Date(a.created_at) - +new Date(b.created_at));
      for (const row of missed) {
        if (!alive || uidRef.current !== uid) return;
        onInsert(row);
      }
      for (const id of [...unreadIdsRef.current]) {
        if (!fetched.has(id)) {
          const cached = qc
            .getQueryData<NotificationsBoardData>([...NOTIFICATIONS_BOARD_KEY])
            ?.rows.find((n) => n.id === id);
          removeUnread(id, cached?.link ?? null);
        }
      }
      // The preview list is read-state agnostic and may hold rows this client
      // never saw, so reload it (and the exact unread set) after the diff.
      await loadUnread(uid).catch(() => {});
      for (const { key: boardKey } of BOARD_BY_LINK) {
        qc.invalidateQueries({ queryKey: [...boardKey] }).catch(() => {});
      }
      setLastSeenAt(new Date().toISOString());
      logEvent("SUBSCRIPTION_RECONNECTED", { missed: missed.length });
      refreshSidebarCounts();
    };

    const setup = async (uid: string) => {
      if (uidRef.current === uid && ch) return;
      teardownChannel();
      uidRef.current = uid;
      setConnection("connecting");
      try {
        await loadUnread(uid);
      } catch {
        // Offline at boot — the channel still connects and later events
        // arrive live; resync on the next reconnect reconciles the gap.
      }
      if (!alive || uidRef.current !== uid) return;
      ch = supabase
        .channel(`global-notif-${uid}`)
        .on(
          "postgres_changes",
          { event: "INSERT", schema: "public", table: "notifications", filter: `profile_id=eq.${uid}` },
          (payload) => {
            if (alive) onInsert(payload.new as IncomingNotification);
          }
        )
        .on(
          "postgres_changes",
          { event: "UPDATE", schema: "public", table: "notifications", filter: `profile_id=eq.${uid}` },
          (payload) => {
            if (alive) onUpdate(payload.new as IncomingNotification);
          }
        )
        // Shared-queue truth: one head assigning a request must move every
        // other head's counter without a page visit (00063).
        .on("postgres_changes", { event: "*", schema: "public", table: "appointments" }, () => {
          if (alive) refreshSidebarCounts();
        })
        .on("postgres_changes", { event: "*", schema: "public", table: "referrals" }, () => {
          if (alive) refreshSidebarCounts();
        })
        // A student can reveal or hide their identity mid-conversation (00096).
        // Only the boolean crosses realtime; reload the thread so the open
        // conversation picks up the new share_identity and resolves identity.
        .on("postgres_changes", { event: "UPDATE", schema: "public", table: "chat_threads" }, () => {
          if (alive) qc.invalidateQueries({ queryKey: [...CHAT_BOARD_KEY] }).catch(() => {});
        })
        // An emergency access (or its review) moves the head's urgency badge.
        .on("postgres_changes", { event: "*", schema: "public", table: "break_glass_logs" }, () => {
          if (alive) refreshSidebarCounts();
        })
        .subscribe((status) => {
          if (!alive) return;
          if (status === "SUBSCRIBED") {
            setConnection("connected");
            if (hadDropRef.current) {
              // Reconnected after a drop — reconcile whatever was missed.
              hadDropRef.current = false;
              wasConnectedRef.current = true;
              void resync(uid).catch(() => {});
            } else if (!wasConnectedRef.current) {
              wasConnectedRef.current = true;
              logEvent("SUBSCRIPTION_CONNECTED", { channel: `global-notif-${uid}` });
              // Close the loadUnread() → subscribe() gap: rows inserted while
              // the channel was still connecting would otherwise be invisible
              // until the next reconnect.
              void resync(uid).catch(() => {});
            }
          } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
            // Supabase retries with backoff internally; resync runs on the
            // next SUBSCRIBED after a drop.
            if (wasConnectedRef.current) {
              hadDropRef.current = true;
              setConnection("reconnecting");
              logEvent("SUBSCRIPTION_RECONNECTING", { channel: `global-notif-${uid}`, status });
            } else {
              setConnection("connecting");
            }
          }
        });
    };

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (!alive) return;
      if (event === "SIGNED_OUT" || !session?.user) {
        teardownChannel();
        reset();
        return;
      }
      void setup(session.user.id).catch(() => {});
    });
    supabase.auth
      .getUser()
      .then(({ data: { user } }) => {
        if (alive && user) void setup(user.id).catch(() => {});
        else if (alive) setConnection("disconnected");
      })
      .catch(() => {
        if (alive) setConnection("disconnected");
      });

    return () => {
      alive = false;
      if (sidebarTimerRef.current) clearTimeout(sidebarTimerRef.current);
      subscription.unsubscribe();
      teardownChannel();
    };
    // Single mount per session — auth events drive (re)setup, never navigation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const value = useMemo<RealtimeContextValue>(
    () => ({
      unreadCount,
      totalCount,
      linkCounts,
      latestNotices,
      latestUnread,
      connection,
      onlineProfiles,
      lastSeenAt,
      refreshUnread,
      markRead,
    }),
    [
      unreadCount,
      totalCount,
      linkCounts,
      latestNotices,
      latestUnread,
      connection,
      onlineProfiles,
      lastSeenAt,
      refreshUnread,
      markRead,
    ]
  );

  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>;
}
