// Shared helpers for Momentum's edge functions: date math in a user's time zone
// and the same habit-scheduling rules the app uses.

export type Task = { id: string; title: string; description?: string; date: string; time: string; duration: number | null; done: boolean };
export type Habit = { id: string; name: string; icon: string; frequency: 'daily' | 'days' | 'weekly'; days: number[]; startDate: string; archived?: boolean };
export type State = { tasks?: Task[]; habits?: Habit[]; habitLogs?: Record<string, Record<string, 'done' | 'skip'>> };

const pad = (n: number) => String(n).padStart(2, '0');

export function validTz(tz: string | null | undefined): string {
  try { if (tz) { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return tz; } } catch { /* fall through */ }
  return 'UTC';
}

/** Current local date key (YYYY-MM-DD) and minutes since midnight in a time zone. */
export function localNow(tz: string, now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(now).map(p => [p.type, p.value]));
  return { key: `${parts.year}-${parts.month}-${parts.day}`, min: (+parts.hour % 24) * 60 + +parts.minute };
}

export function addDays(key: string, n: number) {
  const [y, m, d] = key.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}
export const dow = (key: string) => { const [y, m, d] = key.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };
export const toMin = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };

/** Same rule as the app: daily + specific-day habits are "scheduled"; weekly-target habits are flexible. */
export function habitScheduled(h: Habit, key: string) {
  if (h.archived || key < h.startDate) return false;
  if (h.frequency === 'daily') return true;
  if (h.frequency === 'days') return (h.days || []).includes(dow(key));
  return false;
}
