"use client";

import { keepPreviousData, useQuery, type QueryClient } from "@tanstack/react-query";
import { createClient } from "@/lib/supabase/client";
import { listAppointmentPage, type AppointmentCursor } from "@dorsu/shared-services";
import { MAX_PAGE_SIZE } from "@/lib/pagination";
import { patchBoard } from "@/lib/patch-board";

export type BoardAppointment = {
  id: string;
  /** Null for walk-in sessions confirmed from typed-identity referrals. */
  student_id: string | null;
  counselor_id: string | null;
  scheduled_at: string;
  /** Counselor-picked end inside an availability slot; null on older rows. */
  ends_at: string | null;
  mode: string;
  status: string;
  concern: string;
  meeting_url: string | null;
  meeting_provider?: "manual" | "google_meet" | null;
  meeting_event_id?: string | null;
  meeting_created_at?: string | null;
  /** True for sessions minted as follow-ups from a session note (00054). */
  is_follow_up: boolean;
  /**
   * Student chose to reveal their identity to this session's counselor and
   * the head (00096). False = alias only.
   */
  share_identity: boolean;
  /** Origin session the follow-up was documented from; null for regular bookings. */
  follow_up_of: string | null;
  /** True when this session still needs a fresh pre-session PSS-10 (00068). */
  pss10_required: boolean;  /** Counselor-recorded waiver timestamp; null when no waiver. */
  pss10_waived_at: string | null;
  /** Operational waiver reason (never clinical detail). */
  pss10_waiver_reason: string | null;
  /** Assessment that gated the original booking (appointments.pss10_id, 00008). */
  pss10_id?: string | null;
  /** Latest linked check-in submission, derived from pss10_assessments. */
  pss10_checkin_at?: string | null;
  /** Score/band of that pre-session check-in — the assigned counselor's context. */
  pss10_checkin_score?: number | null;
  pss10_checkin_band?: string | null;
  /** Score/band of the booking screening (the PSS-10 attached at request time). */
  pss10_booking_at?: string | null;
  pss10_booking_score?: number | null;
  pss10_booking_band?: string | null;
  /** Request timestamp — the request trail (no longer the board sort key). */
  created_at: string;
  /** Last-write timestamp (00062 trigger) — activity trail, not the sort key. */
  updated_at: string;
};

export type BoardCounselor = { id: string; name: string; available: boolean };

/** Counselor availability window driving the confirm/reschedule dropdowns. */
export type BoardSlot = {
  weekday: number;
  start_time: string;
  end_time: string;
  is_recurring: boolean;
  valid_from: string | null;
  valid_to: string | null;
};

/** An active session that already occupies a counselor's calendar. */
export type BoardBusyWindow = {
  id: string;
  scheduled_at: string;
  ends_at: string | null;
};

export type AppointmentsStats = {
  total: number;
  pending: number;
  assigned: number;
  confirmed: number;
  completed: number;
  cancelled: number;
  rejected: number;
  no_show: number;
  unassigned: number;
};

export type AppointmentsBoardData = {
  role: string | null;
  counselorId: string | null;
  appointments: BoardAppointment[];
  aliases: Map<string, string>;
  studentProfiles: Map<string, string>;
  counselors: BoardCounselor[];
  headIds: string[];
  /** Own availability slots (counselor role only) — confirm/reschedule scope. */
  slots: BoardSlot[];
  /**
   * Every counselor's published windows, keyed by counselor id (guidance head
   * only). The assignment dropdown greys out a counselor whose slots do not
   * cover the requested time — the same rule the server enforces.
   */
  slotsByCounselor: Map<string, BoardSlot[]>;
  /**
   * Counselor's active (assigned/confirmed) sessions across the scheduling
   * window — the picker hides these times so a double-booking can't be
   * selected in the first place.
   */
  busyWindows: BoardBusyWindow[];
  /** Pager state for this cache entry. */
  page: number;
  size: number;
  hasMore: boolean;
  /** Server-side total (exact count, RLS-scoped) for the pager. */
  totalApprox: number;
  stats: AppointmentsStats;
  kindCounts: { appointments: number; followups: number };
};

export const APPOINTMENTS_BOARD_KEY = ["appointments", "board"] as const;

export type AppointmentsScope = {
  page: number;
  size: number;
  status: string;
  mode: string;
  counselor: string;
  kind: "appointments" | "followups";
};

