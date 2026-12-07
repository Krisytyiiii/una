"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { PSS10_BANDS, PSS10_ITEMS, PSS10_LABELS } from "@dorsu/shared-services";

type AssessmentRow = {
  id: string;
  created_at: string;
  answers: number[] | null;
  total_score: number;
  band: string;
};

const bandLabel = (band: string | null | undefined) =>
  band ? (PSS10_BANDS[band as keyof typeof PSS10_BANDS]?.label ?? band) : "—";

const bandPill = (band: string | null | undefined) => {
  const tone =
    band === "high"
      ? "bg-rose-100 text-rose-700 ring-rose-200"
      : band === "moderate"
        ? "bg-amber-100 text-amber-800 ring-amber-200"
        : band === "low"
          ? "bg-emerald-100 text-emerald-800 ring-emerald-200"
          : "bg-ink/5 text-ink-muted ring-ink/10";
  return `inline-flex items-center rounded-full px-2 py-0.5 text-[10.5px] font-bold ring-1 ring-inset ${tone}`;
};

/**
 * PSS-10 context for one appointment — the single assessment the student
 * answered before booking (linked via `appointments.pss10_id`). Item answers
 * are read here, per appointment, so list queries never carry clinical
 * answers.
 *
 * Self-loading so the appointments drawer and the sessions drawer share the
 * exact same presentation. Renders nothing when the session has no assessment.
 */
export function Pss10ScreeningCard({ appointmentId }: { appointmentId: string }) {
  const [assessment, setAssessment] = useState<AssessmentRow | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    let cancelled = false;
    setAssessment(null);
    setState("loading");
    const db = createClient();
    void (async () => {
      const { data: appt, error: apptError } = await db
        .from("appointments")
        .select("pss10_id")
        .eq("id", appointmentId)
        .maybeSingle();
      if (cancelled) return;
      if (apptError) {
        setState("error");
        return;
      }
      const bookingId = (appt as { pss10_id: string | null } | null)?.pss10_id ?? null;
      if (!bookingId) {
        setAssessment(null);
        setState("ready");
        return;
      }
      const { data, error } = await db
        .from("pss10_assessments")
        .select("id, created_at, answers, total_score, band")
        .eq("id", bookingId)
        .maybeSingle();
      if (cancelled) return;
      if (error) {
        setState("error");
        return;
      }
      setAssessment((data as AssessmentRow | null) ?? null);
      setState("ready");
    })();
    return () => {
      cancelled = true;
    };
  }, [appointmentId]);

  if (state === "loading") {
    return (
      <div className="rounded-lg border border-ink/10 bg-white p-4">
        <p className="text-[11px] font-bold uppercase tracking-wider text-ink-faint">PSS-10 screening</p>
        <p className="mt-2 text-[12px] font-medium text-ink-faint">Loading screening…</p>
      </div>
    );
  }
  if (state === "error" || !assessment) return null;

  const active = assessment;

  return (
    <div className="mt-3 rounded-lg border border-ink/10 bg-white p-4">
      <p className="text-[11px] font-bold uppercase tracking-wider text-ink-faint">PSS-10 screening</p>

      <div className="mt-3 flex items-center justify-between gap-3 rounded-lg bg-cream/60 px-3.5 py-3 ring-1 ring-inset ring-ink/5">
        <div className="min-w-0">
          <p className="text-[13px] font-bold text-ink">At booking</p>
          <p className="mt-0.5 text-[11.5px] font-medium text-ink-muted">
            {new Date(active.created_at).toLocaleString("en-US", {
              month: "short",
              day: "numeric",
              hour: "numeric",
              minute: "2-digit",
            })}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="font-display text-lg font-bold leading-none text-ink">
            {active.total_score}
            <span className="text-[11px] font-bold text-ink-faint">/40</span>
          </span>
          <span className={bandPill(active.band)}>{bandLabel(active.band)}</span>
        </div>
      </div>

      <p className="mt-2 text-[11px] font-medium leading-relaxed text-ink-faint">
        Visible to the assigned counselor and the guidance head. Never included in notifications.
      </p>

      <div className="mt-3 overflow-hidden rounded-lg border border-ink/10">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink/10 bg-cream/50 px-3 py-2">
          <p className="text-[11px] font-bold uppercase tracking-wider text-ink-faint">
            Booking screening answers
          </p>
          <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-ink">
            {active.total_score}/40
            <span className={bandPill(active.band)}>{bandLabel(active.band)}</span>
          </span>
        </div>

        {active.answers && active.answers.length === PSS10_ITEMS.length ? (
          <>
            <ol className="divide-y divide-ink/5">
              {PSS10_ITEMS.map((item, i) => {
                const answer = active.answers?.[i];
                const label = typeof answer === "number" ? (PSS10_LABELS[answer] ?? "—") : "—";
                return (
                  <li key={item} className="flex items-start gap-3 px-3 py-2.5">
                    <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary-50 text-[10px] font-bold text-primary-700">
                      {i + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-[12.5px] leading-snug text-ink-soft">{item}</p>
                      <p className="mt-0.5 text-[11px] font-bold text-primary-700">
                        {typeof answer === "number" ? label : "Not answered"}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ol>
            <p className="border-t border-ink/10 bg-cream/30 px-3 py-2 text-[10.5px] font-medium leading-relaxed text-ink-faint">
              Answers are shown as the student selected them. Q4, Q5, Q7 and Q8 are
              reverse-scored when the total is computed.
            </p>
          </>
        ) : (
          <p className="px-3 py-3 text-[12px] font-medium text-ink-faint">
            Item answers aren&apos;t available for this assessment. The score and band above are current.
          </p>
        )}
      </div>
    </div>
  );
}
