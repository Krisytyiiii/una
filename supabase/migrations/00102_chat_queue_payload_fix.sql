-- 00102_chat_queue_payload_fix: make the "talk to someone now" notifications
-- writable again.
--
-- 00101 inserted `{"requestId": ...}` into `notifications.payload`, but 00082
-- restricts that column to the five non-clinical keys
-- (alias/from/to/when/urgent). Every assignment therefore failed with
--   new row for relation "notifications" violates check constraint
--   "notifications_payload_safe"
-- which rolled back the whole `assign_next_chat()` transaction, so a student
-- clicking "Talk to someone now" got an error instead of a counselor.
--
-- The queue notifications only need to deep-link to the thread, which already
-- travels in `link`. They carry no detail line, so payload stays NULL and the
-- inbox renders its neutral fallback.
--
-- Idempotent: create or replace only.

create or replace function public.assign_next_chat()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_req public.chat_requests;
  v_counselor_id uuid;
  v_thread_id uuid;
  v_counselor_profile uuid;
  v_student_profile uuid;
begin
  -- Expire stale requests before picking; otherwise a dead request blocks
  -- the unique index and the queue.
  update public.chat_requests
     set status = 'expired'
   where status = 'waiting'
     and expires_at < now();

  select * into v_req
    from public.chat_requests
   where status = 'waiting'
     and expires_at > now()
   order by requested_at asc
   limit 1
   for update skip locked;

  if not found then
    return null;
  end if;

  select c.id into v_counselor_id
    from public.counselors c
    join public.profiles p on p.id = c.profile_id
   where c.is_available
     and p.is_active
     and c.last_seen_at is not null
     and c.last_seen_at > now() - interval '90 seconds'
     and public.counselor_active_chats(c.id) < c.chat_capacity
   order by c.last_assigned_at asc nulls first, c.id
   limit 1
   for update of c skip locked;

  if v_counselor_id is null then
    return null;
  end if;

  -- Reuse the student's open thread with this counselor if one exists.
  select t.id into v_thread_id
    from public.chat_threads t
   where t.student_id = v_req.student_id
     and t.counselor_id = v_counselor_id
     and t.status = 'open'
   order by t.updated_at desc
   limit 1;

  if v_thread_id is null then
    insert into public.chat_threads (student_id, counselor_id, status)
    values (v_req.student_id, v_counselor_id, 'open')
    returning id into v_thread_id;
  end if;

  update public.chat_requests
     set status = 'assigned',
         assigned_counselor_id = v_counselor_id,
         thread_id = v_thread_id,
         assigned_at = now()
   where id = v_req.id;

  update public.counselors
     set last_assigned_at = now()
   where id = v_counselor_id;

  select c.profile_id into v_counselor_profile
    from public.counselors c where c.id = v_counselor_id;
  select s.profile_id into v_student_profile
    from public.students s where s.id = v_req.student_id;

  -- Generic, content-free notifications. `payload` must stay NULL: 00082
  -- rejects any key outside its allowlist, and a rejected row aborts the
  -- assignment transaction. The thread id is already in `link`.
  if v_counselor_profile is not null then
    insert into public.notifications (profile_id, type, title, link, dedupe_key)
    values (
      v_counselor_profile, 'chat', 'New chat request',
      '/chat?thread=' || v_thread_id::text,
      'chat-req:' || v_req.id::text
    )
    on conflict (profile_id, dedupe_key) do nothing;
  end if;

  if v_student_profile is not null then
    insert into public.notifications (profile_id, type, title, link, dedupe_key)
    values (
      v_student_profile, 'chat', 'A counselor is ready',
      '/chat?thread=' || v_thread_id::text,
      'chat-ready:' || v_req.id::text
    )
    on conflict (profile_id, dedupe_key) do nothing;
  end if;

  return jsonb_build_object(
    'request_id', v_req.id,
    'status', 'assigned',
    'counselor_id', v_counselor_id,
    'thread_id', v_thread_id
  );
end;
$$;

revoke all on function public.assign_next_chat() from public;
grant execute on function public.assign_next_chat() to authenticated;
