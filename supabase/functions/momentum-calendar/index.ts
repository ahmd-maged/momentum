// Momentum calendar feed: GET ?token=<private token> returns the user's tasks as an
// iCalendar (.ics) feed that Google Calendar, Apple Calendar and Outlook can subscribe to.
import postgres from 'npm:postgres@3.4.5';
import { addDays, validTz, type State } from '../_shared/momentum.ts';

const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, { max: 2, prepare: false });

const esc = (s: string) => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
/** Lines longer than 75 bytes must be folded (RFC 5545 §3.1). */
function fold(line: string) {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const out: string[] = []; let cur = '', len = 0;
  for (const ch of line) {
    const n = new TextEncoder().encode(ch).length;
    if (len + n > (out.length ? 74 : 75)) { out.push(cur); cur = ''; len = 0; }
    cur += ch; len += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}
const ymd = (k: string) => k.replace(/-/g, '');
const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');

Deno.serve(async req => {
  const token = new URL(req.url).searchParams.get('token') || '';
  if (!/^[0-9a-f]{48}$/.test(token)) return new Response('Not found', { status: 404 });
  const [row] = await sql`
    select s.data, coalesce(p.tz, 'UTC') tz, s.updated_at
    from momentum_private.calendar_tokens c
    join public.momentum_state s on s.user_id = c.user_id
    left join public.momentum_notify_prefs p on p.user_id = c.user_id
    where c.token = ${token}`;
  if (!row) return new Response('Not found', { status: 404 });

  const st = row.data as State, tz = validTz(row.tz), now = new Date(), dtstamp = stamp(now);
  const today = new Date().toISOString().slice(0, 10), from = addDays(today, -90);
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Momentum//Planner//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'X-WR-CALNAME:Momentum', `X-WR-TIMEZONE:${tz}`, 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H',
  ];
  for (const t of st.tasks || []) {
    if (t.date < from) continue;
    lines.push('BEGIN:VEVENT', `UID:${t.id}@momentum`, `DTSTAMP:${dtstamp}`);
    if (t.time) {
      const [h, m] = t.time.split(':').map(Number);
      const start = h * 60 + m, end = start + (t.duration || 30);
      const endKey = addDays(t.date, Math.floor(end / 1440)), em = end % 1440;
      const hm = (x: number) => `${String(Math.floor(x / 60)).padStart(2, '0')}${String(x % 60).padStart(2, '0')}00`;
      lines.push(`DTSTART;TZID=${tz}:${ymd(t.date)}T${hm(start)}`, `DTEND;TZID=${tz}:${ymd(endKey)}T${hm(em)}`);
    } else {
      lines.push(`DTSTART;VALUE=DATE:${ymd(t.date)}`, `DTEND;VALUE=DATE:${ymd(addDays(t.date, 1))}`, 'TRANSP:TRANSPARENT');
    }
    lines.push(`SUMMARY:${esc((t.done ? '✓ ' : '') + t.title)}`);
    if (t.description) lines.push(`DESCRIPTION:${esc(t.description)}`);
    lines.push(`STATUS:${t.done ? 'CONFIRMED' : 'TENTATIVE'}`, 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return new Response(lines.map(fold).join('\r\n') + '\r\n', {
    headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': 'inline; filename="momentum.ics"', 'Cache-Control': 'private, max-age=300' },
  });
});
