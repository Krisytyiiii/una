-- 00081_sidebar_counts_v2: complete the sidebar counters for QA item 1.1.
--
-- 00063 exposed eight counters but the sidebar only rendered six of them, and
-- the Session calendar had no counter at all. This migration adds the three
-- missing signals and the two urgency flags the badge needs:
--
--   sessions_upcoming      confirmed sessions in the next 7 days
--   referrals_escalated    escalated referrals the caller may triage
--   emergency_unresolved   unreviewed break-glass logs (head/admin only)
--
-- `unassigned_requests` and `informational_unread` already existed; the UI
-- now surfaces them instead of discarding them.
--
-- The function stays SECURITY INVOKER so every subquery is still filtered by
-- the caller's RLS: counselors see their own queue, heads see the office.
-- All statements are idempotent.

create or replace function public.sidebar_counts()
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  with me as (
    select auth.uid() as uid
  ),
  my_role as (
    select p.role
    from public.profiles p
    where p.id = (select uid from me)
  ),
  my_counselor as (
    select c.id
    from public.counselors c
    where c.profile_id = (select uid from me)
  )
  select jsonb_build_object(
    -- Action-required: a request waiting for assignment (head) or a session
    -- waiting for confirmation (counselor). Disappears when the status moves,
    -- never when the page is opened.
    'appointment_requests', (
      select count(*)
      from public.appointments a
      where (
        -- Head: waiting for assign/reject. Assignment lowers the count.
        a.status = 'pending'
        and (select role from my_role) in ('guidance_head', 'guidance_personnel', 'admin')
      ) or (
        -- Counselor: a request for them, or a session waiting for confirmation.
        a.status in ('pending', 'assigned')
        and a.counselor_id in (select id from my_counselor)
      )
    ),
    -- Head-only shared queue: students waiting for any counselor.
    'unassigned_requests', (
      select count(*)
      from public.appointments a
      where a.counselor_id is null
        and a.status in ('pending', 'assigned', 'confirmed')
        and (select role from my_role) in ('guidance_head', 'guidance_personnel', 'admin')
    ),
    -- Session calendar: confirmed sessions in the next seven days.
    'sessions_upcoming', (
      select count(*)
      from public.appointments a
      where a.status = 'confirmed'
        and a.scheduled_at >= now()
        and a.scheduled_at < now() + interval '7 days'
        and (
          (select role from my_role) in ('guidance_head', 'guidance_personnel', 'admin')
          or a.counselor_id in (select id from my_counselor)
        )
    ),
    -- Head: pending triage. Counselor: assigned and awaiting their confirm.
    'referrals_to_triage', (
      select count(*)
      from public.referrals r
      where (
        (select role from my_role) in ('guidance_head', 'guidance_personnel')
        and r.status in ('pending', 'escalated')
      ) or (
        r.status in ('assigned', 'acknowledged', 'in_progress')
        and r.assigned_counselor_id in (select id from my_counselor)
      )
    ),
    -- Urgency: an escalated referral must turn the Referrals badge red.
    'referrals_escalated', (
      select count(*)
      from public.referrals r
      where r.status = 'escalated'
        and (
          (select role from my_role) in ('guidance_head', 'guidance_personnel')
          or r.assigned_counselor_id in (select id from my_counselor)
        )
    ),
    -- Urgency: an unreviewed emergency access. RLS already restricts the
    -- table to the accessor and heads/admin; the role gate stops a counselor
    -- from getting an emergency badge for their own logged access.
    'emergency_unresolved', (
      select count(*)
      from public.break_glass_logs b
      where b.reviewed_at is null
        and (select role from my_role) in ('guidance_head', 'admin')
    ),
    -- Informational sections keep using the per-user notification feed.
    'chat_unread', (
      select count(*)
      from public.notifications n
      where n.profile_id = (select uid from me)
        and n.type = 'chat'
        and n.is_read = false
    ),
    'announcements_unread', (
      select count(*)
      from public.notifications n
      where n.profile_id = (select uid from me)
        and n.is_read = false
        and n.link like '/announcements%'
    ),
    'feedback_unread', (
      select count(*)
      from public.notifications n
      where n.profile_id = (select uid from me)
        and n.is_read = false
        and n.link like '/feedback%'
    ),
    'security_unread', (
      select count(*)
      from public.notifications n
      where n.profile_id = (select uid from me)
        and n.is_read = false
        and n.link like '/security%'
    ),
    'informational_unread', (
      select count(*)
      from public.notifications n
      where n.profile_id = (select uid from me)
        and n.is_read = false
        and not n.is_action_required
    )
  );
$$;

grant execute on function public.sidebar_counts() to authenticated;

-- Emergency access is a new realtime source for the badge. Without this a
-- head keeps a stale counter until the next page load after an access is
-- logged or reviewed.
do $$
begin
  alter publication supabase_realtime add table public.break_glass_logs;
exception when duplicate_object then null;
end $$;