/** Default first-page scope (sidebar prefetch + simple consumers). */
export const DEFAULT_APPOINTMENTS_SCOPE: AppointmentsScope = {
  page: 1,
  size: 25,
  status: "active",
  mode: "all",
  counselor: "all",
  kind: "appointments",
};

/**
 * Cursor chain per scope signature — index i holds the cursor that STARTS page
 * i+1 (index 0 is always null = page 1). `undefined` means "past the last
 * page", so a stale deep link can't fall back to page 1's rows.
 *
 * Module-scoped: survives in-app navigation. Deep ?page=N links walk forward
 * page-by-page using full `size` probes — a limit-1 probe only advances one
 * row, which made page 2 start after row 1 instead of row `size`.
 */
const cursorChains = new Map<string, (AppointmentCursor | null | undefined)[]>();

function chainKey(scope: { size: number; status: string; mode: string; counselor: string; kind: string; asc: boolean; orderBy: string }): string {
  return `${scope.size}|${scope.status}|${scope.mode}|${scope.counselor}|${scope.kind}|${scope.asc ? "a" : "d"}|${scope.orderBy}`;
}

/** Patch one appointment's fields across every cached page. */
export function patchAppointmentRow(qc: QueryClient, id: string, patch: Partial<BoardAppointment>) {
  const entries = qc.getQueryCache().findAll({ queryKey: [...APPOINTMENTS_BOARD_KEY] });
  for (const entry of entries) {
    patchBoard<AppointmentsBoardData>(qc, entry.queryKey, (prev) => ({
      ...prev,
      appointments: prev.appointments.map((a) => (a.id === id ? { ...a, ...patch } : a)),
    }));
  }
}

/** Upsert one appointment into every cached page (realtime arrivals). */
export function upsertAppointmentRow(qc: QueryClient, row: BoardAppointment) {
  const entries = qc.getQueryCache().findAll({ queryKey: [...APPOINTMENTS_BOARD_KEY] });
  for (const entry of entries) {
    patchBoard<AppointmentsBoardData>(qc, entry.queryKey, (prev) => ({
      ...prev,
      appointments: prev.appointments.some((a) => a.id === row.id)
        ? prev.appointments.map((a) => (a.id === row.id ? { ...a, ...row } : a))
        : [row, ...prev.appointments],
    }));
  }
}

/** Single-row fetch for deep-links landing on an unloaded page. */
export async function fetchAppointmentCard(id: string): Promise<{ row: BoardAppointment; alias: string | null }> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("appointments")
    .select("id, student_id, counselor_id, scheduled_at, ends_at, mode, status, concern, meeting_url, meeting_provider, meeting_event_id, meeting_created_at, is_follow_up, follow_up_of, share_identity, created_at, updated_at, pss10_id, pss10_required, pss10_waived_at, pss10_waiver_reason")
    .eq("id", id)
    .single();
  if (error || !data) throw new Error("Session not found.");
  const [row] = await attachLinkedCheckins(supabase, [data as BoardAppointment]);
  let alias: string | null = null;
  if (row.student_id) {
    const { data: s } = await supabase.rpc("get_student_aliases", { ids: [row.student_id] });
    alias = ((s ?? []) as { anonymous_alias: string | null }[])[0]?.anonymous_alias ?? null;
  }
  return { row, alias };
}

/**
 * Attach the newest linked pre-session check-in per appointment, plus the
 * booking screening the request was created from (appointments.pss10_id).
 * The board needs score + band only — never item answers. Both reads are
 * scoped by the visible appointment ids (RLS scopes the rows themselves).
 *
 * Counselors see this for their own queue; the head sees it office-wide.
 */
