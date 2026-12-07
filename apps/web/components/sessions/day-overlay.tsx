"use client";

import { useEffect } from "react";
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock,
  MapPin,
  Video,
  X,
} from "lucide-react";
import type { CalendarSession } from "@/lib/hooks/use-sessions-calendar";
import {
  STATUS_PILL,
  formatTime,
  isSessionLive,
  sessionEndMs,
  sessionPhase,
  statusLabel,
} from "@/lib/calendar";
import { cn } from "@/lib/utils";
import { SESSION_SOURCE_LABEL, sessionSource } from "@dorsu/shared-services";
import { FOCUS_RING } from "@/lib/hooks/use-focus-row";
import { SessionDetail } from "./session-detail";

/** "60 min" for the session chip, falling back to the default session length. */
function durationLabel(session: CalendarSession): string {
  const start = new Date(session.scheduled_at).getTime();
  const end = sessionEndMs(session.scheduled_at, session.ends_at);
  const minutes = Math.round((end - start) / 60_000);
  return Number.isFinite(minutes) && minutes > 0 ? `${minutes} min` : "Session";
}

/**
 * Day-details drawer for the full-width session calendar.
 *
 * Mirrors the appointment detail drawer: a right-side sheet on desktop, full
 * width on phones, with a sticky header, scrollable body, and a footer hint.
 * Clicking any date opens that day's confirmed sessions; a session expands in
 * place for the full record and the counselor Complete / No-show actions.
 * Closes on Escape / backdrop / the close button and locks page scroll.
 */
