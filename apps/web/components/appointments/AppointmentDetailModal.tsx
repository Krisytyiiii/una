"use client";

import { useEffect, useState } from "react";
import { CalendarDays, FileText, MapPin, Video, X } from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import {
  clearAppointmentMeetingLink,
  getAppointmentIdentity,
  meetingRemoveAllowed,
  SESSION_SOURCE_DESCRIPTION,
  SESSION_SOURCE_LABEL,
  sessionSource,
  type SharedIdentity,
} from "@dorsu/shared-services";
import { Badge, Button } from "@/components/ui/primitives";
import { formatLong, formatScheduleRange, formatWhen, hasSetSchedule, statusBadgeClass, statusLabel } from "./status";
import type { Appt } from "./status";
import { Pss10ScreeningCard } from "./pss10-screening-card";

/**
 * Row detail drawer — any row opens it; interactive cells stop propagation.
 * PSS-10 item answers are fetched here, per appointment, so the board query
 * never carries clinical answers for every visible row.
 */
export function AppointmentDetailModal({
  detail,
  aliases,
  counselorName,
  onClose,
  canSeeNotes,
  onNotes,
  canManageMeet,
  onRemoved,
}: {
  detail: Appt | null;
  aliases: Map<string, string>;
  counselorName: (id: string | null) => string;
  onClose: () => void;
  /** Counselor (own ended sessions) or head (oversight) — shows the notes entry. */
  canSeeNotes?: boolean;
  onNotes?: (appt: Appt) => void;
  /** Staff who may detach a managed or pasted Meet link. */
  canManageMeet?: boolean;
  /** Parent refreshes its board after a link is removed. */
  onRemoved?: () => void;
}) {
  const [removing, setRemoving] = useState(false);
  const [identity, setIdentity] = useState<SharedIdentity | null>(null);
  const detailId = detail?.id ?? null;

  // Identity is only resolvable when the student turned the reveal toggle on
  // for this booking (00096). The RPC re-checks that the caller is this
  // session's counselor or the head, so the flag alone never leaks anything.
  useEffect(() => {
    setIdentity(null);
    if (!detailId || !detail?.share_identity) return;
    let alive = true;
    void getAppointmentIdentity(createClient(), detailId)
      .then((row) => {
        if (alive) setIdentity(row);
      })
      .catch(() => {
        if (alive) setIdentity(null);
      });
    return () => {
      alive = false;
    };
  }, [detailId, detail?.share_identity]);

  // Escape closes the drawer — same affordance as the backdrop click.
  useEffect(() => {
    if (!detailId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [detailId, onClose]);

  if (!detail) return null;
  const source = sessionSource(detail);

  const handleRemoveLink = async () => {
    if (!canManageMeet || removing || !detail.meeting_url) return;
    setRemoving(true);
    try {
      await clearAppointmentMeetingLink(createClient(), detail.id);
      toast.success("Meet link removed", { position: "top-right" });
      onRemoved?.();
      onClose();
    } catch (e) {
      toast.error((e as Error)?.message ?? "Couldn't remove the Meet link — please try again.", {
        position: "top-right",
      });
    } finally {
      setRemoving(false);
    }
  };

  // Inset only from sm up: on phones the sheet stays edge-to-edge. The
  // padding keeps the panel from touching the viewport top, so the header
  // never reads as clipped by the overlay.
  return (
    <div
      className="fixed inset-0 z-50 flex justify-end p-0 sm:p-3"
      role="dialog"
      aria-modal="true"
      aria-labelledby="appt-detail-title"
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
          <div className="min-w-0">
            <p className="text-[11px] font-bold uppercase tracking-wider text-ink-faint">Appointment</p>
            <h2 id="appt-detail-title" className="mt-0.5 font-display text-lg font-bold text-ink">
              Session details
            </h2>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span className={statusBadgeClass(detail.status)}>{statusLabel(detail.status)}</span>
            <button
              type="button"
              aria-label="Close details"
              onClick={onClose}
              className="inline-flex h-6 w-6 items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-cream hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400"
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          </div>
        </div>

        <div className="px-6 py-5">
          {/* Schedule hero */}
          <div className="flex items-start gap-3 rounded-lg border border-primary-200 bg-primary-50 p-4">
            <span
              aria-hidden
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary-600 text-white shadow-soft"
            >
              <CalendarDays className="h-5 w-5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-bold uppercase tracking-wider text-ink-muted">
                {hasSetSchedule(detail.status) ? "Session schedule" : "Requested schedule"}
              </p>
              <p className="mt-0.5 font-display text-[15px] font-bold leading-snug text-ink">
                {formatScheduleRange(detail.scheduled_at, detail.ends_at ?? null)}
              </p>
              <p className="mt-0.5 text-xs font-medium leading-relaxed text-ink-muted">
                {hasSetSchedule(detail.status)
                  ? "Final time set by the counselor — the student was notified."
                  : "Student's requested slot — the final time appears here after the counselor confirms."}
              </p>
            </div>
          </div>

          {/* People */}
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <div className="flex min-w-0 items-center gap-2.5 rounded-lg border border-ink/10 bg-white p-3">
              <span
                aria-hidden
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary-600 font-display text-sm font-bold text-white"
              >
                {(identity?.full_name ?? (detail.student_id ? (aliases.get(detail.student_id) ?? "S") : "W")).trim().charAt(0).toUpperCase() || "S"}
              </span>
              <span className="min-w-0">
                <span className="block text-[11px] font-bold uppercase tracking-wider text-ink-faint">Student</span>
                <span className="block truncate text-sm font-bold text-ink">
                  {identity?.full_name ??
                    (detail.student_id ? (aliases.get(detail.student_id) ?? "Student") : "Walk-in")}
                </span>
              </span>
            </div>
            <div className="flex min-w-0 items-center gap-2.5 rounded-lg border border-ink/10 bg-white p-3">
              <span
                aria-hidden
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent-400 font-display text-sm font-bold text-ink"
              >
                {counselorName(detail.counselor_id).trim().charAt(0).toUpperCase() || "C"}
              </span>
              <span className="min-w-0">
                <span className="block text-[11px] font-bold uppercase tracking-wider text-ink-faint">Counselor</span>
                <span className="block truncate text-sm font-bold text-ink">
                  {counselorName(detail.counselor_id)}
                </span>
              </span>
            </div>
          </div>

          {/* Identity the student chose to share (00096) */}
          {identity ? (
            <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3.5">
              <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-800">
                Identity shared by the student
              </p>
              <p className="mt-1 text-sm font-bold text-emerald-950">
                {identity.full_name ?? "Name not on file"}
              </p>
              <dl className="mt-2 grid gap-x-4 gap-y-1 text-[12px] sm:grid-cols-2">
                {[
                  ["Student no.", identity.student_no],
                  ["Email", identity.email],
                  ["Program", identity.program],
                  ["Year level", identity.year_level],
                  ["College", identity.college],
                  ["Contact no.", identity.contact_no],
                ].map(([label, value]) => (
                  <div key={label} className="flex min-w-0 gap-1.5">
                    <dt className="shrink-0 font-semibold text-emerald-700">{label}</dt>
                    <dd className="truncate font-bold text-emerald-950">{value ?? "—"}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ) : null}

          {/* Mode */}
          <div className="mt-3 flex items-center gap-2 rounded-lg border border-ink/10 bg-cream px-4 py-3 text-sm">
            {detail.mode === "online" ? (
              <Video className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden />
            ) : (
              <MapPin className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden />
            )}
            <span className="font-bold text-ink">{detail.mode === "online" ? "Online" : "In person"}</span>
            {detail.mode === "online" && detail.meeting_url && (
              <span className="ml-2 whitespace-nowrap">
                <Badge tone="info">Meet link</Badge>
              </span>
            )}
            {detail.mode === "online" && detail.meeting_url && (
              <a
                href={detail.meeting_url}
                target="_blank"
                rel="noopener noreferrer"
                className="ml-auto inline-flex h-8 shrink-0 items-center rounded bg-blue-100 px-3 text-[11px] font-bold text-blue-800 transition-colors hover:bg-blue-200"
                aria-label={`Join the Google Meet scheduled for ${formatWhen(detail.scheduled_at)}`}
              >
                Join Meet
              </a>
            )}
          </div>

          {/* PSS-10 context — the single assessment taken at booking.
              Shared with the sessions drawer. */}
          <Pss10ScreeningCard appointmentId={detail.id} />

          {/* Concern */}
          <div className="mt-3 rounded-lg border border-ink/10 p-4">
            <p className="text-[11px] font-bold uppercase tracking-wider text-ink-faint">Concern</p>
            <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed text-ink-soft">{detail.concern}</p>
          </div>

          {source !== "booking" && (
            <p className="mt-3 flex items-start gap-2 rounded-lg bg-accent-50 px-4 py-3 text-[13px] leading-relaxed text-accent-700 ring-1 ring-accent-100">
              <FileText className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              <span>
                <span className="font-bold">{SESSION_SOURCE_LABEL[source]}</span> —{" "}
                {SESSION_SOURCE_DESCRIPTION[source]} It runs the normal confirm → complete
                lifecycle like any other session.
              </span>
            </p>
          )}

          {detail.status === "completed" && canSeeNotes && onNotes && (
            <button
              type="button"
              onClick={() => onNotes(detail)}
              className="mt-3 inline-flex h-8 w-full items-center justify-center gap-1.5 rounded border-2 border-ink/15 bg-white px-4 text-sm font-bold text-ink transition-colors hover:border-primary-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400"
            >
              Session notes (private)
            </button>
          )}

          {detail.mode === "online" && detail.meeting_url && (
            <a
              href={detail.meeting_url}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-3 inline-flex h-8 w-full items-center justify-center gap-1.5 rounded bg-primary-600 px-4 text-sm font-bold text-white shadow-soft transition-colors hover:bg-primary-700"
              aria-label={`Join the Google Meet scheduled for ${formatLong(detail.scheduled_at)}`}
            >
              Join Google Meet
            </a>
          )}

          {canManageMeet && detail.meeting_url && meetingRemoveAllowed(detail.status) && (
            <button
              type="button"
              onClick={handleRemoveLink}
              disabled={removing}
              className="mt-3 inline-flex h-8 w-full items-center justify-center gap-1.5 rounded border-2 border-ink/15 bg-white px-4 text-sm font-bold text-ink transition-colors hover:border-red-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
            >
              {removing ? "Removing…" : "Remove link"}
            </button>
          )}

          <div className="mt-4 flex justify-end">
            <Button size="sm" variant="outline" onClick={onClose} autoFocus>
              Close
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
