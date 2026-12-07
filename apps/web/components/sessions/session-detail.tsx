"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Clock, MapPin, Video } from "lucide-react";
import { getAppointmentIdentity, SESSION_SOURCE_LABEL, sessionSource, type SharedIdentity } from "@dorsu/shared-services";
import { createClient } from "@/lib/supabase/client";
import type { CalendarSession } from "@/lib/hooks/use-sessions-calendar";
import { formatLong, sessionPhase, statusLabel } from "@/lib/calendar";
import { Badge, Button } from "@/components/ui/primitives";
import { Pss10ScreeningCard } from "@/components/appointments/pss10-screening-card";

/** Selected-session detail banner — time, mode, status, Meet link, concern. */
export function SessionDetail({
  session,
  alias,
  counselorName,
  showCounselor,
  onClear,
  now,
  canManage,
  busy,
  onComplete,
  onNoShow,
}: {
  session: CalendarSession;
  alias: string;
  counselorName: string | null;
  showCounselor: boolean;
  onClear: () => void;
  /** Current epoch ms (page ticks) — drives live state + action unlock. */
  now: number;
  /** Counselor acting on their own session — heads stay read-only. */
  canManage: boolean;
  /** A mutation is in flight — buttons disable. */
  busy: boolean;
  onComplete: () => void;
  onNoShow: () => void;
}) {
  const phase = sessionPhase(session.scheduled_at, session.ends_at, now);
  const source = sessionSource(session);
  const [identity, setIdentity] = useState<SharedIdentity | null>(null);

  // Resolve real identity only when the student shared it for this booking
  // (00096); the RPC also checks the caller is this session's counselor/head.
  useEffect(() => {
    setIdentity(null);
    if (!session.share_identity) return;
    let alive = true;
    void getAppointmentIdentity(createClient(), session.id)
      .then((row) => {
        if (alive) setIdentity(row);
      })
      .catch(() => {
        if (alive) setIdentity(null);
      });
    return () => {
      alive = false;
    };
  }, [session.id, session.share_identity]);

  const displayName = identity?.full_name ?? alias;
  return (
    <div className="overflow-hidden rounded-xl border border-primary-200 bg-primary-50 shadow-card">
      {/* Banner header — the student/alias is the headline. */}
      <div className="flex items-start justify-between gap-3 border-b border-primary-200/70 bg-primary-100/60 px-4 py-3.5">
        <div className="flex min-w-0 items-center gap-3">
          <span
            aria-hidden
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary-600 font-display text-sm font-bold text-white shadow-soft"
          >
            {displayName.trim().charAt(0).toUpperCase() || "S"}
          </span>
          <div className="min-w-0">
            <p className="text-[11px] font-bold uppercase tracking-wider text-primary-700/80">
              Session
            </p>
            <p className="flex min-w-0 flex-wrap items-center gap-2 font-display text-[15px] font-bold text-ink">
              <span className="truncate">
                {session.student_id ? (
                  <Link
                    href={`/students/${session.student_id}`}
                    className="underline-offset-2 transition hover:text-primary-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400"
                  >
                    {displayName}
                  </Link>
                ) : (
                  displayName
                )}
              </span>
              {identity ? (
                <span className="inline-flex shrink-0 items-center rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-emerald-800">
                  Identity shared
                </span>
              ) : null}
              {phase === "live" && (
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-accent-600 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white">
                  <span aria-hidden className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" />
                  Live now
                </span>
              )}
            </p>
          </div>
        </div>
        <button
          type="button"
          aria-label="Clear selection"
          onClick={onClear}
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-white/70 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400"
        >
          ✕
        </button>
      </div>

      <div className="px-4 py-3.5">
        <p className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
          <Clock className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden />
          {formatLong(session.scheduled_at)}
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[13px] text-ink-muted">
          <span className="inline-flex items-center gap-1.5">
            {session.mode === "online" ? (
              <Video className="h-3.5 w-3.5" aria-hidden />
            ) : (
              <MapPin className="h-3.5 w-3.5" aria-hidden />
            )}
            {session.mode === "online" ? "Online" : "In person"}
          </span>
          <Badge
            tone={
              session.status === "completed"
                ? "success"
                : session.status === "rejected" ||
                    session.status === "no_show" ||
                    session.status === "cancelled"
                  ? "danger"
                  : session.status === "assigned" || session.status === "confirmed"
                    ? "info"
                    : "warning"
            }
          >
            {statusLabel(session.status)}
          </Badge>
          <Badge tone={source === "referral" ? "warning" : source === "follow_up" ? "info" : "muted"}>
            {SESSION_SOURCE_LABEL[source]}
          </Badge>
        </div>

        {identity ? (
          <p className="mt-2 text-[12px] leading-relaxed text-emerald-800">
            {[identity.student_no, identity.program, identity.year_level, identity.college]
              .filter(Boolean)
              .join(" · ") || "No student details on file"}
            {identity.email || identity.contact_no ? (
              <>
                {" "}
                ·{" "}
                {[identity.email, identity.contact_no].filter(Boolean).join(" · ")}
              </>
            ) : null}
          </p>
        ) : null}

        {session.mode === "online" && session.meeting_url && (
          <a
            href={session.meeting_url}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-3 inline-flex h-8 items-center gap-1.5 rounded bg-primary-600 px-4 text-[13px] font-bold text-white shadow-soft transition-colors hover:bg-primary-700"
            aria-label={`Join the Google Meet scheduled for ${formatLong(session.scheduled_at)}`}
          >
            Join Google Meet
          </a>
        )}

        {showCounselor && (
          <p className="mt-2 text-[13px] text-ink-muted">
            Counselor{" "}
            <span className="font-semibold text-ink">{counselorName ?? "Unassigned"}</span>
          </p>
        )}

        {canManage && session.status === "confirmed" && (
          <div className="mt-3 border-t border-primary-200/70 pt-3">
            {phase === "upcoming" ? (
              <p className="text-xs font-semibold text-ink-faint">
                Complete / no-show unlock when the session starts.
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="accent" loading={busy} disabled={busy} onClick={onComplete}>
                  {busy ? "Saving…" : "Complete"}
                </Button>
                <Button size="sm" variant="outline" loading={busy} disabled={busy} onClick={onNoShow}>
                  {busy ? "Saving…" : "No-show"}
                </Button>
              </div>
            )}
          </div>
        )}

        {/* Same PSS-10 context as the appointments drawer. */}
        <Pss10ScreeningCard appointmentId={session.id} />
      </div>

      <p className="whitespace-pre-wrap border-t border-primary-200/70 bg-white/60 px-4 py-3 text-[13px] leading-relaxed text-ink-soft">
        {session.concern}
      </p>
    </div>
  );
}
