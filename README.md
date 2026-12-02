# Momentum

A daily planner, habit tracker and productivity dashboard (English + Arabic, light/dark).

- **Frontend:** a single static `index.html` (no build step).
- **Backend:** [Supabase](https://supabase.com): email/password auth, plus one row per user in `public.momentum_state` (JSONB), protected by Row Level Security.
- **Hosting:** Vercel (static).

## How data is stored

Each signed-in user's workspace is saved to `momentum_state` (debounced ~1s after every change). A copy is cached in `localStorage`, so the app opens instantly and keeps working offline. Offline edits sync the next time the app is online.

## Database schema

See [`supabase/schema.sql`](supabase/schema.sql).

## Run locally

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000.

## Configuration

The Supabase URL and **publishable** key are at the top of section 27 in `index.html`. The publishable key is safe to expose; RLS restricts each user to their own row.
