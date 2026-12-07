-- 00106_staff_student_identity: resolve a real student name on staff case
-- surfaces (booking/session appointments and referrals).
--
-- 00069 deliberately kept routine staff alias-only and forced identity through
-- break-glass. The office now needs the real name on the sessions, appointments
-- and referrals boards, so this adds a narrowly scoped resolver instead of
-- reopening `students`/`profiles` RLS:
--
--   * guidance_head/admin: any student (oversight);
--   * counselor/faculty/guidance_personnel: only a student they already reach
--     through `can_access_student` (assigned session/referral/chat, or a
--     referral they filed).
--
-- It returns name + alias + profile only — no email, contact number, PSS-10 or
-- note content. Calls stay auditable through normal access logs; this is a
-- routine caseload view, not a break-glass reveal, so no `break_glass_logs`
-- row is written.
--
-- Idempotent: create-or-replace.

create or replace function public.get_student_identities(ids uuid[])
returns table (
  id uuid,
  full_name text,
  anonymous_alias text,
  profile_id uuid
)
language sql
stable
security definer
set search_path = public
as $$
  select
    s.id,
    coalesce(nullif(btrim(p.full_name), ''), s.anonymous_alias, 'Student') as full_name,
    s.anonymous_alias,
    s.profile_id
  from public.students s
  join public.profiles p on p.id = s.profile_id
  where s.id = any(ids)
    and (
      public.current_user_role() in ('guidance_head', 'admin')
      or (
        public.current_user_role() in ('counselor', 'faculty', 'guidance_personnel')
        and public.can_access_student(s.id)
      )
    );
$$;

revoke all on function public.get_student_identities(uuid[]) from public;
grant execute on function public.get_student_identities(uuid[]) to authenticated;

-- Referral creation/print also carry the real name now. The return shape grows,
-- so drop-and-recreate (create-or-replace cannot change OUT columns).
drop function if exists public.lookup_student_for_referral(text);
create function public.lookup_student_for_referral(p_student_no text)
returns table (
  id uuid,
  full_name text,
  anonymous_alias text,
  student_no text,
  program text,
  year_level text
)
language sql
stable
security definer
set search_path = public
as $$
  select
    s.id,
    coalesce(nullif(btrim(p.full_name), ''), s.anonymous_alias, 'Student') as full_name,
    s.anonymous_alias,
    s.student_no,
    s.program,
    s.year_level
  from public.students s
  join public.profiles p on p.id = s.profile_id
  where public.current_user_role() in ('faculty', 'guidance_personnel', 'guidance_head', 'admin')
    and btrim(coalesce(p_student_no, '')) <> ''
    and lower(s.student_no) = lower(btrim(p_student_no))
  limit 1;
$$;

revoke all on function public.lookup_student_for_referral(text) from public;
grant execute on function public.lookup_student_for_referral(text) to authenticated;

drop function if exists public.get_referral_student(uuid);
create function public.get_referral_student(p_referral_id uuid)
returns table (
  student_id uuid,
  full_name text,
  student_no text,
  anonymous_alias text,
  program text,
  year_level text
)
language sql
stable
security definer
set search_path = public
as $$
  select
    s.id,
    coalesce(nullif(btrim(p.full_name), ''), s.anonymous_alias, 'Student') as full_name,
    s.student_no,
    s.anonymous_alias,
    s.program,
    s.year_level
  from public.referrals r
  join public.students s on s.id = r.student_id
  join public.profiles p on p.id = s.profile_id
  where r.id = p_referral_id
    and (
      public.current_user_role() in ('guidance_head', 'admin')
      or exists (
        select 1 from public.faculty_members f
        where f.id = r.referring_faculty_id and f.profile_id = (select auth.uid())
      )
      or exists (
        select 1 from public.guidance_personnel g
        where g.id = r.referring_personnel_id and g.profile_id = (select auth.uid())
      )
      or exists (
        select 1 from public.counselors c
        where c.id = r.assigned_counselor_id and c.profile_id = (select auth.uid())
      )
    );
$$;

revoke all on function public.get_referral_student(uuid) from public;
grant execute on function public.get_referral_student(uuid) to authenticated;
