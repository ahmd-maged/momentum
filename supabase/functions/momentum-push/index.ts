// Momentum push notifications.
//  - Called every minute by pg_cron (header x-cron-secret) to send due reminders.
//  - POST {action:"test"} with a user's access token sends that user a test notification.
// VAPID keys are created on first run and kept in momentum_private.config.
import postgres from 'npm:postgres@3.4.5';
import webpush from 'npm:web-push@3.6.7';
import { addDays, habitScheduled, localNow, toMin, validTz, type State } from '../_shared/momentum.ts';

const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, { max: 3, prepare: false });
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const APP_URL = 'https://momentum-puce-omega.vercel.app/';
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

let vapidReady = false;
async function ensureVapid() {
  if (vapidReady) return;
  let rows = await sql`select key, value from momentum_private.config where key in ('vapid_public','vapid_private')`;
  if (rows.length < 2) {
    const k = webpush.generateVAPIDKeys();
    await sql`insert into momentum_private.config (key, value) values ('vapid_public', ${k.publicKey}), ('vapid_private', ${k.privateKey}) on conflict (key) do nothing`;
    rows = await sql`select key, value from momentum_private.config where key in ('vapid_public','vapid_private')`;
  }
  const cfg = Object.fromEntries(rows.map(r => [r.key, r.value]));
  webpush.setVapidDetails(APP_URL.replace(/\/$/, ''), cfg.vapid_public, cfg.vapid_private);
  vapidReady = true;
}

type Sub = { endpoint: string; p256dh: string; auth: string };
type Msg = { title: string; body: string; tag: string; url?: string };

async function sendTo(subs: Sub[], msg: Msg) {
  let ok = 0;
  await Promise.all(subs.map(async s => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify({ ...msg, url: msg.url || APP_URL }), { TTL: 3600 });
      ok++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) await sql`delete from public.momentum_push_subscriptions where endpoint = ${s.endpoint}`;   // device unsubscribed
      else console.error('push failed', code, (e as Error).message);
    }
  }));
  return ok;
}

/** Records a reminder as sent; returns false if it was already sent (so each reminder goes out once). */
async function claim(userId: string, key: string) {
  const r = await sql`insert into momentum_private.push_sent (user_id, key) values (${userId}, ${key}) on conflict do nothing returning 1`;
  return r.length > 0;
}

