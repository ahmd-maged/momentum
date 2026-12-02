// Momentum sign-up. Creates the account server-side so registration never depends on
// email delivery (Supabase's built-in mailer allows only a few emails per hour, which made
// most sign-ups fail with "email rate limit exceeded").
//   POST { email, password, name } -> 201 { ok: true } | 4xx { error: <code>, message }
// Protections: server-side validation, per-network and global rate limits, duplicate checks.
import postgres from 'npm:postgres@3.4.5';
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, { max: 10, prepare: false });
const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const out = (status: number, body: Record<string, unknown>) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const fail = (status: number, error: string, message: string, extra: Record<string, unknown> = {}) => out(status, { error, message, ...extra });

const PER_IP_PER_HOUR = 10;     // generous for a household/classroom sharing one network
const GLOBAL_PER_HOUR = 300;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return fail(405, 'method_not_allowed', 'Use POST.');
  let body: { email?: unknown; password?: unknown; name?: unknown };
  try { body = await req.json(); } catch { return fail(400, 'invalid_request', 'Invalid request.'); }

  const email = String(body.email ?? '').trim().toLowerCase();
  const password = String(body.password ?? '');
  const name = String(body.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
  if (!name) return fail(400, 'invalid_name', 'Please enter your name.');
  if (!EMAIL_RE.test(email) || email.length > 120) return fail(400, 'invalid_email', 'Enter a valid email address.');
  if (password.length < 8) return fail(400, 'weak_password', 'Use at least 8 characters.');
  if (new TextEncoder().encode(password).length > 72) return fail(400, 'password_too_long', 'Use a password of 72 characters or fewer.');
  if (password.toLowerCase() === email || password.toLowerCase() === name.toLowerCase()) return fail(400, 'weak_password', 'Choose a password that is different from your name or email.');

  try {
    // Rate limits (abuse protection in place of email verification).
    const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || req.headers.get('cf-connecting-ip') || 'unknown';
    const [{ n_ip, n_all }] = await sql`
      select count(*) filter (where ip = ${ip})::int n_ip, count(*)::int n_all
      from momentum_private.signup_attempts where at > now() - interval '1 hour'`;
    if (n_ip >= PER_IP_PER_HOUR) {
      return fail(429, 'rate_limited', 'Too many accounts were created from this network recently. Please try again in an hour.');
    }
    if (n_all >= GLOBAL_PER_HOUR) {
      return fail(429, 'busy', 'Sign-ups are very busy right now. Please try again in a few minutes.');
    }
    await sql`insert into momentum_private.signup_attempts (ip) values (${ip})`;
    await sql`delete from momentum_private.signup_attempts where at < now() - interval '1 day'`;

    const meta = { name };
    // Serialize sign-ups for the same email (two requests at the same instant would otherwise
    // race inside Supabase Auth and one would fail with a generic "Database error").
    const result = await sql.begin(async tx => {
      await tx`select pg_advisory_xact_lock(hashtextextended(${'momentum-signup:' + email}, 0))`;
      const [existing] = await tx`
        select u.id, (u.email_confirmed_at is null and u.last_sign_in_at is null
          and not exists (select 1 from public.momentum_state s where s.user_id = u.id)
          and not exists (select 1 from public.admins a where a.user_id = u.id)) as reclaimable
        from auth.users u where lower(u.email) = ${email}`;
      if (existing) {
        // An account that was created earlier but could never be confirmed (the confirmation email
        // failed or pointed at a dead link) has never been used: let its owner finish signing up.
        if (!existing.reclaimable) return { status: 409 };
        const { error: upErr } = await admin.auth.admin.updateUserById(existing.id, { password, email_confirm: true, user_metadata: meta });
        return upErr ? { status: 500, error: upErr } : { status: 201 };
      }
      const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: meta });
      return !error && data.user ? { status: 201 } : { status: 0, error };
    });
    if (result.status === 201) return out(201, { ok: true });
    if (result.status === 409) return fail(409, 'email_exists', 'An account with this email already exists. Try logging in.');

    const error = result.error;
    const code = (error as { code?: string })?.code || '', msg = String((error as Error)?.message || '');
    // Safety net: if the email exists now (any race we did not see), report it as a duplicate.
    const [nowExists] = await sql`select 1 from auth.users where lower(email) = ${email}`;
    if (nowExists || code === 'email_exists' || /already (been )?registered|already exists/i.test(msg)) {
      return fail(409, 'email_exists', 'An account with this email already exists. Try logging in.');
    }
    if (code === 'weak_password' || /password/i.test(msg)) return fail(400, 'weak_password', msg || 'That password is too weak.');
    if (code === 'email_address_invalid' || /email/i.test(msg)) return fail(400, 'invalid_email', 'Enter a valid email address.');
    console.error('createUser failed', code, msg);
    return fail(500, 'server_error', 'We could not create your account right now. Please try again in a moment.');
  } catch (e) {
    console.error(e);
    return fail(500, 'server_error', 'We could not create your account right now. Please try again in a moment.');
  }
});
