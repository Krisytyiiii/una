import type { TypedSupabaseClient } from '@dorsu/supabase-client';
import { ensureStudentRows } from './ensureStudent';

export type AccountSetup =
  | { ok: true; needsStudentDetails: boolean; fullName: string }
  /** Staff account: the mobile app must refuse it (session signed out by caller). */
  | { ok: false; blocked: true; role: string }
  | { ok: false; blocked?: false; error: string };

/**
 * Finish account setup after a Google sign-in.
 *
 * Google hands us an email and a display name but never a student number,
 * program, or year level. `ensureStudentRows` is idempotent, so an existing
 * student keeps their row; a first-time Google user gets one with those
 * fields empty (`student_no` has been nullable since 00020) and the caller
 * sends them to the one-time completion form on /register.
 *
 * Staff accounts are rejected before any row is written, so signing in with a
 * counselor/head/faculty Google account cannot create a student record.
 */
export async function finishOAuthAccount(supabase: TypedSupabaseClient): Promise<AccountSetup> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: 'Your Google session expired. Please sign in again.' };

  const meta = (user.user_metadata ?? {}) as Record<string, unknown>;
  const read = (key: string) => (typeof meta[key] === 'string' ? (meta[key] as string) : undefined);
  const fullName = read('full_name') ?? read('name') ?? '';

  const ensured = await ensureStudentRows(supabase, user.id, {
    email: user.email ?? '',
    fullName,
  });
  if (!ensured.ok) {
    if (ensured.notStudent) return { ok: false, blocked: true, role: ensured.role };
    return { ok: false, error: ensured.error };
  }

  const { data, error } = await supabase
    .from('students')
    .select('student_no, program, year_level, contact_no, gender, birthdate')
    .eq('profile_id', user.id)
    .maybeSingle();
  if (error) return { ok: false, error: error.message };

  const row = data as
    | {
        student_no: string | null;
        program: string | null;
        year_level: string | null;
        contact_no: string | null;
        gender: string | null;
        birthdate: string | null;
      }
    | null;
  const needsStudentDetails =
    !row?.student_no ||
    !row?.program ||
    !row?.year_level ||
    !row?.contact_no ||
    !row?.gender ||
    !row?.birthdate;

  return { ok: true, needsStudentDetails, fullName };
}

/** One-time student details collected after a Google sign-up. */
export async function saveStudentDetails(
  supabase: TypedSupabaseClient,
  input: {
    studentNo: string;
    program: string;
    yearLevel: string;
    /** Signup demographics (00079) — required in the mobile form. */
    gender?: 'male' | 'female' | 'prefer_not_to_say';
    birthdate?: string;
    contactNo?: string;
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: 'Please sign in again to finish setting up.' };

  const { error } = await supabase
    .from('students')
    .update({
      student_no: input.studentNo,
      program: input.program,
      year_level: input.yearLevel,
      ...(input.contactNo ? { contact_no: input.contactNo } : {}),
      ...(input.gender ? { gender: input.gender } : {}),
      ...(input.birthdate ? { birthdate: input.birthdate } : {}),
    })
    .eq('profile_id', user.id);

  if (error) {
    if (/student_no/i.test(error.message) && /duplicate|unique|23505/i.test(error.message)) {
      return { ok: false, error: 'That student number is already registered.' };
    }
    return { ok: false, error: error.message };
  }
  return { ok: true };
}
