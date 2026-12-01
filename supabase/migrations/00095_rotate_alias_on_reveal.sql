-- 00095_rotate_alias_on_reveal: after a break-glass reveal, retire the
-- student's alias so the identity that was just seen cannot be recognised
-- again from routine, alias-level records.
--
-- WHY
--   A reveal gives a counselor (or the head) the mapping "Client-4821 =
--   <name>". That mapping is unavoidable in the moment, but it must not keep
--   paying off: the next appointment, referral, chat, report, or notification
--   for that student should carry an alias the accessor has never associated
--   with the identity. Rotating the alias at reveal time breaks the link for
--   every future surface without touching historical rows (old notifications
--   and audit entries keep the alias that was true when they were written).
--
-- SCOPE
--   * One global alias per student (same model as before) — every staff
--     surface picks up the new value, and the student sees it in the app too.
--   * Only /api/staff/security/reveal calls this, through the service-role
--     client, after the grant/review/caseload checks pass. It is not callable
--     by `anon` or `authenticated`.
--   * A failed rotation must never block a crisis reveal: the route treats
--     this RPC as best-effort and still returns the identity.
--
-- FORMAT
--   Unchanged `Client-NNNN`, with a bounded retry on the existing UNIQUE
--   constraint (00002/00020). The loop covers the (small) chance that the
--   candidate is taken by another student or happens to equal the current
--   alias.

create or replace function public.rotate_student_alias(p_student_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  current_alias text;
  candidate text;
  attempt integer := 0;
begin
  select s.anonymous_alias
    into current_alias
    from public.students s
   where s.id = p_student_id;

  if not found then
    return null;
  end if;

  loop
    attempt := attempt + 1;
    -- 1000-9999, zero-padded, exactly like the signup generator.
    candidate := 'Client-' || lpad(((floor(random() * 9000))::int + 1000)::text, 4, '0');

    if candidate is distinct from current_alias then
      begin
        update public.students
           set anonymous_alias = candidate
         where id = p_student_id;
        return candidate;
      exception when unique_violation then
        -- Another student already holds this alias; try another draw.
        null;
      end;
    end if;

    if attempt >= 25 then
      raise exception 'Could not rotate the alias for this student.';
    end if;
  end loop;
end;
$$;

-- Service-role only: this is called by the reveal route, never by a browser
-- session (a client could otherwise rotate aliases for arbitrary students).
revoke all on function public.rotate_student_alias(uuid) from public;
revoke all on function public.rotate_student_alias(uuid) from anon;
revoke all on function public.rotate_student_alias(uuid) from authenticated;
grant execute on function public.rotate_student_alias(uuid) to service_role;