async function attachLinkedCheckins(
  supabase: ReturnType<typeof createClient>,
  rows: BoardAppointment[],
): Promise<BoardAppointment[]> {
  const ids = rows.map((r) => r.id).filter(Boolean);
  if (!ids.length) return rows;
  const bookingIds = [...new Set(rows.map((r) => r.pss10_id).filter((id): id is string => !!id))];

  const [checkinRes, bookingRes] = await Promise.all([
    supabase
      .from("pss10_assessments")
      .select("appointment_id, total_score, band, created_at")
      .in("appointment_id", ids)
      .order("created_at", { ascending: false }),
    bookingIds.length
      ? supabase
          .from("pss10_assessments")
          .select("id, total_score, band, created_at")
          .in("id", bookingIds)
      : Promise.resolve({ data: [] as { id: string; total_score: number; band: string; created_at: string }[] }),
  ]);

  const latest = new Map<string, { total_score: number; band: string; created_at: string }>();
  for (const row of (checkinRes.data ?? []) as {
    appointment_id: string | null;
    total_score: number;
    band: string;
    created_at: string;
  }[]) {
    if (row.appointment_id && !latest.has(row.appointment_id)) {
      latest.set(row.appointment_id, row);
    }
  }
  const booking = new Map<string, { total_score: number; band: string; created_at: string }>();
  for (const row of (bookingRes.data ?? []) as {
    id: string;
    total_score: number;
    band: string;
    created_at: string;
  }[]) {
    booking.set(row.id, row);
  }

  return rows.map((r) => {
    const checkin = latest.get(r.id);
    const gate = r.pss10_id ? booking.get(r.pss10_id) : undefined;
    return {
      ...r,
      pss10_checkin_at: checkin?.created_at ?? null,
      pss10_checkin_score: checkin?.total_score ?? null,
      pss10_checkin_band: checkin?.band ?? null,
      pss10_booking_at: gate?.created_at ?? null,
      pss10_booking_score: gate?.total_score ?? null,
      pss10_booking_band: gate?.band ?? null,
    };
  });
}

/** Fresh window — inside it, going back to /appointments renders zero-fetch. */
export const APPOINTMENTS_BOARD_STALE_MS = 60_000;

