-- 00086_notification_deep_links: every generated notification lands on the
-- exact record (QA item 1.9 / QA-04).
--
-- Before this migration the triggers wrote bare route links:
--   * chat     -> '/chat'            (no thread, so the reader had to hunt)
--   * feedback -> '/feedback'        (no row)
--   * session  -> '/appointments'    (no row)
-- The web client now understands `?thread=`, `?event=` and `?appointment=`,
-- and the appointment/referral/announcement boards already understand
-- `#focus-<id>`. This migration only rewrites trigger output; no columns or
-- policies change and no backfill is attempted (old rows keep working because
-- their links still resolve to the owning page).
--
-- Identifiers only — no clinical text is added to any link. Idempotent:
-- create or replace + trigger re-creation.

-- ── chat: land in the conversation, not the chat index ─────────────────────
create or replace function public.notify_on_student_chat_message()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  counselor_profile uuid;
  student_alias text;
begin
  select c.profile_id, s.anonymous_alias
    into counselor_profile, student_alias
    from public.chat_threads t
    join public.students s on s.id = t.student_id
    join public.counselors c on c.id = t.counselor_id
   where t.id = NEW.thread_id
     and s.profile_id = NEW.sender_profile_id;

  if counselor_profile is null or counselor_profile = NEW.sender_profile_id then
    return NEW;
  end if;

  insert into public.notifications (profile_id, type, title, link, dedupe_key, payload)
  values (
    counselor_profile,
    'chat',
    'New message',
    '/chat?thread=' || NEW.thread_id::text,
    'chat:' || NEW.id::text,
    jsonb_strip_nulls(jsonb_build_object('alias', student_alias))
  )
  on conflict (profile_id, dedupe_key) do nothing;

  return NEW;
end;
$$;

drop trigger if exists trg_notify_on_student_chat_message on public.chat_messages;
create trigger trg_notify_on_student_chat_message
  after insert on public.chat_messages
  for each row execute function public.notify_on_student_chat_message();

-- ── feedback: open the exact response ───────────────────────────────────────
create or replace function public.notify_staff_on_feedback()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.notifications
    (profile_id, type, title, body, link, ref_type, ref_id)
  select distinct targets.pid,
         'system',
         'New session feedback',
         null,
         '/feedback#focus-' || NEW.id::text,
         'feedback',
         NEW.id
  from (
    select c.profile_id as pid
    from public.appointments a
    join public.counselors c on c.id = a.counselor_id
    join public.profiles pr on pr.id = c.profile_id and pr.is_active = true
    where a.id = NEW.appointment_id
    union
    select p.id
    from public.profiles p
    where p.role = 'guidance_head' and p.is_active = true
  ) as targets
  where targets.pid is not null;
  return NEW;
end;
$$;

-- ── new booking: pending rows live on the appointments board ────────────────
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
         '/appointments#focus-' || NEW.id::text,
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

-- ── student-initiated changes: confirmed sessions open in the calendar ──────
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
         case
           -- A confirmed session is on the calendar; open that day and select
           -- it. Cancelled/other rows stay on the appointments board, where
           -- every status is still listed.
           when NEW.status = 'confirmed'
             then '/sessions?appointment=' || NEW.id::text
           else '/appointments#focus-' || NEW.id::text
         end,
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
