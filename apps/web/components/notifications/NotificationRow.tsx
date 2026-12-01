"use client";

import Link from "next/link";
import {
  Bell,
  CalendarDays,
  ClipboardList,
  Flame,
  Inbox,
  Loader2,
  Megaphone,
  MessagesSquare,
  Star,
} from "lucide-react";
import { Badge } from "@/components/ui/primitives";
import { timeAgo } from "@/lib/format";
import { notificationDescription, notificationHref } from "@/lib/notification-detail";
import type { NotificationsRow } from "@/lib/hooks/use-notifications-board";

export const TYPE_META: Record<string, { label: string; icon: typeof Bell; tone: "info" | "success" | "warning" | "danger" }> = {
  appointment: { label: "Session", icon: CalendarDays, tone: "info" },
  referral: { label: "Referral", icon: Inbox, tone: "warning" },
  announcement: { label: "News", icon: Megaphone, tone: "info" },
  chat: { label: "Chat", icon: MessagesSquare, tone: "success" },
  assessment: { label: "Check-in", icon: ClipboardList, tone: "success" },
  system: { label: "System", icon: Bell, tone: "danger" },
};

/**
 * Legend shown once on the Notifications page (QA 1.3). Derived from the same
 * TYPE_META the rows render, so an icon or colour can never drift between the
 * two. "Escalated" is a payload state rather than a type, so it is listed
 * explicitly with the icon the row swaps in for `urgent: true`.
 */
export const NOTIFICATION_LEGEND: {
  key: string;
  label: string;
  icon: typeof Bell;
  tone: "info" | "success" | "warning" | "danger" | "muted";
}[] = [
  { key: "appointment", ...TYPE_META.appointment },
  { key: "referral", ...TYPE_META.referral },
  { key: "escalated", label: "Escalated", icon: Flame, tone: "danger" },
  { key: "announcement", ...TYPE_META.announcement },
  { key: "chat", ...TYPE_META.chat },
  { key: "assessment", ...TYPE_META.assessment },
  { key: "feedback", label: "Feedback", icon: Star, tone: "info" },
  { key: "system", ...TYPE_META.system },
];

/**
 * NotificationRow — inbox row with TYPE_META icon/tone + timeAgo + mark-read.
 *
 * QA 1.7: the whole row is the open action. A primary click marks the notice
 * read (optimistically, via the parent) and follows its deep link; modified
 * clicks are left to the browser so "open in new tab" never clears the dot
 * here. The separate "Mark read" button remains for readers who want to clear
 * a row without navigating.
 */
export function NotificationRow({
  notice,
  markingRead = false,
  onMarkRead,
}: {
  notice: NotificationsRow;
  markingRead?: boolean;
  onMarkRead: (id: string) => void;
}) {
  const n = notice;
  // Feedback arrives as type "system" (the enum has no feedback
  // value) — present it neutrally, never with the red System badge.
  const meta =
    n.link?.startsWith("/feedback")
      ? { label: "Feedback", icon: Star, tone: "info" as const }
      : (TYPE_META[n.type] ?? { label: n.type, icon: Bell, tone: "info" as const });
  const Icon = meta.icon;
  // One informative phrase per row: "Session rejected for Client-2000 on
  // Dec 2, 1:00 AM." Chat names the sender only, never the message body.
  const description = notificationDescription(n);
  // QA 1.3: escalation is a payload fact, so it renders red even after the row
  // is read. Colour is never the only signal — the icon and the badge label
  // both change ("Referral" → "Escalated") and the left rule adds a shape cue.
  const urgent = n.payload?.urgent === true;
  const RowIcon = urgent ? Flame : Icon;
  const badgeLabel = urgent ? "Escalated" : meta.label;
  const badgeTone = urgent ? "danger" : meta.tone;
  const iconClass = urgent
    ? "bg-red-600 text-white"
    : n.is_read
      ? "bg-ink/10 text-ink-muted"
      : "bg-primary-600 text-white";
  const href = notificationHref(n) ?? "/notifications";
  return (
    <li
      className={`group relative flex items-start gap-2 rounded-lg px-3 py-3 transition-colors ${
        urgent
          ? "border-l-4 border-red-600 bg-red-50/50 pl-2"
          : n.is_read
            ? "hover:bg-cream"
            : "bg-blue-50/60 hover:bg-blue-50"
      }`}
    >
      <Link
        href={href}
        onClick={(e) => {
          // Let middle/cmd/ctrl/shift clicks open a new tab without changing
          // this tab's read state.
          if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          if (!n.is_read) onMarkRead(n.id);
        }}
        aria-label={`${n.title}${n.is_read ? "" : " (unread)"}${description ? ` — ${description}` : ""}`}
        className="flex min-w-0 flex-1 items-start gap-3 rounded-md after:absolute after:inset-0 after:rounded-lg after:content-[''] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400"
      >
        <span
          aria-hidden
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${iconClass}`}
        >
          <RowIcon className="h-4 w-4" />
        </span>
        <span className="min-w-0 flex-1 leading-snug">
          <span className="flex flex-wrap items-center gap-2">
            <span className={`truncate text-sm group-hover:underline ${n.is_read && !urgent ? "font-semibold text-ink-soft" : "font-bold text-ink"}`}>
              {n.title}
            </span>
            <Badge tone={badgeTone}>{badgeLabel}</Badge>
          </span>
          {description && (
            <span className="mt-0.5 line-clamp-2 block text-[13px] leading-relaxed text-ink-muted">{description}</span>
          )}
          <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] font-medium text-ink-faint">
            <span>{timeAgo(n.created_at)}</span>
            {href !== "/notifications" && <span className="font-bold text-primary-600">Open</span>}
          </span>
        </span>
      </Link>
      <span className="relative z-10 flex shrink-0 flex-col items-end gap-1.5">
        {!n.is_read && (
          <span aria-label="Unread" className="mt-1.5 h-2.5 w-2.5 rounded-full bg-primary-600" />
        )}
        {!n.is_read && (
          <button
            type="button"
            onClick={() => onMarkRead(n.id)}
            disabled={markingRead}
            className="inline-flex h-6 items-center gap-1.5 rounded-full px-2 text-[11.5px] font-bold text-primary-600 transition hover:bg-blue-50 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400 disabled:opacity-50"
          >
            {markingRead && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />}
            {markingRead ? "Marking…" : "Mark read"}
          </button>
        )}
      </span>
    </li>
  );
}