const EMPTY_MAP = new Map<string, string>();
const EMPTY_SLOTS_BY_COUNSELOR = new Map<string, BoardSlot[]>();
const EMPTY_STATS: AppointmentsStats = {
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
const EMPTY_KIND = { appointments: 0, followups: 0 };

const ACTIVE_APPT = ["pending", "assigned", "confirmed"] as const;

export async function fetchAppointmentsBoard(scope: AppointmentsScope): Promise<AppointmentsBoardData> {
  const page = Math.max(1, Math.floor(scope.page) || 1);
  const size = Math.min(Math.max(Math.floor(scope.size) || 25, 1), MAX_PAGE_SIZE);
  const status = scope.status || "all";
  const mode = scope.mode || "all";
  // Counselors read their own queue only — forced server-side (RLS too).
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Sign in required.");
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single();
  const r = (profile as { role: string } | null)?.role ?? null;
  let cid: string | null = null;
  if (r === "counselor") {
    const { data } = await supabase.from("counselors").select("id").eq("profile_id", user.id).single();
    cid = (data as { id: string } | null)?.id ?? null;
  }
  const base = {
    role: r,
    counselorId: cid,
    page,
    size,
    hasMore: false,
    totalApprox: 0,
    stats: EMPTY_STATS,
    kindCounts: EMPTY_KIND,
    busyWindows: [] as BoardBusyWindow[],
  };
  if (!r || r === "faculty") {
    return {
      ...base,
      appointments: [],
      aliases: EMPTY_MAP,
      studentProfiles: EMPTY_MAP,
      counselors: [],
      headIds: [],
      slots: [],
      slotsByCounselor: EMPTY_SLOTS_BY_COUNSELOR,
    };
  }

  // Linked counselors read their own queue only; unlinked counselors get an
  // empty board (never the office-wide list — RLS would block it anyway,
  // but no office query is even issued).
  if (r === "counselor" && !cid) {
    return {
      ...base,
      appointments: [],
      aliases: EMPTY_MAP,
      studentProfiles: EMPTY_MAP,
      counselors: [],
      headIds: [],
      slots: [],
      slotsByCounselor: EMPTY_SLOTS_BY_COUNSELOR,
    };
  }

  // Every role reads the same board order: newest booking first. The head and
  // counselors triage in the order requests arrive, so a just-submitted booking
  // must sit on top regardless of how far out the session is — ordering by the
  // session time buried new requests under sessions happening sooner. The
  // `created_at` trail is immutable, so the order only changes when a new row
  // is booked. Activity (`updated_at`) and the session time stay on the row.
  const asc = false;
  const orderBy: "created_at" = "created_at";
  const listOpts = {
    status,
    mode,
    counselor: scope.counselor || "all",
    isFollowUp: scope.kind === "followups",
    ascending: asc,
    orderBy,
    ...(r === "counselor" ? { counselorId: cid as string } : {}),
  };
  const key = chainKey({ size, status, mode, counselor: r === "counselor" ? (cid as string) : listOpts.counselor, kind: scope.kind, asc, orderBy });
  let chain = cursorChains.get(key);
  if (!chain) {
    chain = [null];
    cursorChains.set(key, chain);
  }
  // Page 1 is the canonical head — re-reading it drops cursors that were
  // computed before rows were added/removed, so deeper pages can't inherit a
  // stale "past the end" marker.
  if (page === 1) chain.length = 1;
  while (chain.length < page) {
    const prev = chain[chain.length - 1];
    if (prev === undefined) {
      chain.push(undefined);
      continue;
    }
    const probe = await listAppointmentPage(supabase, { ...listOpts, limit: size, cursor: prev });
    // A full-page probe returns the cursor after `size` rows. When a page has
    // no further rows, every deeper page is empty — mark it so we never query
    // with a null cursor and accidentally re-render page 1.
    chain.push(probe.hasMore ? probe.nextCursor : undefined);
  }
  const pageCursor = chain[page - 1];
  const { rows, nextCursor, hasMore } =
    pageCursor === undefined
      ? { rows: [] as unknown[], nextCursor: null, hasMore: false }
      : await listAppointmentPage(supabase, {
          ...listOpts,
          limit: size,
          cursor: pageCursor,
        });
  // The next page only exists while this one has more rows; otherwise mark it
  // beyond-the-end so a later request can't wrap back to page 1's cursor.
  chain[page] = pageCursor === undefined || !hasMore ? undefined : nextCursor;
  const appointments = ((rows ?? []) as BoardAppointment[]);
  const appointmentsWithCheckins = appointments.length
    ? await attachLinkedCheckins(supabase, appointments)
    : appointments;

  // Stats + status counts: exact counts (RLS-scoped, one parallel batch).
  // Exact (not estimated) so the filter can hide a status only when it truly
  // has no rows, and a tab can never promise rows the table won't show. They
  // mirror the list's filters (kind tab, mode, counselor); only text search
  // stays client-side and applies to the loaded page.
  type CountOpts = { ignoreCounselorFilter?: boolean; ignoreKindFilter?: boolean };
  const countBase = (extra?: (q: any) => any, opts: CountOpts = {}) => {
    let q = supabase.from("appointments").select("id", { count: "exact", head: true });
    if (r === "counselor" && cid) q = q.eq("counselor_id", cid);
    if (!opts.ignoreKindFilter) q = q.eq("is_follow_up", scope.kind === "followups");
    if (mode !== "all") q = q.eq("mode", mode as "in_person" | "online");
    if (!opts.ignoreCounselorFilter && listOpts.counselor !== "all") {
      q = listOpts.counselor === "unassigned"
        ? q.is("counselor_id", null)
        : q.eq("counselor_id", listOpts.counselor);
    }
    if (extra) q = extra(q);
    return q;
  };
  const [
    totalRes,
    pendingRes,
    assignedRes,
    confirmedRes,
    completedRes,
    cancelledRes,
    rejectedRes,
    noShowRes,
    unassignedRes,
    regularRes,
    followupRes,
  ] = await Promise.all([
    countBase(),
    countBase((q) => q.eq("status", "pending")),
    countBase((q) => q.eq("status", "assigned")),
    countBase((q) => q.eq("status", "confirmed")),
    countBase((q) => q.eq("status", "completed")),
    countBase((q) => q.eq("status", "cancelled")),
    countBase((q) => q.eq("status", "rejected")),
    countBase((q) => q.eq("status", "no_show")),
    countBase((q) => q.in("status", [...ACTIVE_APPT]).is("counselor_id", null), { ignoreCounselorFilter: true }),
    countBase((q) => q.eq("is_follow_up", false), { ignoreKindFilter: true }),
    countBase((q) => q.eq("is_follow_up", true), { ignoreKindFilter: true }),
  ]);

  const studentIds = [...new Set(appointments.map((a) => a.student_id).filter((id): id is string => !!id))];
  let aliases = EMPTY_MAP;
  let studentProfiles = EMPTY_MAP;
  if (studentIds.length) {
    const { data: students } = await supabase.rpc("get_student_aliases", { ids: studentIds.slice(0, 500) });
    const studentRows = ((students ?? []) as { id: string; profile_id: string; anonymous_alias: string | null }[]);
    aliases = new Map(studentRows.map((s) => [s.id, s.anonymous_alias ?? "Student"]));
    studentProfiles = new Map(studentRows.map((s) => [s.id, s.profile_id]));
  }

  const { data: counselorRows } = await supabase
    .from("counselors")
    .select("id, profile_id, is_available")
    .limit(100);
  const profileIds = ((counselorRows ?? []) as { id: string; profile_id: string }[]).map((c) => c.profile_id);
  let names = new Map<string, string>();
  if (profileIds.length) {
    const { data: profiles } = await supabase.from("profiles").select("id, full_name").in("id", profileIds);
    names = new Map(((profiles ?? []) as { id: string; full_name: string | null }[]).map((p) => [p.id, p.full_name ?? "Counselor"]));
  }
  const counselors = ((counselorRows ?? []) as { id: string; profile_id: string; is_available: boolean }[]).map((c) => ({
    id: c.id,
    name: names.get(c.profile_id) ?? "Counselor",
    available: c.is_available,
  }));
  const { data: headRows } = await supabase.from("profiles").select("id").eq("role", "guidance_head").eq("is_active", true);
  const headIds = ((headRows ?? []) as { id: string }[]).map((h) => h.id);

  // Own availability windows power the counselor's confirm/reschedule
  // dropdowns (the schedule must sit inside these slots). The head never
  // schedules, so only the counselor branch fetches them. Active sessions are
  // fetched alongside so the picker can grey out already-booked times.
  let slots: BoardSlot[] = [];
  let slotsByCounselor = EMPTY_SLOTS_BY_COUNSELOR;
  let busyWindows: BoardBusyWindow[] = [];
  if (r === "counselor" && cid) {
    const windowStart = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const [{ data: slotRows }, { data: busyRows }] = await Promise.all([
      supabase
        .from("counselor_availability")
        .select("weekday, start_time, end_time, is_recurring, valid_from, valid_to")
        .eq("counselor_id", cid),
      supabase
        .from("appointments")
        .select("id, scheduled_at, ends_at")
        .eq("counselor_id", cid)
        .in("status", ["assigned", "confirmed"])
        .gte("scheduled_at", windowStart)
        .order("scheduled_at", { ascending: true })
        .limit(500),
    ]);
    slots = ((slotRows ?? []) as BoardSlot[]);
    busyWindows = ((busyRows ?? []) as BoardBusyWindow[]);
  } else if (r === "guidance_head") {
    // The head assigns pending requests — every counselor's windows are needed
    // so the dropdown can grey out anyone whose availability misses the
    // requested time (the server rejects it too).
    const { data: slotRows } = await supabase
      .from("counselor_availability")
      .select("counselor_id, weekday, start_time, end_time, is_recurring, valid_from, valid_to")
      .limit(2000);
    const grouped = new Map<string, BoardSlot[]>();
    for (const row of ((slotRows ?? []) as (BoardSlot & { counselor_id: string })[])) {
      const list = grouped.get(row.counselor_id) ?? [];
      list.push({
        weekday: row.weekday,
        start_time: row.start_time,
        end_time: row.end_time,
        is_recurring: row.is_recurring,
        valid_from: row.valid_from,
        valid_to: row.valid_to,
      });
      grouped.set(row.counselor_id, list);
    }
    slotsByCounselor = grouped;
  }

  return {
    ...base,
    appointments: appointmentsWithCheckins,
    aliases,
    studentProfiles,
    counselors,
    headIds,
    slots,
    slotsByCounselor,
    busyWindows,
    hasMore,
    totalApprox: totalRes.count ?? 0,
    stats: {
      total: totalRes.count ?? 0,
      pending: pendingRes.count ?? 0,
      assigned: assignedRes.count ?? 0,
      confirmed: confirmedRes.count ?? 0,
      completed: completedRes.count ?? 0,
      cancelled: cancelledRes.count ?? 0,
      rejected: rejectedRes.count ?? 0,
      no_show: noShowRes.count ?? 0,
      unassigned: unassignedRes.count ?? 0,
    },
    kindCounts: {
      appointments: regularRes.count ?? 0,
      followups: followupRes.count ?? 0,
    },
  };
}

/**
 * Cached appointments board — stale-while-revalidate, keyed by page + size
 * + structured filters. Text search stays client-side over the loaded page;
 * changing any structured filter must reset to page 1.
 */
export function useAppointmentsBoard(scope: AppointmentsScope) {
  return useQuery({
    queryKey: [...APPOINTMENTS_BOARD_KEY, scope.page, scope.size, scope.status, scope.mode, scope.counselor, scope.kind],
    queryFn: () => fetchAppointmentsBoard(scope),
    staleTime: APPOINTMENTS_BOARD_STALE_MS,
    gcTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    retry: 1,
    placeholderData: keepPreviousData,
  });
}
