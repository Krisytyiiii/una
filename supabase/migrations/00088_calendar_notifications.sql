-- 00088_calendar_notifications: schedule changes land on the Session
-- calendar, not only on the Appointments queue (QA item 2.1 / QA-08).
--
-- The calendar is the confirmed-session schedule. A pending request or a
-- just-assigned hand-off is still a queue event, so those keep the
-- Appointments board link and the existing per-status dedupe key. The moment
-- a session becomes part of the calendar it becomes a calendar event:
--
--   * INSERT with status = 'confirmed'      -> Session scheduled
--     (referral confirmation, documented follow-up)
--   * UPDATE -> 'confirmed'                 -> Session scheduled
--     (a request or assignment reaches the calendar)
--   * UPDATE confirmed with a new time      -> Session rescheduled
--   * UPDATE confirmed -> cancelled         -> Session cancelled
--
-- Copy is deterministic and non-clinical. Cancellation states the actor's
-- side (student / staff) and never the student's concern or reason:
--
--   Session scheduled / Follow-up session scheduled
--   Session rescheduled / Follow-up session rescheduled   (payload from -> to)
--   Session cancelled by the student / Session cancelled by staff
--
-- Dedupe keys are per event, so a retried write (trigger replay, double-click,
-- service retry) collapses per recipient:
--
--   appt:<id>:scheduled                       (also the insert path)
--   appt:<id>:rescheduled:<new epoch>
--   appt:<id>:cancelled
--
-- The update trigger no longer skips staff actors for calendar events:
-- previously the page that performed a confirm/reschedule fanned out itself,
-- which made the calendar row impossible to produce from SQL. The web client
-- now stays quiet for those same events (appointments, referrals, follow-up
-- notes), so this trigger is the single writer and rows cannot double up.
--
-- A cancelled session leaves the calendar (the calendar queries confirmed
-- rows only), so its notification opens the board row that still lists it
-- and shows the cancellation. Scheduled/rescheduled open
-- `/sessions?appointment=<id>`.
--
-- Pending/assigned moves between students and the office keep the existing
-- board-scoped behaviour below, including marking the pending request no
-- longer action-required once it leaves `pending`.
--
-- All statements are idempotent. If an earlier copy of this file was already
-- applied, re-run it: `create or replace function` swaps the fixed bodies in
-- place (the first release declared a `dedupe_key` variable, which made
-- `on conflict (profile_id, dedupe_key)` ambiguous at runtime).

-- ── INSERT: a confirmed row is already on the calendar ─────────────────────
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
  select s.anonymous_alias into alias
  from public.students s
  where s.id = NEW.student_id;

  -- Confirmed on insert: referral confirmation and documented follow-ups.
  -- Check this before the actor gate: the counselor who mints the session
  -- still needs the calendar entry, and heads need the oversight row.
  if NEW.status = 'confirmed' then
    insert into public.notifications
      (profile_id, type, title, link, dedupe_key, tone,
       ref_type, ref_id, payload)
    select distinct targets.pid,
           'appointment',
           case when NEW.is_follow_up
                then 'Follow-up session scheduled'
                else 'Session scheduled'
           end,
           '/sessions?appointment=' || NEW.id::text,
           'appt:' || NEW.id::text || ':scheduled',
           'success',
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
  end if;

  -- Only a pending request is a queue event.
  if NEW.status <> 'pending' then
    return NEW;
  end if;

  select p.role into actor_role
  from public.profiles p
  where p.id = auth.uid();

  -- Staff-created rows are fanned out by the client that already knows the
  -- richer queue context; the trigger only covers student-created bookings.
  if actor_role in ('counselor', 'guidance_head', 'faculty', 'guidance_personnel', 'admin') then
    return NEW;
  end if;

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

-- ── UPDATE: confirmation, reschedule and cancellation of a calendar row ─────
create or replace function public.notify_staff_on_appointment_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  actor_role text;
  alias text;
  event_kind text;
  title text;
  tone text;
  -- Not `dedupe_key`: plpgsql would make `on conflict (profile_id,
  -- dedupe_key)` ambiguous with the notifications column of the same name.
  v_dedupe_key text;
  payload jsonb;
