-- 00099_sidebar_chat_conversations: the Chat badge counts people, not messages.
--
-- 00090's `chat_unread` counted every unread `chat` notification row, and the
-- triggers write one row per message — so ten messages from one student read
-- as a badge of 10. The badge (and the sidebar's "Needs attention" card) is a
-- "who is waiting on me" queue, so it now counts distinct conversations:
-- the thread id or DM counterpart encoded in the row's link by 00086.
--
-- Unresolvable links (a legacy bare `/chat`) fall back to the row id so they
-- cannot silently collapse into one anonymous conversation. 00087 already
-- backfilled historical rows, so this is a safety net only.
--
-- Shape is unchanged: `chat_unread` stays a number, so TypeScript callers and
-- `use-sidebar-counts.ts` need no change. SECURITY INVOKER + RLS as before.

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
    -- Distinct conversations waiting on the caller: `/chat?thread=<id>` (a
    -- student thread) or `/chat?dm=<profile id>` (a staff DM), never one per
    -- message. Matches the tab-title count in realtime-provider.tsx.
    'chat_unread', (
      select count(distinct coalesce(
        nullif(substring(n.link from 'thread=([^&]+)'), ''),
        nullif(substring(n.link from 'dm=([^&]+)'), ''),
        n.id::text
      ))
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