const T = {
  en: {
    taskNow: 'Starting now', taskIn: (m: number) => m >= 60 && m % 60 === 0 ? `In ${m / 60} h` : `In ${m} min`,
    morningTitle: 'Good morning ☀️',
    morning: (t: number, h: number) => [t ? `${t} task${t === 1 ? '' : 's'}` : '', h ? `${h} habit${h === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ') + ' planned for today.',
    eveningTitle: (n: number) => `${n} habit${n === 1 ? '' : 's'} left today`,
    testTitle: 'Notifications are on 🎉', testBody: 'You will get reminders for your tasks and habits here.',
  },
  ar: {
    taskNow: 'يبدأ الآن', taskIn: (m: number) => m >= 60 && m % 60 === 0 ? `بعد ${m / 60} ساعة` : `بعد ${m} دقيقة`,
    morningTitle: 'صباح الخير ☀️',
    morning: (t: number, h: number) => 'لديك اليوم ' + [t ? `${t} مهام` : '', h ? `${h} عادات` : ''].filter(Boolean).join(' و') + '.',
    eveningTitle: (n: number) => `تبقّى ${n} من عاداتك اليوم`,
    testTitle: 'تم تفعيل الإشعارات 🎉', testBody: 'ستصلك هنا تذكيرات مهامك وعاداتك.',
  },
};

async function tick() {
  await ensureVapid();
  const users = await sql`
    select u.user_id, s.data, coalesce(p.tz, 'UTC') tz, coalesce(p.lang, 'en') lang,
           coalesce(p.task_lead_min, 15) task_lead_min,
           case when p.user_id is null then '08:00' else p.morning_time end morning_time,
           case when p.user_id is null then '20:00' else p.evening_time end evening_time,
           json_agg(json_build_object('endpoint', u.endpoint, 'p256dh', u.p256dh, 'auth', u.auth)) subs
    from public.momentum_push_subscriptions u
    join public.momentum_state s on s.user_id = u.user_id
    left join public.momentum_notify_prefs p on p.user_id = u.user_id
    group by u.user_id, s.data, p.user_id, p.tz, p.lang, p.task_lead_min, p.morning_time, p.evening_time`;
  let sent = 0;
  const WINDOW = 5;   // minutes of slack, in case a cron run is late
  for (const u of users) {
    const st = u.data as State, tz = validTz(u.tz), t = T[u.lang === 'ar' ? 'ar' : 'en'];
    const { key: today, min: now } = localNow(tz);
    const subs = u.subs as Sub[];
    const tasks = st.tasks || [], habits = st.habits || [], logs = st.habitLogs || {};

    // 1) Task reminders (also catches tasks just after midnight tomorrow).
    if (u.task_lead_min >= 0) {
      for (const task of tasks) {
        if (task.done || !task.time || (task.date !== today && task.date !== addDays(today, 1))) continue;
        const at = (task.date === today ? 0 : 1440) + toMin(task.time) - u.task_lead_min;
        if (at > now || at <= now - WINDOW) continue;
        if (!(await claim(u.user_id, `task:${task.id}:${task.date}:${task.time}:${u.task_lead_min}`))) continue;
        const left = at + u.task_lead_min - now;
        sent += await sendTo(subs, { title: task.title, body: `${left <= 0 ? t.taskNow : t.taskIn(left)} · ${task.time}`, tag: `task-${task.id}` });
      }
    }
    // 2) Morning summary.
    if (u.morning_time) {
      const m = toMin(u.morning_time);
      if (now >= m && now < m + WINDOW && await claim(u.user_id, `morning:${today}`)) {
        const nt = tasks.filter(x => x.date === today && !x.done).length;
        const nh = habits.filter(h => habitScheduled(h, today)).length;
        if (nt || nh) sent += await sendTo(subs, { title: t.morningTitle, body: t.morning(nt, nh), tag: 'morning' });
      }
    }
    // 3) Evening nudge for habits not yet done or skipped today.
    if (u.evening_time) {
      const m = toMin(u.evening_time);
      if (now >= m && now < m + WINDOW && await claim(u.user_id, `evening:${today}`)) {
        const left = habits.filter(h => habitScheduled(h, today) && !(logs[h.id] || {})[today]);
        if (left.length) sent += await sendTo(subs, { title: t.eveningTitle(left.length), body: left.slice(0, 4).map(h => `${h.icon} ${h.name}`).join(' · '), tag: 'evening', url: APP_URL + '#habits' });
      }
    }
  }
  await sql`delete from momentum_private.push_sent where sent_at < now() - interval '3 days'`;
  return { users: users.length, sent };
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    const cron = req.headers.get('x-cron-secret');
    if (cron) {
      const [row] = await sql`select value from momentum_private.config where key = 'cron_secret'`;
      if (!row || cron !== row.value) return json({ error: 'forbidden' }, 403);
      return json(await tick());
    }
    const body = await req.json().catch(() => ({}));
    if (body.action === 'init') { await ensureVapid(); return json({ ok: true }); }
    if (body.action === 'test') {
      // Identify the caller from their Supabase access token.
      const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: ANON_KEY, Authorization: req.headers.get('Authorization') || '' } });
      if (!r.ok) return json({ error: 'not signed in' }, 401);
      const user = await r.json();
      await ensureVapid();
      const [p] = await sql`select lang from public.momentum_notify_prefs where user_id = ${user.id}`;
      const t = T[p && p.lang === 'ar' ? 'ar' : 'en'];
      const subs = await sql`select endpoint, p256dh, auth from public.momentum_push_subscriptions where user_id = ${user.id}`;
      const ok = await sendTo(subs as unknown as Sub[], { title: t.testTitle, body: t.testBody, tag: 'test' });
      return json({ devices: subs.length, sent: ok });
    }
    return json({ error: 'unknown action' }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: 'server error' }, 500);
  }
});
