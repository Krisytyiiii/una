import type { DbClient } from "../platform";

/**
 * Identity the student chose to share for one booking or one chat thread
 * (00096). Fields mirror the counterpart resolver RPCs; all are optional in
 * practice (legacy rows may lack a student number, contact number, etc.).
 */
export type SharedIdentity = {
  full_name: string | null;
  email: string | null;
  student_no: string | null;
  program: string | null;
  year_level: string | null;
  college: string | null;
  contact_no: string | null;
};

/** Turn the RPC row (or absence) into a display-friendly identity. */
export function toSharedIdentity(
  row: SharedIdentity | null | undefined,
): SharedIdentity | null {
  if (!row) return null;
  const hasAny = [
    row.full_name,
    row.email,
    row.student_no,
    row.program,
    row.year_level,
    row.college,
    row.contact_no,
  ].some((v) => typeof v === "string" && v.trim() !== "");
  return hasAny ? row : null;
}

/**
 * Student toggle (mobile): reveal or hide identity for one appointment.
 * The RPC only updates the caller's own appointment, so a forged id is a
 * no-op. Returns false when nothing matched.
 */
export async function setAppointmentIdentityShared(
  db: DbClient,
  input: { appointmentId: string; shared: boolean },
): Promise<boolean> {
  const { data, error } = await db.rpc("set_appointment_identity_shared", {
    p_appointment_id: input.appointmentId,
    p_shared: input.shared,
  });
  if (error) throw error;
  return data === true;
}

/** Student toggle (mobile): reveal or hide identity for one chat thread. */
export async function setThreadIdentityShared(
  db: DbClient,
  input: { threadId: string; shared: boolean },
): Promise<boolean> {
  const { data, error } = await db.rpc("set_thread_identity_shared", {
    p_thread_id: input.threadId,
    p_shared: input.shared,
  });
  if (error) throw error;
  return data === true;
}

/**
 * Counterpart resolver (staff web): the identity behind one appointment.
 * Empty when the student did not share or the caller is not that session's
 * counselor/head — never infer the difference.
 */
export async function getAppointmentIdentity(
  db: DbClient,
  appointmentId: string,
): Promise<SharedIdentity | null> {
  const { data, error } = await db.rpc("get_appointment_identity", {
    p_appointment_id: appointmentId,
  });
  if (error) throw error;
  const rows = (data ?? []) as SharedIdentity[];
  return toSharedIdentity(rows[0]);
}

/** Counterpart resolver (staff web): the identity behind one chat thread. */
export async function getThreadIdentity(
  db: DbClient,
  threadId: string,
): Promise<SharedIdentity | null> {
  const { data, error } = await db.rpc("get_thread_identity", {
    p_thread_id: threadId,
  });
  if (error) throw error;
  const rows = (data ?? []) as SharedIdentity[];
  return toSharedIdentity(rows[0]);
}
