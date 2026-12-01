-- 00084_chat_notification_alias: name the sender in student chat notices.
--
-- 00073 stored a generic "New message" row with no alias, so the inbox and the
-- bell could only render "You have a new chat message." The anonymous alias is
-- not clinical content (it is the same label shown on every staff board), and
-- 00082 already allows it under `payload.alias`. Message text still has no key
-- and is never copied here — the description stays "Client-XXXX sent you a
-- message."
--
-- Only student-sender rows are affected; counselor replies keep fanning out
-- from the web client with the counselor's own name in the title.
--
-- Idempotent: create or replace + trigger re-creation below.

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
    '/chat',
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
