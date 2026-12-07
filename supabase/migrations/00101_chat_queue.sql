-- 00101_chat_queue: server-side round-robin chat assignment with a waiting queue.
--
-- Students can ask to "talk to someone now" instead of picking a counselor.
-- Assignment must survive crashes, multiple app instances, and counselors
-- going offline, so it lives entirely in Postgres:
--
--   * `counselors.last_seen_at` — a ~30s heartbeat written by staff clients.
--     Realtime presence is per-device and ephemeral; an RPC cannot read it.
--   * `counselors.chat_capacity` — how many active conversations a counselor
--     will take at once (default 3).
--   * `counselors.last_assigned_at` — drives fairness (least-recently assigned
--     wins, so round robin).
--   * `chat_requests` — FIFO queue. One active (waiting/assigned) request per
--     student; switching to `assigned` mints/reuses a chat_threads row.
--
-- Eligibility = active profile + is_available + fresh heartbeat + active chat
-- count below capacity. "Active chat" is an open thread with activity in the
-- last 45 minutes, so stale threads do not make everyone permanently busy.
--
-- Payloads carry IDs/status only (AGENTS.md §9). Notifications are generic.
-- Idempotent: create-if-not-exists + create-or-replace throughout.

-- ── counselor assignment metadata ───────────────────────────────────────────
alter table public.counselors
  add column if not exists chat_capacity integer not null default 3,
  add column if not exists last_seen_at timestamptz,
  add column if not exists last_assigned_at timestamptz;

alter table public.counselors
  drop constraint if exists counselors_chat_capacity_check;
alter table public.counselors
  add constraint counselors_chat_capacity_check
  check (chat_capacity between 1 and 20);

-- ── chat_requests: the waiting queue ────────────────────────────────────────
create table if not exists public.chat_requests (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  status text not null default 'waiting'
    check (status in ('waiting','assigned','cancelled','expired','completed')),
  requested_at timestamptz not null default now(),
  assigned_at timestamptz,
  assigned_counselor_id uuid references public.counselors(id) on delete set null,
  thread_id uuid references public.chat_threads(id) on delete set null,
  expires_at timestamptz not null default (now() + interval '15 minutes')
);

create index if not exists chat_requests_status_idx
  on public.chat_requests (status, requested_at);
create index if not exists chat_requests_student_idx
  on public.chat_requests (student_id);

-- One active request per student. Partial so completed/cancelled history stacks.
create unique index if not exists chat_requests_one_active_idx
  on public.chat_requests (student_id)
  where status in ('waiting','assigned');

alter table public.chat_requests enable row level security;

-- Students read their own requests; the assigned counselor reads theirs; the
-- guidance head oversees the whole office queue. No INSERT/UPDATE policy:
-- every write goes through the SECURITY DEFINER RPCs below so a client can
-- never self-assign a counselor or forge a thread.
drop policy if exists "chat_requests_select_own" on public.chat_requests;
create policy "chat_requests_select_own"
  on public.chat_requests for select to authenticated
  using (
    exists (
      select 1 from public.students s
       where s.id = chat_requests.student_id and s.profile_id = (select auth.uid())
    )
    or exists (
      select 1 from public.counselors c
       where c.id = chat_requests.assigned_counselor_id and c.profile_id = (select auth.uid())
    )
    or exists (
      select 1 from public.profiles p
       where p.id = (select auth.uid())
         and p.role = 'guidance_head'
         and p.is_active = true
    )
  );

-- ── eligibility helpers ─────────────────────────────────────────────────────
-- Count of open conversations with activity in the last 45 minutes. Old
-- threads (no reply for 45 min) stop counting so a counselor is not "busy"
-- forever.
create or replace function public.counselor_active_chats(p_counselor_id uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::integer
    from public.chat_threads t
   where t.counselor_id = p_counselor_id
     and t.status = 'open'
     and t.updated_at > now() - interval '45 minutes';
$$;

create or replace function public.counselor_accepting_chats(p_counselor_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select c.is_available
       and p.is_active
       and c.last_seen_at is not null
       and c.last_seen_at > now() - interval '90 seconds'
       and public.counselor_active_chats(c.id) < c.chat_capacity
      from public.counselors c
      join public.profiles p on p.id = c.profile_id
     where c.id = p_counselor_id
  ), false);
