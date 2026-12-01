import type { AppointmentRow } from '@dorsu/shared-types';
import {
  isActiveBookingStatus,
  listStudentAppointments,
} from '@dorsu/shared-services';
import { getSupabase } from '@/lib/supabase/client';

/**
 * A student may hold one live booking at a time (pending / assigned /
 * confirmed). The server re-checks this in `bookAppointment`; these helpers
 * only decide whether the booking UI is offered.
 */
export function isActiveBooking(row: Pick<AppointmentRow, 'status'>): boolean {
  return isActiveBookingStatus(row.status);
}

/**
 * The signed-in student's live booking, if any.
 *
 * Deliberately time-agnostic: a confirmed session whose time has passed but
 * was never closed still blocks a second booking until it is completed or
 * cancelled — otherwise a stale row would quietly allow duplicates.
 */
export async function fetchActiveBooking(): Promise<AppointmentRow | null> {
  const supabase = getSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  const { data: student } = await supabase
    .from('students')
    .select('id')
    .eq('profile_id', user.id)
    .maybeSingle();
  if (!student) return null;

  const rows = (await listStudentAppointments(supabase, student.id)) as AppointmentRow[];
  return (rows ?? []).find(isActiveBooking) ?? null;
}
