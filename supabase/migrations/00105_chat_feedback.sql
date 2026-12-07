-- 00105_chat_feedback: one rating per closed chat session.
--
-- Session feedback (00010) is keyed to an appointment and only exists after a
-- completed session. "Talk to someone now" conversations have no appointment,
-- so the student rates the thread instead. One row per thread; the check-in is
-- only allowed once the counselor has closed it.
--
-- RLS: the student reads/inserts their own row; the thread's counselor and the
-- guidance head/admin may read it for oversight. No client UPDATE/DELETE.
-- Idempotent: create-if-not-exists + create-or-replace.

create table if not exists public.chat_feedback (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null unique references public.chat_threads(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  counselor_id uuid references public.counselors(id) on delete set null,
  rating int not null check (rating between 1 and 5),
  comment text,
  created_at timestamptz not null default now()
);

create index if not exists chat_feedback_student_idx on public.chat_feedback (student_id);
create index if not exists chat_feedback_counselor_idx on public.chat_feedback (counselor_id);

alter table public.chat_feedback enable row level security;

drop policy if exists "chat_feedback_select_scoped" on public.chat_feedback;
create policy "chat_feedback_select_scoped"
  on public.chat_feedback for select
  to authenticated
  using (
    exists (
      select 1 from public.students s
       where s.id = chat_feedback.student_id and s.profile_id = (select auth.uid())
    )
    or exists (
      select 1 from public.counselors c
       where c.id = chat_feedback.counselor_id and c.profile_id = (select auth.uid())
    )
    or exists (
      select 1 from public.profiles p
       where p.id = (select auth.uid())
         and p.role in ('guidance_head','admin')
         and p.is_active = true
    )
  );

drop policy if exists "chat_feedback_insert_own" on public.chat_feedback;
create policy "chat_feedback_insert_own"
  on public.chat_feedback for insert
  to authenticated
  with check (
    exists (
      select 1
        from public.chat_threads t
        join public.students s on s.id = t.student_id
       where t.id = chat_feedback.thread_id
         and t.status = 'closed'
         and s.profile_id = (select auth.uid())
    )
  );

-- Derive student/counselor from the thread so the client cannot attribute a
-- rating to someone else, and reject ratings while the chat is still open.
create or replace function public.trg_chat_feedback_defaults()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_thread public.chat_threads;
begin
  select * into v_thread
    from public.chat_threads
   where id = NEW.thread_id;

  if not found then
    raise exception 'Unknown chat thread';
  end if;
  if v_thread.status <> 'closed' then
    raise exception 'Chat is still open';
  end if;

  NEW.student_id := v_thread.student_id;
  NEW.counselor_id := v_thread.counselor_id;
  return NEW;
end;
$$;

drop trigger if exists trg_chat_feedback_defaults on public.chat_feedback;
create trigger trg_chat_feedback_defaults
  before insert on public.chat_feedback
  for each row execute function public.trg_chat_feedback_defaults();

-- Closing a thread already completes its queue request and drains the queue
-- for the next waiting student (00101 `trg_chat_request_on_thread_close`).
-- Nothing extra needed here — feedback is optional and never blocks that.
