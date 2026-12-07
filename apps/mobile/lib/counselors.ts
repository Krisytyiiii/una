import type { TypedSupabaseClient } from '@dorsu/supabase-client';

/** One person a student can message from the chat inbox. */
export type ChatContact = {
  /** `counselors.id`; null for the guidance head (Guidance Office thread). */
  counselorId: string | null;
  /** `profiles.id` of the staff member. */
  profileId: string;
  name: string;
  role: string;
  specialty: string | null;
};

export type CounselorDirectory = {
  /** counselor_id -> display name (active counselors only, via 00049/00092 RPC). */
  names: Record<string, string>;
  /** counselor_id -> specialization (nullable column, omitted when empty). */
  specialties: Record<string, string>;
  /** counselor_id -> profile role (00074/00092 RPC). */
  roles: Record<string, string>;
  /** counselor_id -> profiles.id, for presence lookups. */
  profiles: Record<string, string>;
  /** Every messageable contact: all active counselors + the guidance head. */
  contacts: ChatContact[];
  /** Guidance head display name (first active head), for the office thread. */
  headName: string | null;
  /** profiles.id of the guidance head, for presence on the office thread. */
  headProfileId: string | null;
};

/**
 * Best-effort counselor lookup for student-facing session and chat cards.
 * Profiles are staff-only under RLS, so names come from the
 * `chat_directory()` SECURITY DEFINER RPC (00092); `counselor_directory()`
 * remains the fallback until the migration is deployed. A failure here must
 * never block sessions from rendering (queries resolve with `{ data: null,
 * error }`).
 */
export async function loadCounselorDirectory(
  db: TypedSupabaseClient,
): Promise<CounselorDirectory> {
  const [directoryRes, legacyRes, specialtiesRes] = await Promise.all([
    db.rpc('chat_directory'),
    db.rpc('counselor_directory'),
    db.from('counselors').select('id, specialization'),
  ]);

  const specialties: Record<string, string> = {};
  for (const c of (specialtiesRes.data ?? []) as {
    id: string;
    specialization: string | null;
  }[]) {
    if (c.specialization) specialties[c.id] = c.specialization;
  }

  const contacts: ChatContact[] = [];
  const names: Record<string, string> = {};
  const roles: Record<string, string> = {};
  const profiles: Record<string, string> = {};

  const rows = (directoryRes.data ?? []) as {
    counselor_id: string | null;
    profile_id: string;
    display_name: string;
    profile_role: string;
    specialization: string | null;
  }[];

  if (rows.length > 0) {
    for (const row of rows) {
      contacts.push({
        counselorId: row.counselor_id,
        profileId: row.profile_id,
        name: row.display_name,
        role: row.profile_role,
        specialty: row.specialization ?? (row.counselor_id ? specialties[row.counselor_id] ?? null : null),
      });
      if (row.counselor_id) {
        names[row.counselor_id] = row.display_name;
        roles[row.counselor_id] = row.profile_role;
        if (row.profile_id) profiles[row.counselor_id] = row.profile_id;
        if (row.specialization) specialties[row.counselor_id] = row.specialization;
      }
    }
  } else {
    // Pre-00092 fallback: counselors only (heads are not reachable here).
    for (const c of (legacyRes.data ?? []) as {
      counselor_id: string;
      display_name: string;
      profile_role?: string | null;
    }[]) {
      names[c.counselor_id] = c.display_name;
      if (c.profile_role) roles[c.counselor_id] = c.profile_role;
      contacts.push({
        counselorId: c.counselor_id,
        profileId: '',
        name: c.display_name,
        role: c.profile_role ?? 'counselor',
        specialty: specialties[c.counselor_id] ?? null,
      });
    }
  }

  contacts.sort((a, b) => a.name.localeCompare(b.name));
  const head = contacts.find((c) => c.counselorId === null && c.role === 'guidance_head');

  return {
    names,
    specialties,
    roles,
    profiles,
    contacts,
    headName: head?.name ?? null,
    headProfileId: head?.profileId || null,
  };
}
