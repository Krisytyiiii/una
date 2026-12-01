"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ClipboardList,
  Inbox,
  MessageSquare,
  Radio,
  Sparkles,
  type LucideIcon,
} from "lucide-react";
import { useSidebarCounts } from "@/lib/hooks/use-sidebar-counts";
import { useSessionsCalendar } from "@/lib/hooks/use-sessions-calendar";
import { formatWhen } from "@/lib/format";
import { sessionPhase } from "@/lib/calendar";
import { cn } from "@/lib/utils";
import { useRoutePending } from "./route-pending";

const REMINDER_WINDOW_MS = 24 * 60 * 60_000;
const SOON_WINDOW_MS = 30 * 60_000;

/** "in 5 min" / "in 3h 20m" / "in 1d" — short, no separator dots. */
function relativeLabel(ms: number): string {
  const mins = Math.max(0, Math.round(ms / 60_000));
  if (mins < 1) return "starting now";
  if (mins < 60) return `in ${mins} min`;
  const hours = Math.floor(mins / 60);
  const rest = mins % 60;
  if (hours < 24) return rest ? `in ${hours}h ${rest}m` : `in ${hours}h`;
  return `in ${Math.ceil(hours / 24)}d`;
}

type Tone = "urgent" | "accent" | "normal";

type FocusItem = {
  key: string;
  href: string;
  icon: LucideIcon;
  label: string;
  detail: string;
  tone: Tone;
};

/** Tinted icon chip per tone — the main splash of color on each row. */
const CHIP_TONE: Record<Tone, string> = {
  urgent: "bg-accent-100 text-accent-700 ring-accent-200",
  accent: "bg-primary-100 text-primary-700 ring-primary-200",
  normal: "bg-primary-50 text-primary-600 ring-primary-100",
};

const LABEL_TONE: Record<Tone, string> = {
  urgent: "text-accent-700",
  accent: "text-ink",
  normal: "text-ink-soft",
};

/**
 * Bottom-of-rail "what needs me" card for the guidance head and counselors.
 *
 * It answers the question the sidebar badges can't: which of my queues is the
 * next thing to act on, is a session about to start, and did any confirmed
 * session pass without an outcome. Everything is derived from the same two
 * cached queries the sidebar already warms (sidebar counters + sessions
 * calendar), so mounting it adds no extra requests once either is loaded.
 */
export function SidebarAttention({
  role,
  onNavigate,
}: {
  role?: string | null;
  onNavigate?: () => void;
}) {
  // Admin/faculty have no session queue; skip the card (and its queries).
  if (role !== "guidance_head" && role !== "counselor") return null;
  return <AttentionCard role={role} onNavigate={onNavigate} />;
}

