-- 00098_notification_phrases: every push carries a sentence, not a bare title.
--
-- Most trigger-written notification rows store only a title (`New message`,
-- `Session scheduled`, reminders, referrals), so the OS push displayed as a
-- headline with nothing under it. This redefines the 00097 dispatcher so the
-- push body is always a phrase:
--
--   * announcement/system rows may carry their own body when it is non-empty
--     (the same rows the mobile inbox is allowed to print verbatim);
--   * every other type gets one generic sentence, mirroring
--     apps/mobile/lib/notification-copy.ts so push and inbox read the same.
--
-- PRIVACY: no new data is read. The fallback copy is static, and chat,
-- appointment, referral, reminder and assessment bodies are never forwarded —
-- only their generic phrase is.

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
        'body', case
          -- Broadcast/office copy may show its own body (matches the inbox).
          when m.type in ('announcement', 'system')
               and nullif(btrim(m.body), '') is not null
            then btrim(m.body)
          when m.type in ('chat', 'message')
            then 'You have a new message from the Guidance Office.'
          when m.type = 'appointment'
            then 'Your session details were updated.'
          when m.type = 'announcement'
            then 'A new announcement is available.'
          when m.type = 'followup'
            then 'A follow-up session needs your attention.'
          when m.type = 'referral'
            then 'A referral update needs your attention.'
          when m.type = 'assessment'
            then 'Open Chekie to see your latest check-in update.'
          else 'Open Chekie to see the latest update.'
        end,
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