begin
  if NEW.status is not distinct from OLD.status
     and NEW.scheduled_at is not distinct from OLD.scheduled_at then
    return NEW;
  end if;

  -- A pending request stops being action-required once it leaves pending.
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

  select s.anonymous_alias into alias
  from public.students s
  where s.id = NEW.student_id;

  -- Classify the change against the calendar, not the queue. A move from
  -- assigned -> confirmed is "scheduled" even if the counselor also sets the
  -- final time in the same update: it was never on the calendar before.
  if OLD.status = 'confirmed' and NEW.status = 'cancelled' then
    event_kind := 'cancelled';
  elsif OLD.status is distinct from 'confirmed' and NEW.status = 'confirmed' then
    event_kind := 'scheduled';
  elsif OLD.status = 'confirmed' and NEW.status = 'confirmed'
        and NEW.scheduled_at is distinct from OLD.scheduled_at then
    event_kind := 'rescheduled';
  else
    event_kind := null;
  end if;

  -- Not a calendar event: keep the queue/board fan-out for student-driven
  -- pending/assigned changes. Staff actions were already fanned out by the
  -- page that performed them, so the trigger stays quiet to avoid doubles.
  if event_kind is null then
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

    insert into public.notifications
      (profile_id, type, title, link, dedupe_key, tone, ref_type, ref_id, payload)
    select distinct targets.pid,
           'appointment',
           title,
           '/appointments#focus-' || NEW.id::text,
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
  end if;

  -- Calendar-scoped copy. Titles carry only the change and (for a cancel) the
  -- actor's side; payload carries alias + instants. Never the student's reason.
  if event_kind = 'cancelled' then
    title := case when NEW.is_follow_up
                  then 'Follow-up session cancelled'
                  else 'Session cancelled'
             end
             || case
                  when actor_role = 'student' then ' by the student'
                  else ' by staff'
                end;
    tone := 'error';
    v_dedupe_key := 'appt:' || NEW.id::text || ':cancelled';
    payload := jsonb_strip_nulls(jsonb_build_object(
      'alias', alias,
      'when', NEW.scheduled_at,
      'urgent', false
    ));
  elsif event_kind = 'scheduled' then
    title := case when NEW.is_follow_up
                  then 'Follow-up session scheduled'
                  else 'Session scheduled'
             end;
    tone := 'success';
    v_dedupe_key := 'appt:' || NEW.id::text || ':scheduled';
    payload := jsonb_strip_nulls(jsonb_build_object(
      'alias', alias,
      'when', NEW.scheduled_at,
      'urgent', false
    ));
  else
    title := case when NEW.is_follow_up
                  then 'Follow-up session rescheduled'
                  else 'Session rescheduled'
             end;
    tone := 'info';
    -- Include the target instant so a retry dedupes, while a later move to a
    -- different time is a genuinely new event.
    v_dedupe_key := 'appt:' || NEW.id::text || ':rescheduled:'
                  || extract(epoch from NEW.scheduled_at)::bigint::text;
    payload := jsonb_strip_nulls(jsonb_build_object(
      'alias', alias,
      'from', OLD.scheduled_at,
      'to', NEW.scheduled_at,
      'when', NEW.scheduled_at,
      'urgent', false
    ));
  end if;

  insert into public.notifications
    (profile_id, type, title, link, dedupe_key, tone,
     ref_type, ref_id, payload)
  select distinct targets.pid,
         'appointment',
         title,
         case
           -- A cancelled session is gone from the confirmed-only calendar;
           -- the board still lists it, so open the row that names the actor.
           when event_kind = 'cancelled'
             then '/appointments#focus-' || NEW.id::text
           else '/sessions?appointment=' || NEW.id::text
         end,
         v_dedupe_key,
         tone,
         'appointment',
         NEW.id,
         payload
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
