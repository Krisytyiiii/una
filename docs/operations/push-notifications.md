# Push notifications (student app)

Chekie already writes every student-facing event into `public.notifications`
(booking, appointment status changes, session reminders, chat, referrals,
announcements/system). Realtime keeps the in-app bell live while the app is
open; this document covers the OS push that reaches a closed app.

## Flow

```
DB trigger / cron reminder
        │  insert
        ▼
public.notifications ──realtime──▶ in-app bell / inbox
        │
        │ (pg_cron, every minute)
        ▼
dispatch_push_notifications()          migration 00097
        │  1. join device_tokens for the recipient
        │  2. claim (notification, token) in notification_deliveries
        │  3. POST https://exp.host/--/api/v2/push/send (pg_net)
        ▼
Expo Push Service → APNs / FCM → phone
```

Tap handling is in `apps/mobile/lib/notifications-context.tsx`. The push
`data.link` is the same deep link the inbox uses, so a tap lands on:

| Event | Destination |
|---|---|
| Chat | `/chat` |
| Appointment / booking / reminder | Sessions tab |
| Announcement | `/announcements` |
| Unknown | Notification inbox |

## Setup

1. Apply `supabase/migrations/00097_push_notifications.sql`. It enables
   `pg_net` + `pg_cron`, adds `UNIQUE(device_tokens.push_token)`, the
   registration RPCs, the dispatcher, and the `chekie-push-dispatch` cron job.
2. Configure Expo push credentials for the project (`eas credentials` →
   Android FCM / iOS APNs). Without these, Expo returns a ticket error and no
   notification is delivered.
3. Build a development/production build (`eas build`). Remote push does not
   work in Expo Go on Android, and simulators cannot receive APNs/FCM pushes.
4. The app asks for notification permission on first signed-in launch. If the
   student denies it, the token is simply never registered; in-app
   notifications still work.

No new environment variables are required in the mobile app or on Vercel — the
dispatcher runs inside Supabase (`pg_cron` + `pg_net`).

## Manual test

1. Sign in on a physical device and accept the permission prompt.
2. Confirm the token row:
   ```sql
   select platform, device_label, last_active_at
     from public.device_tokens
    where profile_id = '<profile uuid>';
   ```
3. Insert a notification for that profile (plain SQL as postgres):
   ```sql
   insert into public.notifications (profile_id, type, title, body, link)
   values ('<profile uuid>', 'system', 'Test notification',
           'If you can read this, push works.', '/notifications');
   ```
4. Within a minute, or immediately with
   `select public.dispatch_push_notifications();`, the phone receives it.
5. Check the ledger:
   ```sql
   select status, push_token, provider_response
     from public.notification_deliveries
    order by created_at desc
    limit 5;
   ```

## Privacy rules

- The payload is built from the notification row only. Chat notifications have
  no body; appointment/reminder copy is generic. Never add names, aliases,
  session-note text, PSS-10 answers, or break-glass results to
  `notifications.body` or a push payload.
- The push `body` is never a bare title: `dispatch_push_notifications()`
  (00098) fills a generic per-type phrase when the row has no body, using the
  same copy as `apps/mobile/lib/notification-copy.ts`. Only
  `announcement`/`system` rows print their own body, exactly as in the inbox.
- `data` carries IDs and the deep link, nothing else.
- `notification_deliveries` has RLS enabled with no client policies; only the
  security-definer dispatcher/service role can read or write it.
- `register_device_token` / `unregister_device_token` are security-definer
  functions restricted to `authenticated` and scoped to `auth.uid()`.

## Known limits

- Delivery runs once a minute, so a push can lag the in-app row by up to ~60s.
- Expo tickets are not reconciled yet, so uninstalled devices stay in
  `device_tokens` until the app re-registers or the row is pruned manually.
  The `notification_deliveries` ledger prevents resending to the same token.
- A phone that switches accounts is reassigned by `register_device_token`; the
  old account's pending pushes for the last 30 minutes may still target the
  device. Signing out calls `unregister_device_token` to narrow that window.
