# Momentum

A daily planner, habit tracker and productivity dashboard (English + Arabic, light/dark).

- **Frontend:** a single static `index.html` (no build step).
- **Backend:** [Supabase](https://supabase.com): email/password auth, plus one row per user in `public.momentum_state` (JSONB), protected by Row Level Security.
- **Hosting:** Vercel (static).

## How data is stored

Each signed-in user's workspace is saved to `momentum_state` (debounced ~1s after every change). A copy is cached in `localStorage`, so the app opens instantly and keeps working offline. Offline edits sync the next time the app is online.

## Notifications

- `sw.js` (service worker) shows push notifications; `manifest.webmanifest` + `icons/` make the app installable (required for push on iPhone/iPad: Share → Add to Home Screen).
- Settings → Notifications subscribes the device (`momentum_push_subscriptions`) and saves preferences (`momentum_notify_prefs`): task reminders (off / at start / 5–60 min before), a morning summary and an evening habit reminder.
- `pg_cron` calls the `momentum-push` Edge Function every minute; it works out what is due in each user's time zone and sends it with Web Push. VAPID keys are generated on first run and stored server-side in `momentum_private.config`.

## Calendar

Settings → Calendar gives each user a private, revocable iCalendar link served by the `momentum-calendar` Edge Function. Add it to Google Calendar, Apple Calendar or Outlook as a subscribed calendar; tasks (last 90 days and all future) stay updated automatically.

## Sign-up

Accounts are created by the `momentum-signup` Edge Function (admin API), not by the client-side email sign-up.
Supabase's built-in mailer only sends a few auth emails per hour per project, so email-confirmation sign-ups failed with `429 email rate limit exceeded` as soon as more than a couple of people registered.
The function validates input server-side, rate-limits by network (10/hour) and globally (300/hour), serializes concurrent sign-ups for the same email with an advisory lock, and returns clear error codes (`email_exists`, `rate_limited`, `password_too_long`, ...). The client then signs in with the password.

## Edge Functions

Source in `supabase/functions/`. Both are deployed with JWT verification off and do their own auth: a private token for the calendar, and a cron secret or the user's access token for push.

## Database schema

See [`supabase/schema.sql`](supabase/schema.sql).

## Run locally

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000.

## Configuration

The Supabase URL and **publishable** key are at the top of section 27 in `index.html`. The publishable key is safe to expose; RLS restricts each user to their own row.
