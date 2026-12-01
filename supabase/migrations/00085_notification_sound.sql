-- 00085_notification_sound: per-user soft notification sound preference (QA 1.8).
--
-- D10: default is ON. The value lives on the profile so it follows the user
-- across devices and survives a re-login; the browser only keeps a cache so
-- the first paint does not flash the wrong icon before the row loads.
--
-- No clinical data is involved: this is a single boolean controlling two
-- synthesized WebAudio tones. `profiles_update_own` (00001) already allows the
-- owner to write their own row, so no new policy is needed.

alter table public.profiles
  add column if not exists notification_sound_enabled boolean not null default true;

comment on column public.profiles.notification_sound_enabled is
  'QA 1.8 / D10 — soft notification sound on (default) or muted for this user.';
