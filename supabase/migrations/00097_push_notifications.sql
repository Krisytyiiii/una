-- 00097_push_notifications: deliver student notifications to the phone.
--
-- Existing triggers already write every booking/appointment/chat/referral/
-- reminder event into `notifications`, and the mobile app reacts to those rows
-- through realtime while it is open. This migration closes the "app is closed"
-- gap:
--
--   1. `device_tokens` gets a UNIQUE(push_token) index so one device row can be
--      reassigned to whoever is signed in.
--   2. `register_device_token` / `unregister_device_token` are SECURITY DEFINER
--      RPCs: a student may only register a token for themselves, but a token
--      left behind by a previous account on the same phone is reassigned.
--   3. `dispatch_push_notifications()` runs every minute with pg_cron. It claims
--      at most 100 undelivered (notification, token) pairs in
--      `notification_deliveries`, then POSTs them to Expo's push API with
--      pg_net. The ledger insert is the exactly-once boundary, matching the
--      contract documented in `notification-service.ts` and migration 00021.
--
-- PRIVACY: the payload is built only from the in-app notification row. Chat
-- rows have no body, appointment copy is generic, and `data` carries IDs plus
-- the deep link only — never names, aliases, notes, or PSS-10 content.

create extension if not exists pg_net;
create extension if not exists pg_cron;

-- ── one row per physical device token ───────────────────────────────────────
-- Collapse historical duplicates first (keep the most recently active row).
delete from public.device_tokens a
using public.device_tokens b
where a.push_token = b.push_token
  and (
    a.last_active_at < b.last_active_at
    or (a.last_active_at = b.last_active_at and a.id < b.id)
  );

create unique index if not exists device_tokens_push_token_unique
  on public.device_tokens (push_token);

-- ── registration RPCs ───────────────────────────────────────────────────────
create or replace function public.register_device_token(
  p_token text,
  p_platform text,
  p_label text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;
  if p_token is null or length(trim(p_token)) < 10 then
    raise exception 'Invalid push token';
  end if;
  if p_platform is null or p_platform not in ('ios', 'android', 'web') then
    raise exception 'Invalid platform';
  end if;

  -- A phone that switches accounts must not keep pushing to the old student.
  delete from public.device_tokens
   where push_token = p_token
     and profile_id <> uid;

  insert into public.device_tokens
    (profile_id, platform, push_token, device_label, last_active_at)
  values
    (uid, p_platform, p_token, nullif(trim(p_label), ''), now())
  on conflict (push_token) do update
    set profile_id = excluded.profile_id,
        platform = excluded.platform,
        device_label = excluded.device_label,
        last_active_at = now();
end;
$$;

create or replace function public.unregister_device_token(p_token text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'Not authenticated';
  end if;
  delete from public.device_tokens
   where push_token = p_token
     and profile_id = uid;
end;
$$;

revoke all on function public.register_device_token(text, text, text) from public, anon;
revoke all on function public.unregister_device_token(text) from public, anon;
grant execute on function public.register_device_token(text, text, text) to authenticated;
grant execute on function public.unregister_device_token(text) to authenticated;

-- ── dispatcher: notifications -> Expo push API ──────────────────────────────
create or replace function public.dispatch_push_notifications()
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  request_id bigint;
begin
  with candidates as (
    select n.id,
           n.type,
           n.title,
           n.body,
           n.link,
           dt.push_token
      from public.notifications n
      join public.device_tokens dt on dt.profile_id = n.profile_id
     where n.created_at > now() - interval '30 minutes'
       and n.is_read = false
       and not exists (
         select 1
           from public.notification_deliveries d
          where d.notification_id = n.id
            and d.push_token = dt.push_token
       )
     order by n.created_at asc
     limit 100
  ),
  claimed as (
    insert into public.notification_deliveries (notification_id, push_token, status)
    select id, push_token, 'queued'
      from candidates
    on conflict (notification_id, push_token) do nothing
    returning notification_id, push_token
  ),
  messages as (
    select c.id, c.type, c.title, c.body, c.link, c.push_token
      from candidates c
      join claimed cl
        on cl.notification_id = c.id
       and cl.push_token = c.push_token
  )
  select net.http_post(
    url := 'https://exp.host/--/api/v2/push/send',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Accept', 'application/json'
    ),
    body := jsonb_agg(
      jsonb_build_object(
        'to', m.push_token,
        'title', coalesce(m.title, 'Chekie'),
        'body', coalesce(
          m.body,
          case m.type
            when 'chat' then 'You have a new message from the Guidance Office.'
            when 'appointment' then 'Your session details were updated.'
            when 'announcement' then 'A new announcement is available.'
            when 'followup' then 'A follow-up session needs your attention.'
            else 'Open Chekie to see the latest update.'
          end
        ),
        'sound', 'default',
        'priority', 'high',
        -- Android: uses the "General" channel created by the mobile app.
        'channelId', 'default',
        'data', jsonb_build_object(
          'notificationId', m.id,
          'link', coalesce(m.link, '/notifications'),
          'type', m.type
        )
      )
    ),
    timeout_milliseconds := 5000
  )
  into request_id
  from messages m
  having count(*) > 0;

  return request_id;
end;
$$;

revoke all on function public.dispatch_push_notifications() from public, anon, authenticated;

-- pg_cron already runs session reminders (00065); reuse the same scheduler.
do $$
begin
  if exists (select 1 from cron.job where jobname = 'chekie-push-dispatch') then
    perform cron.unschedule('chekie-push-dispatch');
  end if;
  perform cron.schedule(
    'chekie-push-dispatch',
    '* * * * *',
    $cron$select public.dispatch_push_notifications();$cron$
  );
end $$;
