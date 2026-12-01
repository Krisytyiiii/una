-- 00094_student_referral_notification: tell the referred student that a
-- referral was filed for them, so it shows up in the mobile app's bell/inbox.
--
-- CONTEXT
--   * Faculty file referrals from /refer-student. The web client notifies the
--     guidance head (so a counselor can be assigned), but the student was
--     never told anything — the referral simply appeared on the office side.
--   * The student mobile app already subscribes to `notifications` INSERTs
--     per profile (lib/notifications-context.tsx) and renders the inbox at
--     app/notifications.tsx, so a single row here is all that's needed.
--
-- PRIVACY (AGENTS.md §9)
--   * Generic title only: "Referral to the Guidance Office".
--   * No body, no reason, no classification, no referrer name, no alias.
--   * `payload` stays NULL (the 00082 allowlist has no key for referral text).
--   * `link` is /chat — a student has no referral detail screen, and the
--     generic next step is to message the Guidance Office.
--
-- WALK-INS
--   * Referrals without `student_id` (typed name/number, no account yet) have
--     nobody to notify and are skipped. Once that student registers there is
--     no retroactive row, which is intentional: the account did not exist at
--     filing time.
--
-- Idempotent: create-or-replace + drop trigger if exists + on-conflict-do-nothing.
-- The dedupe key is per referral per student, so a retried insert (or a
-- replayed migration) can never duplicate the inbox row.

create or replace function public.notify_student_on_referral()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  student_profile uuid;
begin
  if NEW.student_id is null then
    return NEW;
  end if;

  select s.profile_id
    into student_profile
    from public.students s
    join public.profiles p on p.id = s.profile_id
   where s.id = NEW.student_id
     and p.is_active = true;

  -- Unlinked / deactivated account: nothing to deliver to.
  if student_profile is null then
    return NEW;
  end if;

  insert into public.notifications
    (profile_id, type, title, body, link, dedupe_key, tone,
     ref_type, ref_id, is_action_required)
  values (
    student_profile,
    'referral',
    'Referral to the Guidance Office',
    null,
    '/chat',
    'referral:' || NEW.id::text || ':student',
    'info',
    'referral',
    NEW.id,
    false
  )
  on conflict (profile_id, dedupe_key) do nothing;

  return NEW;
end;
$$;

-- Trigger-only: never callable as an RPC by clients.
revoke all on function public.notify_student_on_referral() from public;

drop trigger if exists trg_notify_student_on_referral on public.referrals;
create trigger trg_notify_student_on_referral
  after insert on public.referrals
  for each row execute function public.notify_student_on_referral();
