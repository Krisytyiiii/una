-- 00096_identity_sharing: the student decides, per booking and per chat,
-- whether the counterpart sees their alias or their real identity.
--
-- MODEL
--   * `appointments.share_identity` — set when the student books (mobile
--     "Reveal my identity to my counselor" toggle, default off). Only the
--     session's assigned counselor (or the guidance head) may resolve it.
--   * `chat_threads.share_identity` — set from the chat banner toggle. Only
--     the thread's counselor (or the head, who participates in every student
--     thread per 00092) may resolve it.
--   * Default false = alias only. This is deliberately a NEW column instead
--     of reusing `is_anonymous` (00007/00020): those legacy rows have
--     is_anonymous = false by default, so treating that as consent would
--     retroactively expose identities the student never chose to share.
--
-- READS
--   `get_appointment_identity` / `get_thread_identity` are SECURITY DEFINER
--   resolvers gated on BOTH the share flag and the caller's relationship to
--   that exact appointment/thread. They return name/email/student number and
--   the directory fields, never PSS-10/note/chat content.
--
-- WRITES
--   `set_appointment_identity_shared` / `set_thread_identity_shared` only
--   touch the student's own row and only the one boolean. Both directions are
--   allowed (the student can hide again); a subsequent reveal is the
--   student's decision.
--
-- Idempotent: add-column-if-not-exists + create-or-replace.

alter table public.appointments
  add column if not exists share_identity boolean not null default false;

alter table public.chat_threads
  add column if not exists share_identity boolean not null default false;

-- ── Student-side toggles ────────────────────────────────────────────────────

create or replace function public.set_appointment_identity_shared(
  p_appointment_id uuid,
  p_shared boolean
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.appointments a
     set share_identity = coalesce(p_shared, false)
   where a.id = p_appointment_id
     and exists (
       select 1
         from public.students s
        where s.id = a.student_id
          and s.profile_id = auth.uid()
     );
  return found;
end;
$$;

create or replace function public.set_thread_identity_shared(
  p_thread_id uuid,
  p_shared boolean
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.chat_threads t
     set share_identity = coalesce(p_shared, false)
   where t.id = p_thread_id
     and exists (
       select 1
         from public.students s
        where s.id = t.student_id
          and s.profile_id = auth.uid()
     );
  return found;
end;
$$;

-- ── Counterpart-side resolvers ──────────────────────────────────────────────
-- One row at most; empty means "alias only" (not shared, expired relationship,
-- or the caller is not the counterpart on this context).

create or replace function public.get_appointment_identity(p_appointment_id uuid)
returns table (
  full_name text,
  email text,
  student_no text,
  program text,
  year_level text,
  college text,
  contact_no text
)
language sql
stable
security definer
set search_path = public
as $$
  select p.full_name,
         p.email,
         s.student_no,
         s.program,
         s.year_level,
         s.college,
         s.contact_no
    from public.appointments a
    join public.students s on s.id = a.student_id
    join public.profiles p on p.id = s.profile_id
   where a.id = p_appointment_id
     and a.share_identity = true
     and (
       exists (
         select 1
           from public.profiles viewer
          where viewer.id = auth.uid()
            and viewer.role = 'guidance_head'
       )
       or exists (
         select 1
           from public.counselors c
          where c.id = a.counselor_id
            and c.profile_id = auth.uid()
       )
     );
$$;

create or replace function public.get_thread_identity(p_thread_id uuid)
returns table (
  full_name text,
  email text,
  student_no text,
  program text,
  year_level text,
  college text,
  contact_no text
)
language sql
stable
security definer
set search_path = public
as $$
  select p.full_name,
         p.email,
         s.student_no,
         s.program,
         s.year_level,
         s.college,
         s.contact_no
    from public.chat_threads t
    join public.students s on s.id = t.student_id
    join public.profiles p on p.id = s.profile_id
   where t.id = p_thread_id
     and t.share_identity = true
     and (
       exists (
         select 1
           from public.profiles viewer
          where viewer.id = auth.uid()
            and viewer.role = 'guidance_head'
       )
       or exists (
         select 1
           from public.counselors c
          where c.id = t.counselor_id
            and c.profile_id = auth.uid()
       )
     );
$$;

-- Function access: signed-in users only. The functions themselves enforce
-- ownership (set_*) and counterpart scope (get_*), so a direct RPC by another
-- student or counselor returns zero rows / false.
revoke all on function public.set_appointment_identity_shared(uuid, boolean) from public;
revoke all on function public.set_thread_identity_shared(uuid, boolean) from public;
revoke all on function public.get_appointment_identity(uuid) from public;
revoke all on function public.get_thread_identity(uuid) from public;

grant execute on function public.set_appointment_identity_shared(uuid, boolean) to authenticated;
grant execute on function public.set_thread_identity_shared(uuid, boolean) to authenticated;
grant execute on function public.get_appointment_identity(uuid) to authenticated;
grant execute on function public.get_thread_identity(uuid) to authenticated;
