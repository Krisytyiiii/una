/**
 * Where a session came from. The student always sees one of these on the
 * session card so a faculty referral or a follow-up is never mistaken for a
 * self-booked request.
 *
 * Precedence: an appointment minted from a referral keeps `source_referral_id`
 * even when it is also a follow-up, so referral wins.
 */
export type SessionSource = "referral" | "follow_up" | "booking";

export function sessionSource(input: {
  source_referral_id?: string | null;
  is_follow_up?: boolean | null;
}): SessionSource {
  if (input.source_referral_id) return "referral";
  if (input.is_follow_up) return "follow_up";
  return "booking";
}

export const SESSION_SOURCE_LABEL: Record<SessionSource, string> = {
  referral: "Faculty referral",
  follow_up: "Follow-up session",
  booking: "Student booking",
};

/** Longer sentence for detail drawers. */
export const SESSION_SOURCE_DESCRIPTION: Record<SessionSource, string> = {
  referral: "Filed by a faculty member who referred this student.",
  follow_up: "Scheduled from the notes of a previous session.",
  booking: "Requested by the student through the app.",
};
