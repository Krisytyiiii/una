-- 00082_notification_payload: give transactional notifications a structured,
-- non-clinical detail line (QA item 1.2 / QA-02 / QA-23).
--
-- 00063 correctly stopped copying clinical prose into `body`, but that left
-- inbox rows with a title and no context. `payload` (00020) was never used.
-- This migration makes it the only place structured context may live:
--
--   { "alias": "Client-4875",
--     "from": "2026-11-25T02:00:00Z",
--     "to":   "2026-11-26T09:00:00Z",
--     "when": "2026-11-26T09:00:00Z",
--     "urgent": false }
--
-- Only those five keys are allowed. Concern text, referral reasons, note text,
-- PSS-10 answers/scores, feedback comments and chat bodies have no key and are
-- therefore rejected by the constraint below, not merely discouraged.
--
-- Old rows keep a NULL payload and render a neutral "No details recorded"
-- line on the client rather than invented content. Nothing is backfilled.
--
-- All statements are idempotent.

alter table public.notifications
  drop constraint if exists notifications_payload_safe;

alter table public.notifications
  add constraint notifications_payload_safe check (
    payload is null
    or (
      jsonb_typeof(payload) = 'object'
      -- Exact key allowlist: anything else (concern, reason, note, score…)
      -- makes the row unwritable.
      and payload - array['alias', 'from', 'to', 'when', 'urgent'] = '{}'::jsonb
      and (not payload ? 'alias' or jsonb_typeof(payload->'alias') = 'string')
      and (not payload ? 'from' or jsonb_typeof(payload->'from') = 'string')
      and (not payload ? 'to' or jsonb_typeof(payload->'to') = 'string')
      and (not payload ? 'when' or jsonb_typeof(payload->'when') = 'string')
      and (not payload ? 'urgent' or jsonb_typeof(payload->'urgent') = 'boolean')
      and (not payload ? 'alias' or char_length(payload->>'alias') <= 120)
    )
  );

-- ── existing rows ───────────────────────────────────────────────────────────
-- Escalations created before this migration already carry a deterministic
-- dedupe key (`referral:<id>:escalated`), so mark them urgent without guessing
-- from prose. Nothing else is backfilled.
update public.notifications
   set payload = '{"urgent": true}'::jsonb
 where type = 'referral'
   and payload is null
   and dedupe_key like '%:escalated';

-- ── fan-outs write the structured detail ───────────────────────────────────
-- New booking: alias + requested time; never the student's concern.
create or replace function public.notify_heads_on_appointment()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  actor_role text;
  alias text;
begin
  select p.role into actor_role
  from public.profiles p
  where p.id = auth.uid();

  if actor_role in ('counselor', 'guidance_head', 'faculty', 'guidance_personnel', 'admin') then
    return NEW;
  end if;

  select s.anonymous_alias into alias
  from public.students s
  where s.id = NEW.student_id;

  insert into public.notifications
    (profile_id, type, title, body, link, dedupe_key, is_action_required,
     ref_type, ref_id, payload)
  select distinct targets.pid,
         'appointment',
         'New session request',
         null,
         '/appointments',
         'appt:' || NEW.id::text || ':' || NEW.status,
         true,
         'appointment',
         NEW.id,
         jsonb_strip_nulls(jsonb_build_object(
           'alias', alias,
           'when', NEW.scheduled_at,
           'urgent', false
         ))
  from (
    select c.profile_id as pid
    from public.counselors c
    join public.profiles pr on pr.id = c.profile_id and pr.is_active = true
    where c.id = NEW.counselor_id
    union
    select p.id
    from public.profiles p
    where p.role = 'guidance_head' and p.is_active = true
  ) as targets
  where targets.pid is not null
  on conflict (profile_id, dedupe_key) do nothing;
  return NEW;
end;
$$;

-- Student-originated status/schedule changes: alias + from → to. The staff UI
-- writes its own payload through /api/staff/notify, because this trigger
-- deliberately returns early for staff actors.
create or replace function public.notify_staff_on_appointment_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  actor_role text;
  title text;
  tone text;
  alias text;
begin
  if NEW.status is not distinct from OLD.status
     and NEW.scheduled_at is not distinct from OLD.scheduled_at then
    return NEW;
  end if;

  if NEW.status is distinct from OLD.status and NEW.status <> 'pending' then
    update public.notifications
       set is_read = true,
           read_at = coalesce(read_at, now()),
           resolved_at = coalesce(resolved_at, now()),
           is_action_required = false
     where ref_type = 'appointment'
       and ref_id = NEW.id
       and is_action_required = true;
  end if;

  select p.role into actor_role
  from public.profiles p
  where p.id = auth.uid();

  if actor_role in ('counselor', 'guidance_head', 'faculty', 'guidance_personnel', 'admin') then
    return NEW;
  end if;

  if NEW.status is distinct from OLD.status and NEW.status = 'cancelled' then
    title := 'Session cancelled';
    tone := 'error';
  elsif NEW.scheduled_at is distinct from OLD.scheduled_at then
    title := 'Session rescheduled';
    tone := 'info';
  else
    title := 'Session ' || NEW.status;
    tone := 'info';
  end if;

  select s.anonymous_alias into alias
  from public.students s
  where s.id = NEW.student_id;

  insert into public.notifications
    (profile_id, type, title, body, link, dedupe_key, tone, ref_type, ref_id, payload)
  select distinct targets.pid,
         'appointment',
         title,
         null,
         '/appointments',
         'appt:' || NEW.id::text || ':' || NEW.status,
         tone,
         'appointment',
         NEW.id,
         jsonb_strip_nulls(jsonb_build_object(
           'alias', alias,
           'from', case
                     when NEW.scheduled_at is distinct from OLD.scheduled_at
                     then OLD.scheduled_at
                     else null
                   end,
           'to', NEW.scheduled_at,
           'when', NEW.scheduled_at,
           'urgent', false
         ))
  from (
    select c.profile_id as pid
    from public.counselors c
    join public.profiles pr on pr.id = c.profile_id and pr.is_active = true
    where c.id = NEW.counselor_id
    union
    select p.id
    from public.profiles p
    where p.role = 'guidance_head' and p.is_active = true
  ) as targets
  where targets.pid is not null
  on conflict (profile_id, dedupe_key) do nothing;
  return NEW;
end;
$$;
