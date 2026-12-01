import type { NotificationPayload } from "@dorsu/shared-types";
import { formatWhen } from "./format";

/**
 * Types whose rows deserve a detail line. Chat is excluded on purpose: 00073
 * stores no alias/time there, and a neutral line is better than a generic
 * "No details recorded" under every message. Old rows (pre-00082) get their
 * payload backfilled by 00083, so the fallback is rare.
 */
const EXPECTS_DETAIL = new Set(["appointment", "referral"]);

const FALLBACK = "No details recorded";

function iso(value: unknown): string | null {
  if (typeof value !== "string") return null;
  // Everything renders through Date; reject anything it cannot parse so a
  // malformed payload can never throw during render.
  return Number.isNaN(new Date(value).getTime()) ? null : value;
}

function parsePayload(raw: unknown): NotificationPayload | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const source = raw as Record<string, unknown>;
  const out: NotificationPayload = {};
  if (typeof source.alias === "string" && source.alias.trim()) {
    out.alias = source.alias.trim().slice(0, 120);
  }
  const from = iso(source.from);
  const to = iso(source.to);
  const when = iso(source.when);
  if (from) out.from = from;
  if (to) out.to = to;
  if (when) out.when = when;
  if (typeof source.urgent === "boolean") out.urgent = source.urgent;
  return Object.keys(out).length ? out : null;
}

/**
 * Deterministic, non-clinical detail line for a notification:
 *   `Client-4875 · 25 Nov, 2:00 AM → 26 Nov, 9:00 AM`
 *
 * Returns `null` for types that carry no detail, and a safe fallback for a
 * malformed/missing payload. Never includes body text, concern, note content
 * or a score — the payload contract (00082) has no key for them.
 */
export function notificationDetail(raw: unknown, type: string | null | undefined): string | null {
  try {
    const payload = parsePayload(raw);
    if (!payload) return EXPECTS_DETAIL.has(type ?? "") ? FALLBACK : null;

    const from = payload.from;
    const to = payload.to ?? payload.when;
    if (payload.alias && from && to) {
      return `${payload.alias} · ${formatWhen(from)} → ${formatWhen(to)}`;
    }
    if (payload.alias && to) return `${payload.alias} · ${formatWhen(to)}`;
    if (from && to) return `${formatWhen(from)} → ${formatWhen(to)}`;
    if (to) return formatWhen(to);
    if (payload.alias) return payload.alias;
    return EXPECTS_DETAIL.has(type ?? "") ? FALLBACK : null;
  } catch {
    return EXPECTS_DETAIL.has(type ?? "") ? FALLBACK : null;
  }
}

/**
 * Human description line for a notification row (QA follow-up): every type
 * except chat gets an informative phrase, built from the server-written
 * title/body plus the structured alias/timestamps. Chat only names the sender
 * ("X sent you a message") — message content never appears outside /chat.
 */
export type NotificationDescriptionInput = {
  type?: string | null;
  title?: string | null;
  body?: string | null;
  payload?: unknown;
};

/** Row shape needed to resolve a deep link. */
export type NotificationHrefInput = {
  type?: string | null;
  title?: string | null;
  link?: string | null;
  dedupe_key?: string | null;
  ref_type?: string | null;
  ref_id?: string | null;
};

/** Record-focused destinations keyed by `notifications.ref_type` (00063). */
const REF_ROUTES: Record<string, (id: string) => string> = {
  appointment: (id) => `/appointments#focus-${encodeURIComponent(id)}`,
  referral: (id) => `/referrals#focus-${encodeURIComponent(id)}`,
  feedback: (id) => `/feedback#focus-${encodeURIComponent(id)}`,
  announcement: (id) => `/announcements#focus-${encodeURIComponent(id)}`,
  break_glass: (id) => `/security?event=${encodeURIComponent(id)}`,
  break_glass_log: (id) => `/security?event=${encodeURIComponent(id)}`,
};

/**
 * Link for a notification, upgraded to the exact record when the server row
 * only knew its owning page (QA 1.9 / QA-04).
 *
 * Rows written before 00086 (and the reminders in 00065) carry a bare
 * `/appointments` or `/referrals`, so clicking them lands on the board with no
 * row to highlight. The row still knows `ref_type` + `ref_id`, so the client
 * derives `#focus-<id>` (or `?event=`/`?appointment=`) from that instead of
 * requiring a backfill. Links that already name a record are left untouched.
 */
/** Bare owning-page route per ref_type — only upgraded when they match. */
const REF_ROUTE: Record<string, string> = {
  appointment: "/appointments",
  referral: "/referrals",
  feedback: "/feedback",
  announcement: "/announcements",
};