function AttentionCard({
  role,
  onNavigate,
}: {
  role: "guidance_head" | "counselor";
  onNavigate?: () => void;
}) {
  const { data: counts } = useSidebarCounts();
  const { data: calendar } = useSessionsCalendar();
  const [now, setNow] = useState(() => Date.now());
  const { startNavigation } = useRoutePending();

  // Keep the "in 12 min" countdown and live/past state honest while the rail
  // is open without refetching the calendar.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const { live, next, needsOutcome } = useMemo(() => {
    const rows = calendar?.sessions ?? [];
    let live: (typeof rows)[number] | null = null;
    let next: (typeof rows)[number] | null = null;
    let needsOutcome = 0;
    for (const s of rows) {
      const phase = sessionPhase(s.scheduled_at, s.ends_at, now);
      if (phase === "past") {
        needsOutcome += 1;
        continue;
      }
      if (phase === "live") {
        if (!live || new Date(s.scheduled_at).getTime() < new Date(live.scheduled_at).getTime()) {
          live = s;
        }
        continue;
      }
      if (!next || new Date(s.scheduled_at).getTime() < new Date(next.scheduled_at).getTime()) {
        next = s;
      }
    }
    return { live, next, needsOutcome };
  }, [calendar, now]);

  const items = useMemo<FocusItem[]>(() => {
    const out: FocusItem[] = [];
    const diff = next ? new Date(next.scheduled_at).getTime() - now : 0;
    const withinDay = next !== null && diff > 0 && diff <= REMINDER_WINDOW_MS;

    // A session in progress or starting soon outranks every queue.
    if (live) {
      out.push({
        key: "live",
        href: `/sessions?appointment=${live.id}`,
        icon: Radio,
        label: "Session live now",
        detail: `Started ${formatWhen(live.scheduled_at)}`,
        tone: "urgent",
      });
    } else if (next && withinDay) {
      out.push({
        key: "session",
        href: `/sessions?appointment=${next.id}`,
        icon: CalendarClock,
        label: `Session ${relativeLabel(diff)}`,
        detail: formatWhen(next.scheduled_at),
        tone: diff <= SOON_WINDOW_MS ? "urgent" : "accent",
      });
    }

    // Confirmed sessions that ran but were never closed — the head's main
    // oversight nudge, and the counselor's own paperwork debt.
    if (needsOutcome > 0) {
      out.push({
        key: "outcome",
        href: "/sessions",
        icon: AlertTriangle,
        label: `${needsOutcome} session${needsOutcome === 1 ? "" : "s"} need outcome`,
        detail: "Close the record while it's fresh",
        tone: "accent",
      });
    }

    // The head assigns requests; counselors action the ones already on them.
    const unassigned = counts?.unassigned_requests ?? 0;
    const requests = counts?.appointment_requests ?? 0;
    const pending = role === "guidance_head" ? unassigned || requests : requests;
    if (pending > 0) {
      out.push({
        key: "appointments",
        href: "/appointments",
        icon: ClipboardList,
        label: `${pending} appointment request${pending === 1 ? "" : "s"}`,
        detail: unassigned > 0 ? `${unassigned} still unassigned` : "Waiting on you",
        tone: "normal",
      });
    }

    const referrals = counts?.referrals_to_triage ?? 0;
    if (referrals > 0) {
      out.push({
        key: "referrals",
        href: "/referrals",
        icon: Inbox,
        label: `${referrals} referral${referrals === 1 ? "" : "s"} to triage`,
        detail: (counts?.referrals_escalated ?? 0) > 0 ? "Includes escalated cases" : "Assign a counselor",
        tone: (counts?.referrals_escalated ?? 0) > 0 ? "urgent" : "normal",
      });
    }

    if (role === "counselor") {
      const chat = counts?.chat_unread ?? 0;
      if (chat > 0) {
        out.push({
          key: "chat",
          href: "/chat",
          icon: MessageSquare,
          label: `${chat} unread conversation${chat === 1 ? "" : "s"}`,
          detail: "Reply to students",
          tone: "normal",
        });
      }
    }

    // Anything still ahead beyond tomorrow stays visible, just lower priority.
    if (!live && next && !withinDay) {
      out.push({
        key: "next",
        href: `/sessions?appointment=${next.id}`,
        icon: CalendarClock,
        label: "Next session",
        detail: formatWhen(next.scheduled_at),
        tone: "normal",
      });
    }

    return out;
  }, [live, next, needsOutcome, counts, role, now]);

  const visible = items.slice(0, 3);
  const hasUrgent = visible.some((i) => i.tone === "urgent");

  return (
    <div className="shrink-0 border-t border-ink/10 px-3 py-3">
      <section
        aria-label="What needs attention"
        className={cn(
          "overflow-hidden rounded-xl border shadow-card",
          hasUrgent ? "border-accent-200 bg-accent-50/40" : "border-primary-200 bg-primary-50/40"
        )}
      >
        {/* Banner header — solid wash of color so the card reads as an alert,
            not another plain panel in the rail. */}
        <div
          className={cn(
            "flex items-center gap-2 px-3 py-2.5 text-white",
            hasUrgent
              ? "bg-gradient-to-r from-accent-700 via-accent-600 to-accent-500"
              : "bg-gradient-to-r from-primary-800 via-primary-700 to-primary-600"
          )}
        >
          <span
            aria-hidden
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white/20 ring-1 ring-inset ring-white/30"
          >
            <Sparkles className="h-3.5 w-3.5" />
          </span>
          <p className="min-w-0 flex-1 truncate text-[10.5px] font-bold uppercase tracking-[0.12em]">
            Needs attention
          </p>
          {visible.length > 0 && (
            <span className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-white/20 px-1.5 text-[10px] font-bold tabular-nums ring-1 ring-inset ring-white/30">
              {visible.length}
            </span>
          )}
        </div>

        {visible.length ? (
          <ul className="divide-y divide-white/70">
            {visible.map((item) => {
              const Icon = item.icon;
              return (
                <li key={item.key}>
                  <Link
                    href={item.href}
                    onClick={(e) => {
                      if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                        startNavigation(item.href.split("?")[0]);
                        onNavigate?.();
                      }
                    }}
                    className="group flex items-start gap-2.5 bg-white/80 px-3 py-2.5 transition-colors hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-400"
                  >
                    <span
                      className={cn(
                        "mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ring-1 ring-inset",
                        CHIP_TONE[item.tone]
                      )}
                    >
                      <Icon className="h-4 w-4" aria-hidden />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={cn("block truncate text-[12px] font-bold", LABEL_TONE[item.tone])}>
                        {item.label}
                      </span>
                      <span className="mt-0.5 block truncate text-[10.5px] font-medium text-ink-muted">
                        {item.detail}
                      </span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="flex items-start gap-2.5 bg-white/80 px-3 py-3">
            <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary-100 text-primary-700 ring-1 ring-inset ring-primary-200">
              <CheckCircle2 className="h-4 w-4" aria-hidden />
            </span>
            <span className="min-w-0">
              <span className="block text-[12px] font-bold text-ink">You&apos;re all caught up</span>
              <span className="mt-0.5 block text-[10.5px] font-medium text-ink-muted">
                No sessions or queues need you right now.
              </span>
            </span>
          </div>
        )}
      </section>
    </div>
  );
}