$$;

revoke all on function public.counselor_active_chats(uuid) from public;
revoke all on function public.counselor_accepting_chats(uuid) from public;
grant execute on function public.counselor_active_chats(uuid) to authenticated;
grant execute on function public.counselor_accepting_chats(uuid) to authenticated;

-- ── assignment core ─────────────────────────────────────────────────────────
-- Pulls the oldest waiting request and the least-recently-assigned eligible
-- counselor, then mints/reuses a thread. FOR UPDATE SKIP LOCKED keeps two
-- concurrent drains from handing the same request to two counselors.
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

  -- Generic, content-free notifications (IDs only) for both sides.
  if v_counselor_profile is not null then
    insert into public.notifications (profile_id, type, title, link, dedupe_key, payload)
    values (
      v_counselor_profile, 'chat', 'New chat request',
      '/chat?thread=' || v_thread_id::text,
      'chat-req:' || v_req.id::text,
      jsonb_build_object('requestId', v_req.id)
    )
    on conflict (profile_id, dedupe_key) do nothing;
  end if;

  if v_student_profile is not null then
    insert into public.notifications (profile_id, type, title, link, dedupe_key, payload)
    values (
      v_student_profile, 'chat', 'A counselor is ready',
      '/chat?thread=' || v_thread_id::text,
      'chat-ready:' || v_req.id::text,
      jsonb_build_object('requestId', v_req.id)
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

-- Assign as many waiting requests as there are eligible counselors. Loops so
-- a counselor coming online drains the backlog immediately.
create or replace function public.drain_chat_queue()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_assigned integer := 0;
  v_result jsonb;
begin
  loop
    v_result := public.assign_next_chat();
    exit when v_result is null;
    v_assigned := v_assigned + 1;
    exit when v_assigned >= 100;
  end loop;
  return v_assigned;
end;
$$;

revoke all on function public.assign_next_chat() from public;
revoke all on function public.drain_chat_queue() from public;
grant execute on function public.assign_next_chat() to authenticated;
grant execute on function public.drain_chat_queue() to authenticated;

-- ── student-facing RPCs ─────────────────────────────────────────────────────
-- Serialise one request to a jsonb snapshot the app can render directly.
create or replace function public.chat_request_status(p_request_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_req public.chat_requests;
  v_position integer := 0;
  v_allowed boolean := false;
begin
  select * into v_req from public.chat_requests where id = p_request_id;
  if not found then
    return null;
  end if;

  select (
    exists (
      select 1 from public.students s
       where s.id = v_req.student_id and s.profile_id = (select auth.uid())
    ) or exists (
      select 1 from public.counselors c
       where c.id = v_req.assigned_counselor_id and c.profile_id = (select auth.uid())
    ) or exists (
      select 1 from public.profiles p
       where p.id = (select auth.uid())
         and p.role = 'guidance_head'
         and p.is_active = true
    )
  ) into v_allowed;

  if not v_allowed then
    return null;
  end if;

  if v_req.status = 'waiting' then
    select count(*)::integer into v_position
      from public.chat_requests x
     where x.status = 'waiting'
       and x.requested_at <= v_req.requested_at;
  end if;

  return jsonb_build_object(
    'id', v_req.id,
    -- Report a lapsed waiting request as expired even before a drain touches
    -- the row, so the student's queue card clears on its own.
    'status', case
      when v_req.status = 'waiting' and v_req.expires_at < now() then 'expired'
      else v_req.status
    end,
    'position', v_position,
    'thread_id', v_req.thread_id,
    'counselor_id', v_req.assigned_counselor_id,
    'requested_at', v_req.requested_at,
    'expires_at', v_req.expires_at
  );
end;
$$;

create or replace function public.request_chat()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_student_id uuid;
  v_req public.chat_requests;
begin
  if (select auth.uid()) is null then
    raise exception 'Sign in required';
  end if;

  select s.id into v_student_id
    from public.students s
   where s.profile_id = (select auth.uid());

  if v_student_id is null then
    raise exception 'Only students can request a chat';
  end if;

  -- A lapsed request must not block a fresh one through the partial unique
  -- index (one active row per student).
  update public.chat_requests
     set status = 'expired'
   where student_id = v_student_id
     and status = 'waiting'
     and expires_at < now();

  select * into v_req
    from public.chat_requests
   where student_id = v_student_id
     and status in ('waiting','assigned')
   order by requested_at desc
   limit 1;

  if not found then
    insert into public.chat_requests (student_id)
    values (v_student_id)
    returning * into v_req;
  end if;

  -- Try immediately; if nobody is free the request stays queued.
  perform public.drain_chat_queue();

  select * into v_req from public.chat_requests where id = v_req.id;
  return public.chat_request_status(v_req.id);
end;
$$;

create or replace function public.cancel_chat_request(p_request_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_updated integer;
begin
  update public.chat_requests r
     set status = 'cancelled'
   where r.id = p_request_id
     and r.status in ('waiting','assigned')
     and exists (
       select 1 from public.students s
        where s.id = r.student_id and s.profile_id = (select auth.uid())
     );

  get diagnostics v_updated = row_count;
  if v_updated = 0 then
    return null;
  end if;

  return public.chat_request_status(p_request_id);
end;
$$;

create or replace function public.current_chat_request()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_request_id uuid;
begin
  select r.id into v_request_id
    from public.chat_requests r
    join public.students s on s.id = r.student_id
   where s.profile_id = (select auth.uid())
     and r.status in ('waiting','assigned')
   order by r.requested_at desc
   limit 1;

  if v_request_id is null then
    return null;
  end if;
  return public.chat_request_status(v_request_id);
end;
$$;

-- ── staff heartbeat ─────────────────────────────────────────────────────────
-- Staff clients call this every ~30s while the app is open. The UPDATE fires
-- the availability trigger below, which drains the queue for anyone who was
-- waiting. Reads only the caller's own clients row via auth.uid().
create or replace function public.chat_counselor_heartbeat()
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_updated integer;
begin
  update public.counselors c
     set last_seen_at = v_now
   where c.profile_id = (select auth.uid());

  get diagnostics v_updated = row_count;
  if v_updated = 0 then
    return null;
  end if;

  -- The UPDATE above fires trg_chat_drain_on_availability, which drains the
  -- queue for anyone waiting. No second call needed here.
  return v_now;
end;
$$;

revoke all on function public.chat_request_status(uuid) from public;
revoke all on function public.request_chat() from public;
revoke all on function public.cancel_chat_request(uuid) from public;
revoke all on function public.current_chat_request() from public;
revoke all on function public.chat_counselor_heartbeat() from public;
grant execute on function public.chat_request_status(uuid) to authenticated;
grant execute on function public.request_chat() to authenticated;
grant execute on function public.cancel_chat_request(uuid) to authenticated;
grant execute on function public.current_chat_request() to authenticated;
grant execute on function public.chat_counselor_heartbeat() to authenticated;

-- ── triggers: drain on availability changes and thread close ────────────────
create or replace function public.trg_chat_drain_on_availability()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Assignment updates last_assigned_at only, so this cannot recurse.
  perform public.drain_chat_queue();
  return NEW;
end;
$$;

drop trigger if exists trg_chat_drain_on_availability on public.counselors;
create trigger trg_chat_drain_on_availability
  after update of is_available, last_seen_at on public.counselors
  for each row execute function public.trg_chat_drain_on_availability();

-- Closing a conversation frees the counselor and completes the request, so
-- the student's next "talk now" starts a fresh queue entry.
create or replace function public.trg_chat_request_on_thread_close()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if NEW.status = 'closed' and (OLD.status is distinct from NEW.status) then
    update public.chat_requests
       set status = 'completed'
     where thread_id = NEW.id
       and status = 'assigned';
    perform public.drain_chat_queue();
  end if;
  return NEW;
end;
$$;

drop trigger if exists trg_chat_request_on_thread_close on public.chat_threads;
create trigger trg_chat_request_on_thread_close
  after update of status on public.chat_threads
  for each row execute function public.trg_chat_request_on_thread_close();

-- ── realtime ────────────────────────────────────────────────────────────────
-- Students subscribe to their own row so the waiting card flips to the open
-- thread the moment a counselor is assigned. RLS scopes the stream.
do $$
begin
  alter publication supabase_realtime add table public.chat_requests;
exception
  when duplicate_object then null;
end $$;