export function notificationHref(input: NotificationHrefInput): string | null {
  const link = plain(input.link) || null;
  // Already specific — a query string or hash names the exact record.
  if (link && /[?#]/.test(link)) return link;

  const refType = plain(input.ref_type);
  const refId = plain(input.ref_id);
  // Only upgrade when the stored bare route is the ref's own family, so a
  // student-facing "Session confirmed" row (link /appointments, ref referral)
  // never jumps to the referral board by mistake.
  if (refType && refId && REF_ROUTE[refType] === link) {
    const target = REF_ROUTES[refType]?.(refId);
    if (target) return target;
  }
  // Break-glass rows store the log id in the dedupe key, not ref_type.
  const glass = plain(input.dedupe_key).match(/^breakglass:([0-9a-f-]{36}):/i);
  if (link === "/security" && glass?.[1]) return `/security?event=${glass[1]}`;
  if (link && link !== "/notifications") return link;
  if (refType && refId) return REF_ROUTES[refType]?.(refId) ?? link;

  // Last resort: every row must still open something useful (QA 1.9). System
  // notices are identified by their title because they carry no ref.
  const title = plain(input.title);
  const type = plain(input.type);
  if (/awaiting approval/i.test(title)) return "/users";
  if (/emergency|break[- ]?glass/i.test(title)) return "/security";
  if (type === "appointment") return "/appointments";
  if (type === "referral") return "/referrals";
  if (type === "chat") return "/chat";
  if (type === "announcement") return "/announcements";
  if (type === "assessment") return "/students";
  return link;
}

function plain(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** A body the server already wrote as copy ("Your appointment is now …."). */
function sentenceLike(value: string): boolean {
  return value.split(/\s+/).length >= 3 && /[.!?]$/.test(value);
}

/** Staff appointment bodies are fragments: "Client-2000 · Dec 2, 9:00 PM". */
function aliasFromFragment(body: string): string | null {
  const match = /^([^·]{2,60})\s·/.exec(body);
  return match?.[1]?.trim() || null;
}

function whenFromFragment(body: string): string | null {
  const index = body.indexOf("·");
  if (index < 0) return null;
  const rest = body.slice(index + 1).trim();
  return rest && !/[.!?]$/.test(rest) ? rest : null;
}

/** Title-only fallback so an old/empty row still gets a real phrase, never a
 *  restatement of its own title ("Session assigned." → "A counselor has been
 *  assigned to this session."). Matched case-insensitively, most specific
 *  first. Contains no alias/time, so it is safe when the payload is null. */
function genericPhrase(title: string, type: string): string | null {
  const t = title.toLowerCase();
  const rules: [RegExp, string][] = [
    [/awaiting approval/, "A staff account is waiting for your approval."],
    [/new session request/, "A student requested a new session."],
    [/new session assigned/, "A counselor has been assigned a new session."],
    [/session assigned/, "A counselor has been assigned to this session."],
    [/session reassigned/, "This session has a new counselor."],
    [/(session|counselor) unassigned/, "This session is waiting for a counselor."],
    [/cancelled by the student/, "The student cancelled this session."],
    [/cancelled by staff/, "Staff cancelled this session."],
    [/session cancelled/, "This session was cancelled."],
    [/follow[- ]up session scheduled/, "A follow-up session was scheduled."],
    [/session scheduled/, "A new session was scheduled."],
    [/session confirmed/, "This session has been confirmed."],
    [/session completed/, "This session has been marked completed."],
    [/session rejected/, "This session request was rejected."],
    [/no[- ]show/, "The student did not attend this session."],
    [/session rescheduled/, "This session was rescheduled."],
    [/follow[- ]up/, "A follow-up session was scheduled."],
    [/new referral/, "A new referral is waiting for triage."],
    [/referral assigned/, "A referral has been assigned to a counselor."],
    [/referral escalated/, "A referral has been escalated."],
    [/referral resolved/, "A referral has been resolved."],
    [/referral rejected/, "A referral was rejected."],
    [/announcement/, "A new announcement was posted."],
    [/assessment|check[- ]in/, "A student completed a check-in."],
    [/feedback/, "New feedback was submitted."],
  ];
  const hit = rules.find(([re]) => re.test(t));
  if (hit) return hit[1];
  if (type === "appointment") return "There is an update on a session.";
  if (type === "referral") return "There is an update on a referral.";
  return null;
}

export function notificationDescription(input: NotificationDescriptionInput): string | null {
  const type = plain(input.type);
  const title = plain(input.title);
  const body = plain(input.body);
  const payload = parsePayload(input.payload);
  const alias = payload?.alias ?? aliasFromFragment(body);

  if (type === "chat") {
    // Sender only. The message body stays on /chat — a notification must not
    // carry conversation content.
    const sender = alias ?? title.replace(/^new message from\s+/i, "").trim();
    if (sender && sender.toLowerCase() !== "new message") {
      return `${sender} sent you a message.`;
    }
    return "You have a new chat message.";
  }

  // Student-facing copy and office summaries are already full sentences.
  if (sentenceLike(body)) return body;

  if (!title) return body || null;

  const from = payload?.from ?? null;
  const when = payload?.to ?? payload?.when ?? null;
  const whenLabel = when ? formatWhen(when) : whenFromFragment(body);

  // Assignment titles carry the counselor ("Session assigned to Dr. Cruz").
  // Read as a sentence: "Dr. Cruz was assigned to Client-2000 on Dec 2, 9:00 PM."
  const assignee = /^session assigned to\s+(.+)$/i.exec(title)?.[1]?.trim();
  if (assignee && assignee.toLowerCase() !== "unassigned") {
    let sentence = alias ? `${assignee} was assigned to ${alias}` : `${assignee} was assigned a session`;
    if (from && when) sentence += ` on ${formatWhen(when)} (moved from ${formatWhen(from)})`;
    else if (whenLabel) sentence += ` on ${whenLabel}`;
    return `${sentence}.`;
  }

  const aliasInTitle = !!alias && title.toLowerCase().includes(alias.toLowerCase());
  let phrase = title;
  if (alias && !aliasInTitle) phrase += ` for ${alias}`;

  if (from && when) {
    phrase += ` on ${formatWhen(when)} (moved from ${formatWhen(from)})`;
  } else if (when) {
    phrase += ` on ${formatWhen(when)}`;
  } else {
    const fragmentWhen = whenFromFragment(body);
    if (fragmentWhen) phrase += ` on ${fragmentWhen}`;
  }

  // Nothing was added (no alias, no time) — don't echo the title as if it were
  // a description.
  if (phrase === title) {
    const fallback = genericPhrase(title, type);
    if (fallback) return fallback;
  }

  if (!/[.!?]$/.test(phrase)) phrase += ".";
  return phrase;
}
