-- 00090_break_glass_revealed: decrement the counselor's Emergency badge once
-- the access is actually used.
--
-- 00089 counted every unexpired break-glass log, so a counselor kept a
-- permanent badge for the full 30-minute window even after the head reviewed
-- the log and the counselor revealed the identity — the work was done, but
-- the counter stayed up. A reveal is the end of the flow, so the row is now
-- stamped and drops out of the counters.
--
-- `revealed_at` is written by /api/staff/security/reveal (service role);
-- browser clients still cannot update break_glass_logs (append-only RLS).
-- The function stays SECURITY INVOKER and the counselor counters still only
-- see the caller's own rows via RLS. Idempotent.

alter table public.break_glass_logs
  add column if not exists revealed_at timestamptz;

-- Backfill rows revealed before this migration existed: /security already
-- wrote a `break_glass.reveal` audit row per view, keyed by break_glass_id.
-- Without this the stale badges from 00089 would linger until their window
-- closed (30 minutes) even though the reveal already happened.
update public.break_glass_logs b
set revealed_at = a.revealed_at
from (
  select
    (metadata->>'break_glass_id')::uuid as log_id,
    min(created_at) as revealed_at
  from public.audit_logs
  where action = 'break_glass.reveal'
    and metadata ? 'break_glass_id'
    and (metadata->>'break_glass_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  group by 1
) a
where b.id = a.log_id
  and b.revealed_at is null;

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
    'appointment_requests', (
      select count(*)
      from public.appointments a
      where (
        a.status = 'pending'
        and (select role from my_role) in ('guidance_head', 'guidance_personnel', 'admin')
      ) or (
        a.status in ('pending', 'assigned')
        and a.counselor_id in (select id from my_counselor)
      )
    ),
    'unassigned_requests', (
      select count(*)
      from public.appointments a
      where a.counselor_id is null
        and a.status in ('pending', 'assigned', 'confirmed')
        and (select role from my_role) in ('guidance_head', 'guidance_personnel', 'admin')
    ),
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
    'referrals_escalated', (
      select count(*)
      from public.referrals r
      where r.status = 'escalated'
        and (
          (select role from my_role) in ('guidance_head', 'guidance_personnel')
          or r.assigned_counselor_id in (select id from my_counselor)
        )
    ),
    'emergency_unresolved', (
      select count(*)
      from public.break_glass_logs b
      where b.reviewed_at is null
        and (select role from my_role) in ('guidance_head', 'admin')
    ),
    -- Counselor: own live grant that still needs an action. A reveal ends the
    -- flow, so the badge decrements immediately instead of lingering until
    -- the window expires (00090). The reveal gate already requires head
    -- review, so an unreviewed grant keeps counting here until then.
    'emergency_active', (
      select count(*)
      from public.break_glass_logs b
      where b.accessor_profile_id = (select uid from me)
        and b.expires_at > now()
        and b.revealed_at is null
        and (select role from my_role) = 'counselor'
    ),
    -- Urgency: still waiting on the head, so Reveal is locked.
    'emergency_awaiting_review', (
      select count(*)
      from public.break_glass_logs b
      where b.accessor_profile_id = (select uid from me)
        and b.expires_at > now()
        and b.revealed_at is null
        and b.reviewed_at is null
        and (select role from my_role) = 'counselor'
    ),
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
