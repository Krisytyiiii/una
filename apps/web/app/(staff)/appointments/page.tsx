"use client";

import { useCallback, useEffect, useMemo, useRef, useState, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { createClient } from "@/lib/supabase/client";
import { assignAppointment, completeAppointment, isMeetUrl, PSS10_REQUIRED_CODE } from "@dorsu/shared-services";
import {
  fetchAppointmentCard,
  patchAppointmentRow,
  useAppointmentsBoard,
  type BoardSlot,
} from "@/lib/hooks/use-appointments-board";
import { clampPage, clampPageSize } from "@/lib/pagination";
import { useMutationAction } from "@/lib/hooks/use-mutation-action";
import { Card } from "@/components/ui/primitives";
import { notifyStaff } from "@/lib/notify";
import { ACTION_DEFS, formatScheduleRange, formatWhen } from "@/components/appointments/status";
import { AppointmentPss10WaiverDialog } from "@/components/appointments/AppointmentPss10WaiverDialog";
import type { ActionKind, Appt, CounselorOpt } from "@/components/appointments/status";
import {
  composeLocal,
  defaultSchedule,
  selectionFitsScope,
  type ScheduleSelection,
} from "@/components/appointments/SlotSchedulePicker";
import { AppointmentsBoard } from "@/components/appointments/AppointmentsBoard";
import { AppointmentConfirmDialogs } from "@/components/appointments/AppointmentConfirmDialogs";
import { AppointmentDetailModal } from "@/components/appointments/AppointmentDetailModal";
import { SessionNotesModal } from "@/components/appointments/SessionNotesModal";
import { AppointmentsHeader } from "@/components/appointments/AppointmentsHeader";

const EMPTY_APPTS: Appt[] = [];
const EMPTY_MAP = new Map<string, string>();
const EMPTY_IDS: string[] = [];
const EMPTY_COUNSELORS: CounselorOpt[] = [];
const EMPTY_SLOTS_BY_COUNSELOR = new Map<string, BoardSlot[]>();
const EMPTY_STATS = {
  total: 0,
  pending: 0,
  assigned: 0,
  confirmed: 0,
  completed: 0,
  cancelled: 0,
  rejected: 0,
  no_show: 0,
  unassigned: 0,
};

/**
 * Shared /appointments — one URL, strict role-aware UI.
 * Admin (guidance_head): assign counselor (pending → assigned) + reject
 *   pending requests only (assigned rows must be unassigned first).
 * Counselor: confirm assigned → confirmed (sets final session time/date
 *   inside own availability slots, student notified), reschedule
 *   assigned/confirmed sessions inside own slots, then complete / no-show.
 * Student: cancel + reschedule from the mobile app (never complete).
 */
export default function AppointmentsPage() {
  return (
    <Suspense
      fallback={
        <div className="animate-pulse space-y-4" aria-hidden>
          <div className="h-8 w-48 rounded-lg bg-ink/10" />
          <div className="h-12 rounded-lg bg-ink/10" />
          <div className="h-12 rounded-lg bg-ink/10" />
        </div>
      }
    >
      <AppointmentsPageInner />
    </Suspense>
  );
}

function AppointmentsPageInner() {
  const qc = useQueryClient();
  const searchParams = useSearchParams();
  // Numbered pager state lives in the URL (?page=&size=) so filtered views
  // stay bookmarkable, but the UI keeps its own copy so a click takes effect
  // on the very next render. history.replaceState updates the address bar
  // without a soft navigation — router.replace() queued renders and made
  // rapid paging feel stuck.
  const urlPage = clampPage(searchParams.get("page"));
  // Appointments default to 10 rows per page (the URL still overrides it).
  const urlSize = clampPageSize(searchParams.get("size") ?? 10);
  const [page, setPage] = useState(urlPage);
  const [size, setSize] = useState(urlSize);
  // Back/forward and deep links still drive the board.
  useEffect(() => {
    setPage(urlPage);
    setSize(urlSize);
  }, [urlPage, urlSize]);
  const gotoPage = useCallback(
    (p: number, s: number = size) => {
      setPage(p);
      setSize(s);
      window.history.replaceState(null, "", `/appointments?page=${p}&size=${s}`);
    },
    [size]
  );
  const [query, setQuery] = useState("");
  // The board opens on every status (paginated 10 per page). "Active" is one
  // dropdown pick away for triage-only work.
  const [statusFilter, setStatusFilterState] = useState("all");
  const [modeFilter, setModeFilterState] = useState("all");
  const [counselorFilter, setCounselorFilterState] = useState("all");
  const [kindFilter, setKindFilterState] = useState<"appointments" | "followups">("appointments");
  const pickStatus = useCallback((s: string) => { setStatusFilterState(s); gotoPage(1); }, [gotoPage]);
  const pickMode = useCallback((m: string) => { setModeFilterState(m); gotoPage(1); }, [gotoPage]);
  const pickCounselor = useCallback((c: string) => { setCounselorFilterState(c); gotoPage(1); }, [gotoPage]);
  const pickKind = useCallback((k: "appointments" | "followups") => { setKindFilterState(k); gotoPage(1); }, [gotoPage]);
  const clearFilters = useCallback(() => {
    setQuery("");
    setStatusFilterState("all");
    setModeFilterState("all");
    setCounselorFilterState("all");
    gotoPage(1);
  }, [gotoPage]);
  const { data: board, isLoading, isPlaceholderData, isError, refetch } = useAppointmentsBoard({
    page,
    size,
    status: statusFilter,
    mode: modeFilter,
    counselor: counselorFilter,
    kind: kindFilter,
  });
  const { busyId, run: runMutation } = useMutationAction();
  const role = board?.role ?? null;
  const counselorId = board?.counselorId ?? null;
  const rows = board?.appointments ?? EMPTY_APPTS;
  const boardAliases = board?.aliases ?? EMPTY_MAP;
  const studentProfiles = board?.studentProfiles ?? EMPTY_MAP;
  const headIds = board?.headIds ?? EMPTY_IDS;
  const counselors = board?.counselors ?? EMPTY_COUNSELORS;
  const slots = board?.slots ?? [];
  const slotsByCounselor = board?.slotsByCounselor ?? EMPTY_SLOTS_BY_COUNSELOR;
  const busyWindows = board?.busyWindows ?? [];
  const loading = isLoading && !board;
  // Page/filter/size changes keep the previous page in cache (keepPreviousData),
  // so `isLoading` stays false. Treat those as loading too, otherwise the table
  // silently shows stale rows with no feedback.
  const tableLoading = loading || isPlaceholderData;
  // Visiting the section clears its sidebar badge (badges count unread
  // notification rows, not page views).
  // Action-required counts come from sidebar_counts() (00063). Visiting the
  // page must never clear a pending request — only acting on it does.
  const [confirming, setConfirming] = useState<{ appt: Appt; kind: ActionKind } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const confirmBusyRef = useRef(false);
  const [waiverFor, setWaiverFor] = useState<Appt | null>(null);
  const [waiverReason, setWaiverReason] = useState("");
  const [waiverError, setWaiverError] = useState<string | null>(null);
  const [waiverBusy, setWaiverBusy] = useState(false);
  const [detail, setDetail] = useState<Appt | null>(null);
  const [notesAppt, setNotesAppt] = useState<Appt | null>(null);
  const [sched, setSched] = useState<ScheduleSelection | null>(null);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [meetingInput, setMeetingInput] = useState("");
  const [meetingError, setMeetingError] = useState<string | null>(null);
  const [openMenuKey, setOpenMenuKey] = useState<string | null>(null);
  // Deep-link fallback rows (fetched by id when the link target is not on
  // the loaded page). Kept outside the query cache so paging stays exact.
  const [extraRows, setExtraRows] = useState<Appt[]>([]);
  const [extraAliases, setExtraAliases] = useState<Map<string, string>>(new Map());
  const aliases = useMemo(() => {
    if (!extraAliases.size) return boardAliases;
    const m = new Map(boardAliases);
    for (const [k, v] of extraAliases) m.set(k, v);
    return m;
  }, [boardAliases, extraAliases]);

  // Rows are already role- and filter-scoped server-side (RLS + keyset
  // query); only free-text search stays client-side over the loaded page.
  const visible = useMemo(() => {
    const base = extraRows.length
      ? [...extraRows.filter((r) => !rows.some((x) => x.id === r.id)), ...rows]
      : rows;
    const q = query.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      (a) =>
        a.concern.toLowerCase().includes(q) ||
        (a.student_id ? (aliases.get(a.student_id) ?? "") : "walk-in").toLowerCase().includes(q)
    );
  }, [rows, extraRows, query, aliases]);
  const stats = board?.stats ?? EMPTY_STATS;

  // A filter change or a row leaving the queue can leave ?page=2 pointing past
  // the end (e.g. 5 rows with a size of 10). Snap back to the last real page
  // so the tab count and the rows on screen always agree.
  useEffect(() => {
    if (!board || isPlaceholderData) return;
    const lastPage = Math.max(1, Math.ceil(board.totalApprox / size));
    if (page > lastPage) gotoPage(lastPage);
  }, [board, isPlaceholderData, page, size, gotoPage]);

  useEffect(() => { if (isError) toast.error("Couldn't load appointments right now."); }, [isError]);

  const canAssign = role === "guidance_head";
  const canReject = role === "guidance_head";
  const isCounselor = role === "counselor";
  const canSeeActions = canAssign || canReject || isCounselor;
  const counselorName = (id: string | null) =>
    !id ? "Unassigned" : (counselors.find((c) => c.id === id)?.name ?? "Counselor");

  // Shared mutation runner: busy state resolves the moment the DB write
  // settles (inside the hook's finally) — the row is patched locally across
  // cached pages and the debounced refetch reconciles in the background, so
  // the spinner never waits on refetches or notification delivery.
  const patchRow = (id: string, patch: Partial<Appt>) => patchAppointmentRow(qc, id, patch);

  // P15: trailing-edge background reconcile — coalesces rapid successive
  // actions (assign bursts, confirm chains) into one refetch instead of one
  // full-board reload per click. The optimistic patchRow above already
  // renders the change; this only reconciles aliases/trails/stats.
  const reconcileTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (reconcileTimer.current) clearTimeout(reconcileTimer.current);
    },
    []
  );
  const scheduleReconcile = () => {
    if (reconcileTimer.current) clearTimeout(reconcileTimer.current);
    reconcileTimer.current = setTimeout(() => {
      void refetch().catch(() => {});
    }, 1500);
  };

  const act = async (
    id: string,
    fn: (db: ReturnType<typeof createClient>, apptId: string, scheduledAt?: Date, meetingUrl?: string | null, endsAt?: Date | null) => Promise<unknown>,
    label: string,
    scheduledAt?: Date,
    meetingUrl?: string | null,
    endsAt?: Date | null,
  ): Promise<{ ok: boolean; error?: unknown }> => {
    const result = await runMutation(
      id,
      () => fn(createClient(), id, scheduledAt, meetingUrl, endsAt),
      {
        label,
        friendly:
          /future|valid session|valid date|valid end|after the start|meet link|database update|migration|meeting_url|only assigned|assigned or confirmed|only pending|unassign|not found|availability|slot|overlap|free window|just taken|already taken|already has a session|no longer open for assignment|taken|check-in|waiver|paused|switch bookings/i,
      }
    );
    if (!result.ok) return { ok: false, error: result.error };
    const updated = result.data as Partial<Appt> | null;
    if (updated && typeof updated === "object" && (updated as { id?: unknown }).id === id) {
      const { id: _drop, ...fields } = updated as Partial<Appt> & { id?: string };
      patchRow(id, fields);
    }
    // Background reconcile (debounced, never blocks the toast).
    scheduleReconcile();
    return { ok: true };
  };

  const notifyStudent = (appt: Appt, title: string, body: string, dedupeKey: string, tone?: "success" | "info" | "error") =>
    notifyStaff([appt.student_id ? studentProfiles.get(appt.student_id) : undefined], { type: "appointment", title, body, link: "/appointments", dedupeKey, ...(tone ? { tone } : {}) });

  const KIND_PAST: Record<ActionKind, string> = { confirm: "confirmed", complete: "completed", reject: "rejected", "no-show": "no-show", reschedule: "rescheduled" };
  const KIND_TONE: Record<ActionKind, "success" | "error"> = { confirm: "success", complete: "success", reject: "error", "no-show": "error", reschedule: "success" };
  const notifyHeadsAppt = (appt: Appt, kind: ActionKind, extra?: string, from?: string) => {
    const alias = appt.student_id ? (aliases.get(appt.student_id) ?? "Student") : "Walk-in";
    // Structured detail (00082): alias + times, never the student's concern.
    const payload = {
      alias,
      when: appt.scheduled_at,
      urgent: false,
      ...(from ? { from, to: appt.scheduled_at } : {}),
    };
    return notifyStaff(headIds, {
      type: "appointment",
      title: `Session ${KIND_PAST[kind]}${extra ? ` — ${extra}` : ""}`,
      body: `${alias} · ${formatWhen(appt.scheduled_at)}`,
      link: `/appointments#focus-${appt.id}`,
      dedupeKey: `appt:${appt.id}:${KIND_PAST[kind]}`,
      tone: KIND_TONE[kind],
      payload,
    });
  };

  // Seed-once key so a late-arriving slots refetch fills the picker without
  // wiping a selection the counselor already made.
  const schedSeedRef = useRef<string | null>(null);
  useEffect(() => {
    if (confirming?.kind === "confirm" || confirming?.kind === "reschedule") {
      const key = `${confirming.kind}:${confirming.appt.id}`;
      if (schedSeedRef.current !== key) {
        schedSeedRef.current = key;
        // Prefill from the row's own time. For a pending request that is the
        // time the student booked (the dialog header shows it as "requested"),
        // so the counselor starts on the requested slot instead of the first
        // open window. defaultSchedule still falls back to the first valid
        // window when that time is outside the slots or already taken.
        const seed = new Date(confirming.appt.scheduled_at);
        // The row being edited is active, so drop it from the busy list —
        // otherwise reopening a reschedule would hide its own current time.
        const otherBusy = busyWindows.filter((b) => b.id !== confirming.appt.id);
        setSched(defaultSchedule(slots, seed && !Number.isNaN(seed.getTime()) ? seed : null, otherBusy));
        setScheduleError(null);
        setMeetingInput(confirming.appt.meeting_url ?? "");
        setMeetingError(null);
      }
    } else {
      schedSeedRef.current = null;
    }
    if (!confirming) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !confirmBusyRef.current) { setConfirming(null); setMeetingInput(""); setMeetingError(null); }
    };
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", onKey); document.body.style.overflow = prev; };
  }, [confirming, slots, busyWindows]);

  const closeConfirming = () => {
    if (confirmBusyRef.current) return;
    setConfirming(null);
    setMeetingInput("");
    setMeetingError(null);
  };

  useEffect(() => {
    if (!detail) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setDetail(null); };
    document.addEventListener("keydown", onKey);
    if (confirming) return () => document.removeEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", onKey); document.body.style.overflow = prev; };
  }, [detail, confirming]);

  // Deep-link row resolver — loaded page first, single-row fetch fallback.
  const ensureAppt = useCallback(
    async (id: string): Promise<Appt | null> => {
      const found = rows.find((a) => a.id === id) ?? extraRows.find((a) => a.id === id) ?? null;
      if (found) return found;
      try {
        const card = await fetchAppointmentCard(id);
        setExtraRows((prev) => (prev.some((r) => r.id === card.row.id) ? prev : [...prev, card.row as Appt]));
        if (card.alias && card.row.student_id) {
          const sid = card.row.student_id;
          const alias = card.alias;
          setExtraAliases((prev) => (prev.get(sid) === alias ? prev : new Map(prev).set(sid, alias)));
        }
        return card.row as Appt;
      } catch {
        return null;
      }
    },
    [rows, extraRows]
  );

  // Deep-link from the dashboard: /appointments#confirm-<id> opens the
  // confirm dialog straight on the record so counselors never hunt for the
  // row. Consumed once — the hash is handed to the row highlighter (#focus-)
  // so the record stays visible behind/after the dialog.
  const confirmLinkRef = useRef(false);
  useEffect(() => {
    if (confirmLinkRef.current || loading || !board) return;
    const m = window.location.hash.match(/^#confirm-(.+)$/);
    if (!m) return;
    confirmLinkRef.current = true;
    let id: string | null = null;
    try { id = decodeURIComponent(m[1]); } catch { id = null; }
    if (!id) return;
    void (async () => {
      const appt = await ensureAppt(id as string);
      if (appt && appt.status === "assigned" && isCounselor) {
        setConfirming({ appt, kind: "confirm" });
      }
    })();
    window.history.replaceState(null, "", `#focus-${id}`);
    window.dispatchEvent(new Event("hashchange"));
  }, [loading, board, rows, isCounselor, ensureAppt]);

  // QA 1.9: /appointments#focus-<id> can point at a row the default "active"
  // filter hides (rejected, cancelled, completed) or an older page, so the
  // board never renders it and there is nothing to highlight. Resolve the id
  // and prepend the row before the shared highlighter runs.
  const focusLinkRef = useRef<string | null>(null);
  useEffect(() => {
    if (loading || !board) return;
    const m = window.location.hash.match(/^#focus-(.+)$/);
    if (!m) return;
    let id: string | null = null;
    try { id = decodeURIComponent(m[1]); } catch { id = null; }
    if (!id || focusLinkRef.current === id) return;
    focusLinkRef.current = id;
    void ensureAppt(id).then((appt) => {
      if (!appt) toast.info("This item is no longer available.");
    });
  }, [loading, board, ensureAppt]);

  const runConfirming = async () => {
    if (!confirming || confirmBusyRef.current) return;
    const { appt, kind } = confirming;
    const def = ACTION_DEFS[kind];
    let scheduledAt: Date | undefined;
    let endsAt: Date | null = null;
    let when = formatWhen(appt.scheduled_at);
    let meetingUrl: string | null = null;
    if (kind === "confirm" || kind === "reschedule") {
      if (!sched) { setScheduleError("Pick a date and time inside your availability slots."); return; }
      if (!selectionFitsScope(slots, sched)) { setScheduleError("That window is outside your availability slots — pick one inside."); return; }
      scheduledAt = composeLocal(sched.date, sched.start);
      endsAt = composeLocal(sched.date, sched.end);
      if (Number.isNaN(scheduledAt.getTime()) || scheduledAt.getTime() <= Date.now()) { setScheduleError("Sessions must be scheduled in the future."); return; }
      if (Number.isNaN(endsAt.getTime()) || endsAt.getTime() <= scheduledAt.getTime()) { setScheduleError("The end time must be after the start time."); return; }
      when = formatScheduleRange(scheduledAt.toISOString(), endsAt.toISOString());
      if (appt.mode === "online") {
        const link = meetingInput.trim();
        if (!link) { setMeetingError("Paste the Google Meet link for this online session."); return; }
        if (!isMeetUrl(link)) { setMeetingError("That doesn't look like a Google Meet link — paste a meet.google.com link."); return; }
        meetingUrl = link;
      }
    }
    confirmBusyRef.current = true;
    setConfirmBusy(true);
    try {
      const result = await act(appt.id, def.fn, def.fail, scheduledAt, meetingUrl, endsAt);
      if (!result.ok) {
        const code = (result.error as { code?: unknown } | undefined)?.code;
        if (kind === "complete" && code === PSS10_REQUIRED_CODE) {
          // Hand the counselor an explicit waiver path instead of a dead end.
          setWaiverFor(appt);
          setWaiverReason("");
          setWaiverError(null);
        }
        return;
      }
      {
        const studentBody = (kind === "confirm" || kind === "reschedule") && meetingUrl ? `${def.doneBody(when)} Join here: ${meetingUrl}` : def.doneBody(when);
        void notifyStudent(appt, def.doneTitle, studentBody, `appt:${appt.id}:${KIND_PAST[kind]}`, KIND_TONE[kind]);
        // QA 2.1: a confirmed schedule (new confirm, or moving a confirmed
        // session) is announced by the 00088 trigger with a /sessions link.
        // Only queue-only events still fan out from here, so heads never get
        // two rows for one calendar change.
        const calendarHandled =
          kind === "confirm" || (kind === "reschedule" && appt.status === "confirmed");
        if (!calendarHandled) {
          void notifyHeadsAppt(
            { ...appt, scheduled_at: scheduledAt?.toISOString() ?? appt.scheduled_at },
            kind,
            undefined,
            kind === "reschedule" ? appt.scheduled_at : undefined
          );
        }
        toast.success(def.doneTitle, { description: def.okBody(when), position: "top-right" });
        // The session just ended — hand the counselor straight to the private
         // record so the note is documented while it's fresh.
        if (kind === "complete") setNotesAppt({ ...appt, status: "completed" });
       }
    } finally {
      confirmBusyRef.current = false;
      setConfirmBusy(false);
      setConfirming(null);
      setMeetingInput("");
      setMeetingError(null);
    }
  };

  const closeWaiver = () => {
    if (waiverBusy) return;
    setWaiverFor(null);
    setWaiverReason("");
    setWaiverError(null);
  };

  const runWaiver = async () => {
    if (!waiverFor || waiverBusy) return;
    const reason = waiverReason.trim();
    if (reason.length < 10) {
      setWaiverError("Enter at least 10 characters describing the exception.");
      return;
    }
    setWaiverError(null);
    setWaiverBusy(true);
    try {
      const result = await runMutation(
        waiverFor.id,
        () => completeAppointment(createClient(), waiverFor.id, { waiverReason: reason }),
        { label: "record the check-in waiver", friendly: /waiver|check-in|confirmed|not found/i }
      );
      if (!result.ok) {
        setWaiverError(
          result.error instanceof Error
            ? result.error.message
            : "Couldn't complete the session — please reload and try again."
        );
        return;
      }
      const def = ACTION_DEFS.complete;
      const when = formatWhen(waiverFor.scheduled_at);
      const updated = result.data as Partial<Appt> | null;
      if (updated && typeof updated === "object" && (updated as { id?: unknown }).id === waiverFor.id) {
        const { id: _drop, ...fields } = updated as Partial<Appt> & { id?: string };
        patchRow(waiverFor.id, fields);
      }
      void notifyStudent(waiverFor, def.doneTitle, def.doneBody(when), `appt:${waiverFor.id}:${KIND_PAST.complete}`, KIND_TONE.complete);
      void notifyHeadsAppt(waiverFor, "complete", "check-in waived");
      toast.success("Session completed with a check-in waiver", {
        description: "The reason is stored on the session and in the audit trail.",
        position: "top-right",
      });
      setNotesAppt({ ...waiverFor, status: "completed" });
      setWaiverFor(null);
      setWaiverReason("");
      scheduleReconcile();
    } finally {
      setWaiverBusy(false);
    }
  };

  const handleAssign = (appt: Appt, v: string | null) => {
    if (!v && !appt.counselor_id) return;
    const name = v ? (counselors.find((c) => c.id === v)?.name ?? "Your counselor") : null;
    void (async () => {
      const assigned = await act(appt.id, (db, apptId) => assignAppointment(db, apptId, v || null), "assign a counselor");
      if (!assigned.ok) return;
      const key = `appt:${appt.id}:assigned:${v ?? "none"}`;
      if (name) void notifyStudent(appt, "Counselor assigned", `${name} will handle your session on ${formatWhen(appt.scheduled_at)}.`, key, "info");
      const alias = appt.student_id ? (aliases.get(appt.student_id) ?? "Student") : "Walk-in";
      void notifyStaff(headIds, {
        type: "appointment",
        title: name ? `Session assigned to ${name}` : "Session unassigned",
        body: `${alias} · ${formatWhen(appt.scheduled_at)}`,
        link: `/appointments#focus-${appt.id}`,
        dedupeKey: key,
        tone: "info",
        // 00082: the body is dropped for appointment rows, so the description
        // ("Session assigned to Dr. X for Client-2000 on …") needs the
        // structured alias/time instead.
        payload: { alias, when: appt.scheduled_at, urgent: false },
      });

      // The counselor whose queue just changed must hear about it — the
      // UPDATE trigger deliberately skips staff actors (00043), and the
      // assignment is the primary event behind their sidebar badge.
      const previous = appt.counselor_id;
      if (previous !== v) {
        try {
          const ids = [previous, v].filter((id): id is string => !!id);
          if (ids.length) {
            const { data } = await createClient()
              .from("counselors")
              .select("id, profile_id")
              .in("id", ids);
            const profileFor = new Map(
              ((data ?? []) as { id: string; profile_id: string | null }[]).map((c) => [c.id, c.profile_id])
            );
            const nextProfile = v ? profileFor.get(v) : null;
            const prevProfile = previous ? profileFor.get(previous) : null;
            if (nextProfile) {
              void notifyStaff([nextProfile], {
                type: "appointment",
                title: "New session assigned",
                link: `/appointments#focus-${appt.id}`,
                dedupeKey: `appt:${appt.id}:assigned:${v}`,
                tone: "info",
                payload: {
                  alias: appt.student_id ? (aliases.get(appt.student_id) ?? "Student") : "Walk-in",
                  when: appt.scheduled_at,
                  urgent: false,
                },
              });
            }
            if (prevProfile && prevProfile !== nextProfile) {
              void notifyStaff([prevProfile], {
                type: "appointment",
                title: "Session reassigned",
                link: `/appointments#focus-${appt.id}`,
                dedupeKey: `appt:${appt.id}:unassigned:${previous}`,
                tone: "info",
                payload: {
                  alias: appt.student_id ? (aliases.get(appt.student_id) ?? "Student") : "Walk-in",
                  when: appt.scheduled_at,
                  urgent: false,
                },
              });
            }
          }
        } catch {
          // Assignment landed; the badge converges from the appointments feed.
        }
      }
      toast.success(name ? `Counselor assigned — ${name}` : "Counselor unassigned", { position: "top-right" });
    })();
  };

  if (!loading && (role === "faculty" || (role && !["counselor", "guidance_head"].includes(role)))) {
    return (
      <div className="space-y-4">
        <h1 className="font-display text-2xl font-bold">Appointments</h1>
        <Card><p className="text-sm text-ink-muted">Your role can&apos;t open appointments. Refer students via the Referrals page instead.</p></Card>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <AppointmentsHeader role={role} canSeeActions={canSeeActions} loading={loading} stats={stats} statusFilter={statusFilter} counselorFilter={counselorFilter} onSelectStatus={pickStatus} onSelectCounselor={pickCounselor} />

      <Card className="overflow-hidden p-0">
        <AppointmentsBoard
          visible={visible} loading={tableLoading}
          query={query} setQuery={setQuery}
          statusFilter={statusFilter} setStatusFilter={pickStatus}
          modeFilter={modeFilter} setModeFilter={pickMode}
          counselorFilter={counselorFilter} setCounselorFilter={pickCounselor}
          counselors={counselors} aliases={aliases} role={role}
          slots={slots}
          slotsByCounselor={slotsByCounselor}
          busyId={busyId} canAssign={canAssign} canReject={canReject} isCounselor={isCounselor} canSeeActions={canSeeActions}
          counselorName={counselorName} openMenuKey={openMenuKey} setOpenMenuKey={setOpenMenuKey}
          onAssign={handleAssign} onDetail={setDetail} onConfirming={setConfirming}
          onNotes={setNotesAppt} onClearFilters={clearFilters}
          kindFilter={kindFilter} setKindFilter={pickKind}
          page={page} size={size} totalApprox={board?.totalApprox ?? 0} hasMore={board?.hasMore ?? false}
          statusCounts={{
            pending: stats.pending,
            assigned: stats.assigned,
            confirmed: stats.confirmed,
            completed: stats.completed,
            cancelled: stats.cancelled,
            rejected: stats.rejected,
            no_show: stats.no_show,
          }}
          onPageChange={(p) => gotoPage(p)}
        />
      </Card>

      <AppointmentConfirmDialogs
        confirming={confirming} aliases={aliases}
        slots={slots} busyWindows={busyWindows.filter((b) => b.id !== confirming?.appt.id)} sched={sched} onSchedChange={(v) => { setSched(v); setScheduleError(null); }} scheduleError={scheduleError}
        meetingInput={meetingInput} onMeetingChange={(v) => { setMeetingInput(v); setMeetingError(null); }} meetingError={meetingError}
        confirmBusy={confirmBusy} onClose={closeConfirming} onSubmit={runConfirming}
      />
      <AppointmentPss10WaiverDialog
        appointment={waiverFor}
        reason={waiverReason}
        error={waiverError}
        busy={waiverBusy}
        onReasonChange={(v) => { setWaiverReason(v); setWaiverError(null); }}
        onClose={closeWaiver}
        onSubmit={runWaiver}
      />
      <AppointmentDetailModal
        detail={detail}
        aliases={aliases}
        counselorName={counselorName}
        canManageMeet={isCounselor || role === "guidance_head"}
        onRemoved={() => { setDetail(null); scheduleReconcile(); }}
        onClose={() => setDetail(null)}
        canSeeNotes={isCounselor || role === "guidance_head"}
        onNotes={(a) => { setDetail(null); setNotesAppt(a); }}
      />
      <SessionNotesModal
        appt={notesAppt}
        studentLabel={notesAppt?.student_id ? (aliases.get(notesAppt.student_id) ?? "Student") : "Walk-in"}
        studentProfileId={notesAppt?.student_id ? (studentProfiles.get(notesAppt.student_id) ?? null) : null}
        editable={isCounselor}
        headIds={headIds}
        slots={slots}
        onClose={() => setNotesAppt(null)}
      />
    </div>
  );
}
