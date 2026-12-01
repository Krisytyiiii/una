-- 00083_notification_payload_backfill: fill in the structured detail for
-- inbox rows that were created before 00082 (QA 1.2 follow-up).
--
-- 00082 gave new notifications an alias + timestamp payload, but the bell
-- still showed "No details recorded" for every historical row because they
-- have `payload = null`. That is technically safe but useless: staff cannot
-- tell which student or session a row is about.
--
-- This migration derives the same non-clinical payload from the linked record:
--   appointment -> appointments.scheduled_at + students.anonymous_alias
--   referral    -> latest linked appointment time + students.anonymous_alias
--                  (urgency preserved from the :escalated dedupe key)
--
-- It only ever writes the five keys 00082 allows. Concern text, referral
-- reasons, note text, PSS-10 values and chat bodies are never read here, and
-- rows whose linked record no longer exists stay null and keep the neutral
-- client fallback.
--
-- Idempotent: every statement only touches rows that still lack the field.

-- ── appointments: alias + session time ─────────────────────────────────────
update public.notifications n
   set payload = jsonb_strip_nulls(jsonb_build_object(
         'alias', coalesce(s.anonymous_alias, 'Walk-in'),
         'when', a.scheduled_at,
         'urgent', false
       ))
  from public.appointments a
  left join public.students s on s.id = a.student_id
 where n.type = 'appointment'
   and n.payload is null
   and (
     (n.ref_type = 'appointment' and n.ref_id = a.id)
     or (n.dedupe_key like 'appt:%' and split_part(n.dedupe_key, ':', 2) = a.id::text)
   );

-- ── referrals: alias + latest linked session time ──────────────────────────
update public.notifications n
   set payload = jsonb_strip_nulls(jsonb_build_object(
         'alias', coalesce(s.anonymous_alias, 'Walk-in'),
         'when', ap.scheduled_at,
         'urgent', n.dedupe_key like '%:escalated'
       ))
  from public.referrals r
  left join public.students s on s.id = r.student_id
  left join lateral (
    select a.scheduled_at
      from public.appointments a
     where a.source_referral_id = r.id
     order by a.scheduled_at desc
     limit 1
  ) ap on true
 where n.type = 'referral'
   and n.payload is null
   and (
     (n.ref_type = 'referral' and n.ref_id = r.id)
     or (n.dedupe_key like 'referral:%' and split_part(n.dedupe_key, ':', 2) = r.id::text)
   );

-- 00082 already marked old escalations `{urgent: true}`; add the alias so
-- those rows read like the rest without losing the red treatment.
update public.notifications n
   set payload = jsonb_strip_nulls(jsonb_build_object(
         'alias', coalesce(s.anonymous_alias, 'Walk-in'),
         'when', ap.scheduled_at,
         'urgent', true
       ))
  from public.referrals r
  left join public.students s on s.id = r.student_id
  left join lateral (
    select a.scheduled_at
      from public.appointments a
     where a.source_referral_id = r.id
     order by a.scheduled_at desc
     limit 1
  ) ap on true
 where n.type = 'referral'
   and n.payload ? 'urgent'
   and (n.payload->>'urgent')::boolean = true
   and not (n.payload ? 'alias')
   and (
     (n.ref_type = 'referral' and n.ref_id = r.id)
     or (n.dedupe_key like 'referral:%' and split_part(n.dedupe_key, ':', 2) = r.id::text)
   );
