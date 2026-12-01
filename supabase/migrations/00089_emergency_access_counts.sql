-- 00089_emergency_access_counts: counselor "Emergency access" badge.
--
-- 00081 deliberately gated `emergency_unresolved` to head/admin: a
-- counselor's own logged access is not a review queue, so it must not feed
-- the head's Security badge. But a counselor still needs a counter on
-- /emergency: while a break-glass grant is live they are blocked on the head
-- review, and once it is reviewed the identity becomes revealable.
--
-- Two new counters, scoped to the caller:
--
--   emergency_active           own unexpired break-glass logs (counselor)
--   emergency_awaiting_review  the subset still waiting on head review
--
-- The function stays SECURITY INVOKER and RLS already limits
-- break_glass_logs to the accessor (or head/admin), so these subqueries can
-- only ever see the caller's own rows. The explicit role gate keeps a head's
-- own access from double-badging the header profile menu. Idempotent.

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
    -- Counselor: own live grant (default 30 minutes). Clears on expiry, never
    -- on page open, so it can't hide an active break-glass window.
    'emergency_active', (
      select count(*)
      from public.break_glass_logs b
      where b.accessor_profile_id = (select uid from me)
        and b.expires_at > now()
        and (select role from my_role) = 'counselor'
    ),
    -- Urgency: the head hasn't reviewed it yet, so Reveal is still locked.
    'emergency_awaiting_review', (
      select count(*)
      from public.break_glass_logs b
      where b.accessor_profile_id = (select uid from me)
        and b.expires_at > now()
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
