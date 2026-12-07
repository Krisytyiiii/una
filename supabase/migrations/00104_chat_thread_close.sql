-- 00104_chat_thread_close: let the assigned counselor end a conversation.
--
-- `chat_threads` has no client UPDATE policy (00037/00092), so closing must go
-- through a guarded SECURITY DEFINER RPC. Only the thread's own counselor may
-- close it, and only while it is open. The existing
-- trg_chat_request_on_thread_close trigger (00101) then marks the linked
-- chat_request completed and drains the queue for the next waiting student.
--
-- Idempotent: create-or-replace.

create or replace function public.close_chat_thread(p_thread_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_thread public.chat_threads;
  v_allowed boolean;
begin
  if (select auth.uid()) is null then
    return false;
  end if;

  select * into v_thread
    from public.chat_threads
   where id = p_thread_id;

  if not found then
    return false;
  end if;

  -- The assigned counselor owns the session. A null-counselor "Guidance
  -- Office" thread is answered by the head, so the head may close that one.
  select exists (
    select 1
      from public.counselors c
     where c.id = v_thread.counselor_id
       and c.profile_id = (select auth.uid())
  ) or (
    v_thread.counselor_id is null
    and exists (
      select 1
        from public.profiles p
       where p.id = (select auth.uid())
         and p.role = 'guidance_head'
         and p.is_active = true
    )
  ) into v_allowed;

  if not v_allowed then
    return false;
  end if;

  if v_thread.status = 'open' then
    update public.chat_threads
       set status = 'closed',
           updated_at = now()
     where id = p_thread_id
       and status = 'open';
  end if;

  return true;
end;
$$;

revoke all on function public.close_chat_thread(uuid) from public;
grant execute on function public.close_chat_thread(uuid) to authenticated;
