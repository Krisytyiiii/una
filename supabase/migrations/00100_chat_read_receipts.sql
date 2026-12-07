-- 00100_chat_read_receipts
--
-- chat_messages.read_at already exists (00020 Prisma dictionary alignment) but
-- had no write path: RLS only grants SELECT + INSERT on the table. Rather than
-- adding a table-wide UPDATE policy (which would let a client rewrite bodies),
-- expose a participant-guarded RPC that only stamps read_at on the *other*
-- party's messages. The chat UI flips "Sent" → "Seen" from this.

create or replace function public.mark_thread_read(p_thread_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  reader uuid := (select auth.uid());
begin
  if reader is null then
    raise exception 'Sign in required';
  end if;
  if not public.is_thread_participant(p_thread_id) then
    raise exception 'Not a thread participant';
  end if;

  update public.chat_messages
     set read_at = now()
   where thread_id = p_thread_id
     and sender_profile_id <> reader
     and read_at is null;
end;
$$;

revoke all on function public.mark_thread_read(uuid) from public;
grant execute on function public.mark_thread_read(uuid) to authenticated;
