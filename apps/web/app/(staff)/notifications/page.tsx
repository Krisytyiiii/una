"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Bell, ChevronDown, Flame } from "lucide-react";
import { cn } from "@/lib/utils";
import { createClient } from "@/lib/supabase/client";
import { useQueryClient } from "@tanstack/react-query";
import {
  NOTIFICATIONS_BOARD_KEY,
  NOTIFICATION_COUNTS_KEY,
  fetchOlderNotifications,
  useNotificationCounts,
  useNotificationsBoard,
  type NotificationsBoardData,
  type NotificationsRow,
} from "@/lib/hooks/use-notifications-board";
import { markAllRead, groupNotifications, DEFAULT_NOTIFICATION_GROUP_WINDOW_HOURS } from "@dorsu/shared-services";
import { SIDEBAR_COUNTS_KEY } from "@/lib/hooks/use-sidebar-counts";
import { useRealtime } from "@/components/shared/realtime-provider";
import { patchBoard } from "@/lib/patch-board";
import { HoverMenu } from "@/components/shared/hover-menu";
import { Button, Badge, Card, Input } from "@/components/ui/primitives";
import { NotificationRow, NOTIFICATION_LEGEND, TYPE_META } from "@/components/notifications/NotificationRow";
import { timeAgo } from "@/lib/format";

type Notice = NotificationsRow;

const EMPTY_ROWS: Notice[] = [];

