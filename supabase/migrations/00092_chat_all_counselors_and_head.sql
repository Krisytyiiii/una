-- 00092_chat_all_counselors_and_head: students may start a private thread with
-- any active counselor or the guidance head without booking first, and the
-- guidance head can read and answer every student thread.
--
-- ROOT CAUSE (UI + policy):
--   * The mobile inbox listed only counselors from confirmed/completed
--     sessions (messageableCounselors), so a student with no session had
--     nobody to message. RLS already allowed a self-insert with any
--     counselor_id — this was purely a product gate.
--   * guidance_head was deliberately excluded from chat_threads/chat_messages
--     (00037) and the web head board skipped all student threads. The head
--     could neither read nor answer.
--   * Student -> head had no reachable inbox: counselor_id was null, so the
--     notify trigger (00073/00086) skipped it and every staff board filtered
--     it out. A null-counselor thread is now the "Guidance Office" thread.
--   * Students cannot read staff profiles (RLS), so the head's display name
--     needs a narrow SECURITY DEFINER directory (same pattern as 00074).
--
-- Participant rule now: the student, the thread's counselor, or an active
-- guidance_head. Admin / guidance_personnel / faculty stay excluded.
--
-- Idempotent: create-or-replace everywhere; no data or column changes.

-- ── chat directory: every contact a student may message ─────────────────────
-- Heads are always listed as office contacts (counselor_id null) even when a
-- head also owns a counselors row, so a student never sees the same person
-- twice. Only id, name, role, and specialization leave the definer function.
create or replace function public.chat_directory()
returns table (
  counselor_id uuid,
  profile_id uuid,
  display_name text,
  profile_role text,
  specialization text
)
language sql
stable
security definer
set search_path = public
as $$
  select directory.counselor_id,
         directory.profile_id,
         directory.display_name,
         directory.profile_role,
         directory.specialization
    from (
      select c.id as counselor_id,
             p.id as profile_id,
             coalesce(p.full_name, 'Counselor') as display_name,
             p.role as profile_role,
             c.specialization
        from public.counselors c
        join public.profiles p on p.id = c.profile_id
       where p.is_active = true
         and p.role <> 'guidance_head'
      union all
      select null::uuid,
             p.id,
             coalesce(p.full_name, 'Guidance Head'),
             p.role,
             null::text
        from public.profiles p
       where p.role = 'guidance_head'
         and p.is_active = true
    ) as directory
   order by directory.display_name;
$$;

revoke all on function public.chat_directory() from public;
grant execute on function public.chat_directory() to authenticated;

-- ── chat_threads: head is a participant on every student thread ─────────────
drop policy if exists "threads_select_participant" on public.chat_threads;
create policy "threads_select_participant"
  on public.chat_threads for select to authenticated
  using (
    exists (select 1 from public.students s where s.id = chat_threads.student_id and s.profile_id = (select auth.uid()))
    or exists (select 1 from public.counselors c where c.id = chat_threads.counselor_id and c.profile_id = (select auth.uid()))
    or exists (
      select 1 from public.profiles p
      where p.id = (select auth.uid())
        and p.role = 'guidance_head'
        and p.is_active = true
    )
  );

-- Students insert their own thread (counselor_id may be null = Guidance
-- Office); counselors insert for themselves; the head may open a thread for
-- any student (outreach). Never another student's thread.
drop policy if exists "threads_insert_student_or_counselor" on public.chat_threads;
create policy "threads_insert_student_or_counselor"
  on public.chat_threads for insert to authenticated
  with check (
    exists (select 1 from public.students s where s.id = chat_threads.student_id and s.profile_id = (select auth.uid()))
    or exists (select 1 from public.counselors c where c.id = chat_threads.counselor_id and c.profile_id = (select auth.uid()))
    or exists (
      select 1 from public.profiles p
      where p.id = (select auth.uid())
        and p.role = 'guidance_head'
        and p.is_active = true
    )
  );

-- ── chat_messages: participant helper learns the head role ──────────────────
create or replace function public.is_thread_participant(tid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.chat_threads t
    left join public.students s on s.id = t.student_id
    left join public.counselors c on c.id = t.counselor_id
    where t.id = tid
      and (s.profile_id = (select auth.uid()) or c.profile_id = (select auth.uid()))
  )
  or exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid())
      and p.role = 'guidance_head'
      and p.is_active = true
  );
$$;

revoke all on function public.is_thread_participant(uuid) from public;
grant execute on function public.is_thread_participant(uuid) to authenticated;

-- ── student -> staff notifications ──────────────────────────────────────────
-- Student messages notify the thread's counselor. A Guidance Office thread
-- (counselor_id null) now reaches every active head instead of being dropped.
-- Still content-free (00013 / AGENTS.md §9): generic title, alias only, and an
-- id-only deep link. Staff -> student replies keep fanning out from the web
-- client, so only student-sender rows are handled here.
create or replace function public.notify_on_student_chat_message()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  thread_counselor uuid;
  student_alias text;
begin
  select c.profile_id, s.anonymous_alias
    into thread_counselor, student_alias
    from public.chat_threads t
    join public.students s on s.id = t.student_id
    left join public.counselors c on c.id = t.counselor_id
   where t.id = NEW.thread_id
     and s.profile_id = NEW.sender_profile_id;

  -- Not a student-sender row (counselor/head reply) — nothing to fan out.
  if not found then
    return NEW;
  end if;

  insert into public.notifications (profile_id, type, title, link, dedupe_key, payload)
  select distinct targets.pid,
         'chat',
         'New message',
         '/chat?thread=' || NEW.thread_id::text,
         'chat:' || NEW.id::text,
         jsonb_strip_nulls(jsonb_build_object('alias', student_alias))
    from (
      select thread_counselor as pid
       where thread_counselor is not null
      union
      select p.id
        from public.profiles p
       where thread_counselor is null
         and p.role = 'guidance_head'
         and p.is_active = true
    ) as targets
   where targets.pid is not null
     and targets.pid <> NEW.sender_profile_id
  on conflict (profile_id, dedupe_key) do nothing;

  return NEW;
end;
$$;

drop trigger if exists trg_notify_on_student_chat_message on public.chat_messages;
create trigger trg_notify_on_student_chat_message
  after insert on public.chat_messages
  for each row execute function public.notify_on_student_chat_message();
