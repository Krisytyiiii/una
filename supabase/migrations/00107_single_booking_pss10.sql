-- 00107_single_booking_pss10: one PSS-10 per booking, no pre-session gate.
--
-- The student now answers the PSS-10 once, before booking, and that assessment
-- is linked from appointments.pss10_id. The separate 7-day pre-session check-in
-- (00068) is retired:
--   * completion no longer requires a fresh linked assessment or a waiver;
--   * pss10_required defaults to false for every new row;
--   * existing rows are cleared so no session is blocked on deploy.
--
-- Columns stay for backward compatibility (historical waivers remain readable),
-- but nothing writes them anymore.

alter table public.appointments
  alter column pss10_required set default false;

update public.appointments
  set pss10_required = false
  where pss10_required is distinct from false;
