-- 00087_notification_link_backfill: give pre-00086 rows their exact record
-- link (QA item 1.9 / QA-04).
--
-- 00086 fixed trigger output from that point on, and the web client already
-- derives `#focus-<id>` from ref_type/ref_id at render time. This migration
-- makes the stored links themselves correct too, so every consumer (bell,
-- inbox, toasts, exports) opens the same record without client help.
--
-- Idempotent: only bare owning-page links are rewritten, and each update is
-- limited to rows that still hold the bare value.

-- ── appointments / referrals / feedback / announcements ────────────────────
update public.notifications
   set link = case ref_type
                when 'appointment'  then '/appointments#focus-'  || ref_id::text
                when 'referral'     then '/referrals#focus-'     || ref_id::text
                when 'feedback'     then '/feedback#focus-'      || ref_id::text
                when 'announcement' then '/announcements#focus-' || ref_id::text
              end
 where ref_id is not null
   and (
        (ref_type = 'appointment'  and link = '/appointments')
     or (ref_type = 'referral'     and link = '/referrals')
     or (ref_type = 'feedback'     and link = '/feedback')
     or (ref_type = 'announcement' and link = '/announcements')
   );

-- ── chat: student-thread notices use the message's thread ──────────────────
-- Dedupe was written as `chat:<messageId>` (00084 trigger) or
-- `chat:<messageId>:thread` (web client), and the message id identifies the
-- thread. Staff DM notices use `chat:<messageId>:dm` and name the counterpart.
update public.notifications n
   set link = '/chat?thread=' || m.thread_id::text
  from public.chat_messages m
 where n.type = 'chat'
   and n.link = '/chat'
   and (n.dedupe_key = 'chat:' || m.id::text
        or n.dedupe_key = 'chat:' || m.id::text || ':thread');

update public.notifications n
   set link = '/chat?dm=' ||
              case
                when m.sender_profile_id = n.profile_id then m.recipient_profile_id
                else m.sender_profile_id
              end::text
  from public.staff_messages m
 where n.type = 'chat'
   and n.link = '/chat'
   and n.dedupe_key = 'chat:' || m.id::text || ':dm';

-- ── break-glass: notices stored the log id but no ref_type ─────────────────
update public.notifications
   set link = '/security?event=' || ref_id::text,
       ref_type = 'break_glass_log'
 where type = 'system'
   and link = '/security'
   and ref_id is not null
   and ref_type is null
   and title ilike '%emergency access%';
