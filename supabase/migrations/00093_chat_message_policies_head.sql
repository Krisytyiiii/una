-- 00093_chat_message_policies_head: align chat_messages RLS with the
-- participant helper so the guidance head can actually read and reply (00092).
--
-- ROOT CAUSE (verified against the deployed database):
--   * 00092 correctly redefined `is_thread_participant()` (an active head is a
--     participant on every thread) and the chat_threads policies — the head can
--     open/reuse a thread and sees every thread in the board.
--   * But the live chat_messages policies are still the pre-00060 versions,
--     which inline the participant join:
--         exists (select 1 from chat_threads t
--                  left join students s ... left join counselors c ...
--                 where t.id = chat_messages.thread_id
--                   and (s.profile_id = auth.uid() or c.profile_id = auth.uid()))
--     That branch is false for a head, so:
--       - SELECT from chat_messages returns 0 rows for the head;
--       - INSERT fails with 42501 ("new row violates row-level security policy").
--     `is_thread_participant(thread)` itself returns true for the head, which
--     is how this was isolated.
--   * Effect for the product: the head could create a Guidance Office thread
--     (e.g. from the web compose dialog) but the first message was rejected, so
--     the thread stayed empty.
--
-- FIX: re-create both chat_messages policies against the helper. The helper is
-- the single source of truth for participation (student, assigned counselor,
-- active guidance_head), so this also guarantees SELECT and INSERT can never
-- drift apart again. Semantics for students/counselors are unchanged.
--
-- Idempotent: drop-if-exists + create for both policies; no data changes.

drop policy if exists "messages_select_participant_only" on public.chat_messages;
drop policy if exists "messages_select_participant" on public.chat_messages;
create policy "messages_select_participant_only"
  on public.chat_messages for select to authenticated
  using (public.is_thread_participant(chat_messages.thread_id));

drop policy if exists "messages_insert_participant" on public.chat_messages;
create policy "messages_insert_participant"
  on public.chat_messages for insert to authenticated
  with check (
    sender_profile_id = (select auth.uid())
    and public.is_thread_participant(chat_messages.thread_id)
  );
