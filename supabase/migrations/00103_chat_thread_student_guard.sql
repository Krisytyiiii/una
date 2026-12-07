-- 00103_chat_thread_student_guard: students may no longer open a chat with any
-- active counselor. Direct chat is only for a counselor the office assigned to
-- them:
--
--   * a session the head assigned (assigned) or that was confirmed/completed, and
--   * the counselor currently assigned through the "talk to someone now" queue.
--
-- The queue itself mints/reuses its thread inside `assign_next_chat()` (00101,
-- SECURITY DEFINER), so this only affects student-initiated `openThread()`.
-- Staff branches are unchanged: a counselor can still open their own thread and
-- the guidance head can still start outreach to any student.
--
-- Existing threads are not deleted; this guards new rows. Idempotent:
-- drop + create policy.

drop policy if exists "threads_insert_student_or_counselor" on public.chat_threads;
create policy "threads_insert_student_or_counselor"
  on public.chat_threads for insert to authenticated
  with check (
    -- Counselor opens their own thread.
    exists (
      select 1 from public.counselors c
       where c.id = chat_threads.counselor_id
         and c.profile_id = (select auth.uid())
    )
    -- Guidance head outreach (may be the null-counselor office thread).
    or exists (
      select 1 from public.profiles p
       where p.id = (select auth.uid())
         and p.role = 'guidance_head'
         and p.is_active = true
    )
    -- Student: only an office-assigned counselor.
    or (
      exists (
        select 1 from public.students s
         where s.id = chat_threads.student_id
           and s.profile_id = (select auth.uid())
      )
      and chat_threads.counselor_id is not null
      and (
        exists (
          select 1 from public.appointments a
           where a.student_id = chat_threads.student_id
             and a.counselor_id = chat_threads.counselor_id
             and a.status in ('assigned', 'confirmed', 'completed')
        )
        or exists (
          select 1 from public.chat_requests r
           where r.student_id = chat_threads.student_id
             and r.assigned_counselor_id = chat_threads.counselor_id
             and r.status = 'assigned'
        )
      )
    )
  );