export function DayOverlay({
  day,
  sessions,
  selected,
  focusedId,
  aliases,
  counselorNames,
  role,
  now,
  busyId,
  canManage,
  onClose,
  onSelect,
  onComplete,
  onNoShow,
}: {
  day: Date;
  sessions: CalendarSession[];
  selected: CalendarSession | null;
  /** QA 1.9 deep-link highlight — the session opened from a notification. */
  focusedId?: string | null;
  aliases: Map<string, string>;
  counselorNames: Map<string, string>;
  role: string | null;
  now: number;
  /** Session id with an in-flight outcome mutation. */
  busyId: string | null;
  canManage: (session: CalendarSession) => boolean;
  onClose: () => void;
  onSelect: (id: string | null) => void;
  onComplete: (session: CalendarSession) => void;
  onNoShow: (session: CalendarSession) => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  const liveCount = sessions.filter((s) => isSessionLive(s.scheduled_at, s.ends_at, now)).length;
  const needsOutcome = sessions.filter(
    (s) => sessionPhase(s.scheduled_at, s.ends_at, now) === "past"
  ).length;
  const fullDate = day.toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
  const shortDay = day.toLocaleDateString("en-US", { month: "short", day: "numeric" });

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end p-0 sm:p-3"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sessions-day-title"
    >
      <div
        aria-hidden
        className="absolute inset-0 animate-in bg-ink/40 fade-in duration-200"
        onClick={onClose}
      />

      {/* Right-side drawer: full width on phones, a fixed sheet from sm up. */}
      <div className="no-scrollbar relative flex h-full w-full animate-in flex-col overflow-y-auto border-l border-ink/10 bg-white shadow-2xl slide-in-from-right duration-200 sm:max-w-lg sm:rounded-2xl sm:border">
        {/* Header */}
        <div className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-ink/10 bg-white px-6 pb-4 pt-5">
          <div className="flex min-w-0 items-center gap-3">
            <span
              aria-hidden
              className="flex h-12 w-12 shrink-0 flex-col items-center justify-center rounded-xl bg-primary-600 text-white shadow-soft"
            >
              <span className="text-[10px] font-bold uppercase tracking-wider text-white/80">
                {day.toLocaleDateString("en-US", { month: "short" })}
              </span>
              <span className="font-display text-lg font-bold leading-none">{day.getDate()}</span>
            </span>
            <div className="min-w-0">
              <p className="text-[11px] font-bold uppercase tracking-wider text-ink-faint">
                Day schedule
              </p>
              <h2
                id="sessions-day-title"
                className="truncate font-display text-lg font-bold leading-tight text-ink"
              >
                {fullDate}
              </h2>
              <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12px] text-ink-muted">
                <span>
                  {sessions.length
                    ? `${sessions.length} session${sessions.length > 1 ? "s" : ""} scheduled`
                    : "No sessions scheduled"}
                </span>
                {liveCount > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-accent-100 px-2 py-0.5 text-[10.5px] font-bold text-accent-700">
                    <span aria-hidden className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent-600" />
                    {liveCount} live now
                  </span>
                )}
                {needsOutcome > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-accent-100 px-2 py-0.5 text-[10.5px] font-bold text-accent-700">
                    <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-accent-600" />
                    {needsOutcome} need outcome
                  </span>
                )}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close day details"
            onClick={onClose}
            autoFocus
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-cream hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>

        <div className="flex-1 px-6 py-5">
          {selected ? (
            <>
              <button
                type="button"
                onClick={() => onSelect(null)}
                className="mb-3 inline-flex items-center gap-1 rounded text-[12px] font-bold text-primary-700 transition-colors hover:text-primary-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400"
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden />
                Back to {shortDay}
              </button>
              <div
                id={`focus-${selected.id}`}
                className={cn("rounded-xl", focusedId === selected.id && FOCUS_RING)}
              >
                <SessionDetail
                  session={selected}
                  alias={
                    selected.student_id ? (aliases.get(selected.student_id) ?? "Student") : "Walk-in"
                  }
                  counselorName={
                    selected.counselor_id
                      ? (counselorNames.get(selected.counselor_id) ?? "Counselor")
                      : "Unassigned"
                  }
                  showCounselor={role === "guidance_head"}
                  onClear={() => onSelect(null)}
                  now={now}
                  canManage={canManage(selected)}
                  busy={busyId === selected.id}
                  onComplete={() => onComplete(selected)}
                  onNoShow={() => onNoShow(selected)}
                />
              </div>
            </>
          ) : sessions.length ? (
            <ul className="space-y-2.5">
              {sessions.map((s) => {
                const alias = s.student_id ? (aliases.get(s.student_id) ?? "Student") : "Walk-in";
                const live = isSessionLive(s.scheduled_at, s.ends_at, now);
                const past = sessionPhase(s.scheduled_at, s.ends_at, now) === "past";
                const counselor =
                  role === "guidance_head" && s.counselor_id
                    ? (counselorNames.get(s.counselor_id) ?? "Counselor")
                    : null;
                return (
                  <li
                    key={s.id}
                    id={`focus-${s.id}`}
                    className={cn("rounded-xl", focusedId === s.id && FOCUS_RING)}
                  >
                    {/* Session banner — left accent bar carries the phase tone. */}
                    <button
                      type="button"
                      onClick={() => onSelect(s.id)}
                      className="group flex w-full items-stretch overflow-hidden rounded-xl border border-ink/10 bg-white text-left shadow-card transition hover:border-primary-300 hover:shadow-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400"
                    >
                      <span
                        aria-hidden
                        className={cn(
                          "w-1.5 shrink-0",
                          live ? "bg-accent-600" : past ? "bg-accent-400" : "bg-primary-500"
                        )}
                      />
                      <span className="flex min-w-0 flex-1 items-center gap-3 p-3.5">
                        <span className="flex w-16 shrink-0 flex-col items-start gap-0.5 border-r border-ink/10 pr-3">
                          <span className="text-[13px] font-bold text-ink">
                            {formatTime(s.scheduled_at)}
                          </span>
                          <span className="text-[11px] font-medium text-ink-faint">
                            {durationLabel(s)}
                          </span>
                        </span>

                        <span
                          aria-hidden
                          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary-600 font-display text-[13px] font-bold text-white"
                        >
                          {alias.trim().charAt(0).toUpperCase() || "S"}
                        </span>

                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5">
                            <span className="truncate text-sm font-bold text-ink group-hover:text-primary-700">
                              {alias}
                            </span>
                            {live && (
                              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-accent-600 px-1.5 py-px text-[10px] font-bold uppercase tracking-wider text-white">
                                <span aria-hidden className="h-1 w-1 animate-pulse rounded-full bg-white" />
                                Live
                              </span>
                            )}
                            {!live && past && (
                              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-accent-100 px-1.5 py-px text-[10px] font-bold uppercase tracking-wider text-accent-700">
                                Needs outcome
                              </span>
                            )}
                          </span>
                          <span className="mt-0.5 flex items-center gap-1 truncate text-[12px] text-ink-muted">
                            {s.mode === "online" ? (
                              <Video className="h-3 w-3 shrink-0" aria-hidden />
                            ) : (
                              <MapPin className="h-3 w-3 shrink-0" aria-hidden />
                            )}
                            {s.mode === "online" ? "Online" : "In person"}
                            {` · ${SESSION_SOURCE_LABEL[sessionSource(s)]}`}
                          </span>
                          {counselor && (
                            <span className="mt-0.5 block truncate text-[11px] font-medium text-ink-faint">
                              {counselor}
                            </span>
                          )}
                        </span>

                        <span
                          className={cn(
                            "shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold",
                            STATUS_PILL[s.status] ?? "bg-ink/10 text-ink-muted"
                          )}
                        >
                          {statusLabel(s.status)}
                        </span>
                        <ChevronRight
                          aria-hidden
                          className="h-4 w-4 shrink-0 text-ink-faint transition-transform group-hover:translate-x-0.5 group-hover:text-primary-600"
                        />
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="flex min-h-[220px] flex-col items-center justify-center rounded-xl border border-ink/10 bg-cream/40 px-6 py-8 text-center">
              <span className="flex h-12 w-12 items-center justify-center rounded-full bg-blue-50 text-primary-600 ring-1 ring-blue-100">
                <CalendarDays className="h-6 w-6" aria-hidden />
              </span>
              <p className="mt-3 text-sm font-bold text-ink">Nothing scheduled</p>
              <p className="mt-1 max-w-[280px] text-[13px] leading-relaxed text-ink-muted">
                There are no confirmed sessions on this day. Use the arrows in the calendar to
                browse another date.
              </p>
            </div>
          )}
        </div>

        <div className="sticky bottom-0 flex items-center gap-2 border-t border-ink/10 bg-cream px-6 py-3 text-[12px] font-medium text-ink-muted">
          <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden />
          {selected
            ? role === "counselor"
              ? "Complete or mark no-show once the session has started."
              : "Review the details — the assigned counselor closes the session."
            : needsOutcome > 0
              ? `${needsOutcome} session${needsOutcome === 1 ? "" : "s"} passed without an outcome — open one to review it.`
              : "Select a session to view its details and available actions."}
        </div>
      </div>
    </div>
  );
}
