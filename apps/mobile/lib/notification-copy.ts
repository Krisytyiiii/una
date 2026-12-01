/**
 * The phrase shown under a notification title.
 *
 * Most trigger-written rows carry only a title (`New message`, `Session
 * scheduled`, reminders, referrals), so the inbox and the OS push used to read
 * as a bare headline. This fills in one generic sentence per type; the push
 * dispatcher uses the same copy (00098_notification_phrases.sql) so the phone
 * shows exactly what the inbox shows.
 *
 * PRIVACY: row bodies stay hidden except for broadcast/office copy
 * (`announcement`/`system`). Every other type gets a generic phrase — never an
 * alias, note text, PSS-10 detail, or identity-reveal result.
 */
const GENERIC_BODY: Record<string, string> = {
  chat: 'You have a new message from the Guidance Office.',
  message: 'You have a new message from the Guidance Office.',
  appointment: 'Your session details were updated.',
  announcement: 'A new announcement is available.',
  followup: 'A follow-up session needs your attention.',
  referral: 'A referral update needs your attention.',
  assessment: 'Open Chekie to see your latest check-in update.',
  system: 'Open Chekie to see the latest update.',
};

/** Fallback for a type this app does not know yet. */
const GENERIC_FALLBACK = 'Open Chekie to see the latest update.';

/** Body types whose own copy is safe to show (broadcast/office copy only). */
const PASS_THROUGH_TYPES = new Set(['announcement', 'system']);

export function notificationBody(n: {
  type?: string | null;
  body?: string | null;
}): string {
  const type = n.type ?? '';
  const body = n.body?.trim();
  if (body && PASS_THROUGH_TYPES.has(type)) return body;
  return GENERIC_BODY[type] ?? GENERIC_FALLBACK;
}