/** Shared /notifications — owner-scoped inbox with filters and mark-all-read. */
export default function NotificationsPage() {
  const qc = useQueryClient();
  const { refreshUnread, markRead: markNoticeRead } = useRealtime();
  const { data: board, isLoading, isError } = useNotificationsBoard();
  const { data: counts } = useNotificationCounts();
  const rows = board?.rows ?? EMPTY_ROWS;
  const loading = isLoading && !board;
  const [readFilter, setReadFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [busyAll, setBusyAll] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [markingRead, setMarkingRead] = useState<string | null>(null);
  const [readAnnouncement, setReadAnnouncement] = useState("");
  // Collapsed by default: a group shows one row until the reader expands it,
  // and every child keeps its own row, link and read state (QA 1.6).
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());

  // Stats live in a floating panel — same hover/click behavior as the
  // /appointments Stats menu. Closes on mouse leave, outside click, or Escape.
  const [statsOpen, setStatsOpen] = useState(false);
  const statsRef = useRef<HTMLDivElement>(null);
  const statsCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const openStats = () => {
    if (statsCloseTimer.current) clearTimeout(statsCloseTimer.current);
    setStatsOpen(true);
  };
  const scheduleStatsClose = () => {
    if (statsCloseTimer.current) clearTimeout(statsCloseTimer.current);
    statsCloseTimer.current = setTimeout(() => setStatsOpen(false), 150);
  };
  const toggleStats = () => {
    if (statsCloseTimer.current) clearTimeout(statsCloseTimer.current);
    setStatsOpen((v) => !v);
  };

  useEffect(() => {
    if (!statsOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (statsRef.current && !statsRef.current.contains(e.target as Node)) setStatsOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setStatsOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      if (statsCloseTimer.current) clearTimeout(statsCloseTimer.current);
    };
  }, [statsOpen]);

  useEffect(() => {
    if (isError) toast.error("Couldn't load notifications right now.");
  }, [isError]);

  // New arrivals stream in live via RealtimeProvider (root layout) — it
  // patches this board's cache and fires the toast, so this page owns no
  // subscription of its own.

  const stats = useMemo(() => {
    const unread = rows.filter((n) => !n.is_read);
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const byType = new Map<string, number>();
    for (const n of rows) byType.set(n.type, (byType.get(n.type) ?? 0) + 1);
    return {
      total: rows.length,
      unread: unread.length,
      today: rows.filter((n) => new Date(n.created_at).getTime() >= todayStart.getTime()).length,
      types: [...byType.entries()]
        .map(([type, count]) => ({ type, count, ...(TYPE_META[type] ?? { label: type, icon: Bell, tone: "info" as const }) }))
        .sort((a, b) => b.count - a.count),
    };
  }, [rows]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows
      .filter((n) => {
        if (readFilter === "unread") return !n.is_read;
        if (readFilter === "read") return n.is_read;
        return true;
      })
      .filter((n) => (typeFilter === "all" ? true : n.type === typeFilter))
      .filter((n) => (!q ? true : `${n.title} ${n.body ?? ""}`.toLowerCase().includes(q)))
      // Newest-first (QA 1.6): grouping depends on consecutive arrivals, so an
      // unread-first resort here would split groups unpredictably.
      .sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at));
  }, [rows, readFilter, typeFilter, query]);

  const grouped = useMemo(
    () => groupNotifications(visible, { windowHours: DEFAULT_NOTIFICATION_GROUP_WINDOW_HOURS }),
    [visible],
  );

  const toggleGroup = (key: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  // Exact All/Unread totals (head counts) — never the length of the loaded
  // page, so 350 unread reads 350 even when 50 rows are on screen (QA 1.5).
  const totalCount = counts?.total ?? stats.total;
  const unreadCount = counts?.unread ?? stats.unread;
  const readCount = Math.max(0, totalCount - unreadCount);

  const snapshot = () => qc.getQueryData<NotificationsBoardData>([...NOTIFICATIONS_BOARD_KEY]);
  const restore = (prev: NotificationsBoardData | undefined) => {
    if (prev) qc.setQueryData([...NOTIFICATIONS_BOARD_KEY], prev);
  };

  const markRead = async (id: string) => {
    if (markingRead) return;
    setMarkingRead(id);
    const link = rows.find((n) => n.id === id)?.link ?? null;
    // Shared optimistic path (QA 1.7): clears the row, bell dot and sidebar
    // badge before the write returns, then re-reads on failure.
    const ok = await markNoticeRead(id, link);
    if (!ok) toast.error("Couldn't mark that read — please try again.");
    else setReadAnnouncement("Notification marked as read.");
    setMarkingRead(null);
  };

  const markAllAsRead = async () => {
    if (!unreadCount) return;
    setBusyAll(true);
    const prev = snapshot();
    // The inbox is informational, so a blanket "mark all read" clears every
    // unread row, including appointment notices. The triage queue lives on the
    // appointments/referrals tables and keeps its own sidebar badge (00081),
    // so nothing waiting for action disappears from the board.
    patchBoard<NotificationsBoardData>(qc, [...NOTIFICATIONS_BOARD_KEY], (prev) => ({
      ...prev,
      rows: prev.rows.map((n) =>
        n.is_read ? n : { ...n, is_read: true, read_at: new Date().toISOString() }
      ),
    }));
    try {
      // Server-side update: clears every unread row, not just the 50 loaded here.
      const cleared = await markAllRead(createClient());
      await Promise.all([
        qc.invalidateQueries({ queryKey: [...NOTIFICATIONS_BOARD_KEY] }),
        qc.invalidateQueries({ queryKey: [...NOTIFICATION_COUNTS_KEY] }),
        qc.invalidateQueries({ queryKey: [...SIDEBAR_COUNTS_KEY] }),
      ]);
      await refreshUnread();
      toast.success(
        cleared > 0
          ? `Marked ${cleared} update${cleared === 1 ? "" : "s"} read.`
          : "Nothing to clear — your inbox is already read."
      );
    } catch {
      restore(prev);
      toast.error("Some items couldn't be marked read.");
    } finally {
      setBusyAll(false);
    }
  };

  const loadMore = async () => {
    if (!board?.hasMore || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await fetchOlderNotifications(board.nextCursor);
      qc.setQueryData<NotificationsBoardData>([...NOTIFICATIONS_BOARD_KEY], (prev) => {
        if (!prev) return prev;
        const seen = new Set(prev.rows.map((r) => r.id));
        const older = (page.rows as NotificationsRow[]).filter((r) => !seen.has(r.id));
        return {
          ...prev,
          rows: [...prev.rows, ...older],
          nextCursor: page.nextCursor,
          hasMore: page.hasMore,
        };
      });
    } catch {
      toast.error("Couldn't load older notifications — please try again.");
    } finally {
      setLoadingMore(false);
    }
  };

  const resetFilters = () => {
    setReadFilter("all");
    setTypeFilter("all");
    setQuery("");
  };

  const statCards: { label: string; value: number; pick: (() => void) | null }[] = [
    { label: "Total", value: totalCount, pick: resetFilters },
    { label: "Unread", value: unreadCount, pick: () => setReadFilter("unread") },
    { label: "Today", value: stats.today, pick: null },
    { label: "Types active", value: stats.types.length, pick: null },
  ];

  return (
    <div className="space-y-4">
      <span className="sr-only" role="status" aria-live="polite">
        {readAnnouncement}
      </span>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold">Notifications</h1>
          <p className="mt-1 max-w-[560px] text-sm leading-relaxed text-ink-muted">
            Your inbox — escalations, session changes, and office news land here first.
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <div ref={statsRef} className="relative" onMouseEnter={openStats} onMouseLeave={scheduleStatsClose}>
            <button
              type="button"
              onClick={toggleStats}
              onFocus={openStats}
              onBlur={scheduleStatsClose}
              aria-haspopup="dialog"
              aria-expanded={statsOpen}
              className="inline-flex h-8 items-center gap-1.5 rounded border border-ink/10 bg-white px-3 text-[13px] font-bold text-ink-soft shadow-card transition hover:border-primary-300 hover:text-primary-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400"
            >
              Stats
              <ChevronDown aria-hidden className={cn("h-4 w-4 shrink-0 text-ink-faint transition-transform duration-200", statsOpen && "rotate-180")} />
            </button>
            {statsOpen && (
              <div
                role="dialog"
                aria-label="Notification stats"
                className="absolute right-0 top-full z-20 mt-2 w-72 overflow-hidden rounded-lg border border-ink/10 bg-white py-1 shadow-card"
              >
                {loading ? (
                  <div className="animate-pulse px-4 py-3" aria-hidden>
                    <div className="h-10 rounded-lg bg-ink/10" />
                    <div className="mt-2 h-10 rounded-lg bg-ink/10" />
                    <div className="mt-2 h-10 rounded-lg bg-ink/10" />
                  </div>
                ) : (
                  statCards.map((s) =>
                    s.pick ? (
                      <button
                        key={s.label}
                        type="button"
                        onClick={() => {
                          s.pick?.();
                          setStatsOpen(false);
                        }}
                        title={`Filter by ${s.label}`}
                        className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition hover:bg-cream focus-visible:outline-none focus-visible:bg-cream"
                      >
                        <span className="text-[13px] font-medium text-ink-muted">{s.label}</span>
                        <span className="font-display text-xl font-bold text-ink">{s.value}</span>
                      </button>
                    ) : (
                      <div
                        key={s.label}
                        className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left"
                      >
                        <span className="text-[13px] font-medium text-ink-muted">{s.label}</span>
                        <span className="font-display text-xl font-bold text-ink">{s.value}</span>
                      </div>
                    )
                  )
                )}
              </div>
            )}
          </div>
          <Button variant="outline" size="sm" loading={busyAll} disabled={busyAll || !unreadCount} onClick={markAllAsRead}>
            {busyAll ? "Clearing…" : `Mark all read (${unreadCount})`}
          </Button>
        </div>
      </div>

      {/* Inbox — filters live inside, above the list */}
      <Card className="p-0">
        {/* Legend (QA 1.3): decode the icon/colour once. Derived from the same
            TYPE_META the rows render, so the two cannot drift apart. */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-ink/10 px-4 py-3 sm:px-5">
          <span className="text-[11px] font-bold uppercase tracking-wide text-ink-faint">Legend</span>
          {NOTIFICATION_LEGEND.map((item) => {
            const LegendIcon = item.icon;
            return (
              <span
                key={item.key}
                className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-ink-muted"
              >
                <LegendIcon
                  aria-hidden
                  className={cn(
                    "h-3.5 w-3.5",
                    item.tone === "danger"
                      ? "text-red-600"
                      : item.tone === "warning"
                        ? "text-yellow-700"
                        : item.tone === "success"
                          ? "text-green-700"
                          : "text-primary-600"
                  )}
                />
                {item.label}
                {item.key === "escalated" && (
                  <span aria-hidden className="ml-0.5 h-3 w-1 rounded-sm bg-red-600" />
                )}
              </span>
            );
          })}
        </div>
        {/* All / Unread / Read tabs. Counts are exact head counts, and the
            switch is a client-side filter over the loaded pages — no refetch,
            no scroll jump (QA 1.5). */}
        <div role="tablist" aria-label="Filter notifications by read state" className="flex flex-wrap items-center gap-1 border-b border-ink/10 px-4 py-2 sm:px-5">
          {([
            { id: "all", label: "All", value: totalCount },
            { id: "unread", label: "Unread", value: unreadCount },
            { id: "read", label: "Read", value: readCount },
          ] as const).map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={readFilter === t.id}
              onClick={() => setReadFilter(t.id)}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400",
                readFilter === t.id
                  ? "bg-primary-50 text-primary-800"
                  : "text-ink-muted hover:bg-ink/[0.04] hover:text-ink"
              )}
            >
              {t.label}
              <span className={cn("text-[11px] font-bold", readFilter === t.id ? "text-primary-600" : "text-ink-faint")}>
                {t.value}
              </span>
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3 p-4 sm:px-5">
          <Input
            placeholder="Search title or message…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full sm:w-56"
          />
          <div className="flex flex-wrap items-center gap-3 sm:ml-auto">
            <HoverMenu
              ariaLabel="Filter by type"
              align="right"
              buttonLabel={
                <>Type: {typeFilter === "all" ? "All" : (TYPE_META[typeFilter]?.label ?? typeFilter)}</>
              }
              options={[
                { value: "all", label: `All types · ${totalCount}` },
                ...stats.types.map((t) => ({ value: t.type, label: `${t.label} · ${t.count}` })),
              ]}
              value={typeFilter}
              onPick={setTypeFilter}
            />
          </div>
        </div>
        <p className="px-4 text-xs font-medium text-ink-faint sm:px-5">
          Showing {visible.length} of {rows.length} loaded · {totalCount} total · newest first.
        </p>
        <div className="mt-3 px-2 pb-2">
        {loading && (
          <div className="animate-pulse space-y-2 p-2" aria-hidden>
            <div className="h-16 rounded-lg bg-ink/10" />
            <div className="h-16 rounded-lg bg-ink/10" />
            <div className="h-16 rounded-lg bg-ink/10" />
          </div>
        )}
        {!loading && !visible.length && (
          <p className="px-4 py-10 text-center text-sm text-ink-muted">
            {rows.length ? "Nothing matches these filters." : "All caught up — new alerts will land here with a toast."}
          </p>
        )}
        <ul className="divide-y divide-ink/10">
          {grouped.map((entry) => {
            if (entry.kind === "single") {
              const n = entry.row;
              return (
                <NotificationRow
                  key={n.id}
                  notice={n}
                  markingRead={markingRead === n.id}
                  onMarkRead={markRead}
                />
              );
            }
            const meta = TYPE_META[entry.type] ?? { label: entry.type, icon: Bell, tone: "info" as const };
            const Icon = entry.urgent ? Flame : meta.icon;
            const expanded = expandedGroups.has(entry.key);
            return (
              <li key={entry.key} className="py-1">
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => toggleGroup(entry.key)}
                  className={cn(
                    "flex w-full items-start gap-3 rounded-lg px-3 py-3 text-left transition-colors hover:bg-cream focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400",
                    entry.urgent
                      ? "border-l-4 border-red-600 bg-red-50/50 pl-2"
                      : entry.unread
                        ? "bg-blue-50/60"
                        : ""
                  )}
                >
                  <span
                    aria-hidden
                    className={cn(
                      "flex h-10 w-10 shrink-0 items-center justify-center rounded-full",
                      entry.urgent
                        ? "bg-red-600 text-white"
                        : entry.unread
                          ? "bg-primary-600 text-white"
                          : "bg-ink/10 text-ink-muted"
                    )}
                  >
                    <Icon className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1 leading-snug">
                    <span className="flex flex-wrap items-center gap-2">
                      <span
                        className={cn(
                          "truncate text-sm",
                          entry.unread && !entry.urgent ? "font-bold text-ink" : "font-semibold text-ink-soft"
                        )}
                      >
                        {meta.label} update ({entry.items.length})
                      </span>
                      <Badge tone={entry.urgent ? "danger" : meta.tone}>
                        {entry.urgent ? "Escalated" : meta.label}
                      </Badge>
                    </span>
                    <span className="mt-0.5 block text-[13px] leading-relaxed text-ink-muted">
                      {entry.items.length} updates on the same record · newest {timeAgo(entry.latestAt)}
                    </span>
                    <span className="mt-1 inline-flex items-center gap-1 text-[11.5px] font-bold text-primary-600">
                      {expanded ? "Hide updates" : "Show updates"}
                      <ChevronDown
                        aria-hidden
                        className={cn("h-3.5 w-3.5 transition-transform duration-200", expanded && "rotate-180")}
                      />
                    </span>
                  </span>
                  {entry.unread && (
                    <span aria-label="Unread" className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full bg-primary-600" />
                  )}
                </button>
                {expanded && (
                  <ul className="ml-4 mt-1 space-y-1 border-l border-ink/10 pl-2">
                    {entry.items.map((n) => (
                      <NotificationRow
                        key={n.id}
                        notice={n}
                        markingRead={markingRead === n.id}
                        onMarkRead={markRead}
                      />
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
        {/* Keyset "Load more" — appends the next older page instead of
            refetching, so the rows already on screen never shift (QA 1.5). */}
        {board?.hasMore && (
          <div className="flex justify-center border-t border-ink/10 px-4 py-3">
            <Button variant="outline" size="sm" loading={loadingMore} onClick={() => void loadMore()}>
              {loadingMore ? "Loading…" : "Load older notifications"}
            </Button>
          </div>
        )}
        </div>
      </Card>
    </div>
  );
}
