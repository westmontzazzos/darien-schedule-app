// Runs every 5 minutes. For each active reminder rule it checks the REAL data (drawer counts, schedules) and, if the thing
// isn't done, sends a notification to everyone the rule is for -- and repeats until it IS done (or the rule's limit is hit).
import { sendWebPush } from './_lib/webpush.mjs';
import { SUPABASE_URL, SUPABASE_KEY, VAPID_PUBLIC, SUBJECT } from './_lib/config.mjs';

export const config = { schedule: '*/5 * * * *' };

const TZ = 'America/Chicago';
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const COUNT_TABLE = { darien: 'darien_drawer_counts', westmont: 'westmont_drawer_counts' };
const SCHED_TABLE = { darien: 'darien_schedules', westmont: 'schedules' };
const SCHED_PARTS = {                         // what has to be filled in for a week to count as "done"
  darien:   [['BOH', ['boh_data']], ['FOH', ['foh_data']], ['Cashiers', ['cashier_data']], ['Drivers', ['driver_data']]],
  westmont: [['BOH', ['boh_data']], ['FOH', ['foh_data']], ['Drivers', ['driver_data']]],
};
const DEFAULT_DRAWERS = { darien: ['Bar', 'Cashier', 'Safe'], westmont: ['Cashier 5', 'Cashier 8', 'Bar 9', 'Bar 12', 'Manager 3', 'Safe'] };
const MIN_SHIFTS = 5;                         // a part with fewer shifts than this is "not done"

/* ---------- time (everything is Chicago time, and the business day turns over at 4 AM like the drawer counts) ---------- */
export function localNow(date) {
  const p = {};
  new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false, weekday: 'short' })
    .formatToParts(date).forEach((x) => { p[x.type] = x.value; });
  const hh = (+p.hour) % 24, y = +p.year, m = +p.month, d = +p.day;
  return { y, m, d, hh, mm: +p.minute, dow: DOW.indexOf(p.weekday), ms: Date.UTC(y, m - 1, d, hh, +p.minute) };   // "local clock read as UTC"
}
const ymd = (ms) => new Date(ms).toISOString().slice(0, 10);
export const businessDate = (now) => ymd(now.ms - (now.hh < 4 ? 86400000 : 0));
function nextMonday(now) {                    // the Monday that starts NEXT week
  const sinceMon = (now.dow + 6) % 7;
  return ymd(Date.UTC(now.y, now.m - 1, now.d - sinceMon + 7));
}

/* ---------- is the thing done? ---------- */
function cellHasShift(c) {
  if (Array.isArray(c)) return !!(c[0] && String(c[0]).trim());
  if (typeof c !== 'string') return false;
  const s = c.trim().toLowerCase();
  return s !== '' && s !== 'x' && s !== 'off';
}
function countShifts(v) {
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e) { return 0; } }
  if (Array.isArray(v)) return v.filter(cellHasShift).length;                      // one person's 7 days
  if (v && typeof v === 'object') return Object.keys(v).filter((k) => k !== 'UTILITY_ROLE').reduce((n, k) => n + countShifts(v[k]), 0);
  return 0;
}
async function evaluate(rule, now, db) {
  const store = rule.store;
  if (rule.kind === 'time') return { missing: [] };
  if (rule.kind === 'drawer_open' || rule.kind === 'drawer_close') {
    const required = (rule.drawers ? rule.drawers.split(',').map((s) => s.trim()).filter(Boolean) : DEFAULT_DRAWERS[store]) || [];
    const rows = await db.counts(store, businessDate(now));
    const opened = new Set(rows.filter((r) => r.count_type === 'opener').map((r) => r.register));
    const closed = new Set(rows.filter((r) => r.count_type === 'closer').map((r) => r.register));
    if (rule.kind === 'drawer_open') { const missing = required.filter((r) => !opened.has(r)); return missing.length ? { missing } : null; }
    const missing = required.filter((r) => opened.has(r) && !closed.has(r));     // only drawers that were opened need closing
    return missing.length ? { missing } : null;
  }
  if (rule.kind === 'schedule_week') {
    const weekStart = nextMonday(now);
    const rows = await db.week(store, weekStart);
    const row = rows[0];
    const missing = SCHED_PARTS[store].filter(([, cols]) => !row || cols.reduce((n, c) => n + countShifts(row[c]), 0) < MIN_SHIFTS).map(([name]) => name);
    return missing.length ? { missing } : null;
  }
  return null;
}

/* ---------- who gets it ---------- */
const hasStore = (sub, store) => String(sub.stores || '').split(',').map((s) => s.trim()).includes(store);
const norm = (s) => String(s || '').trim().toLowerCase().replace(/s$/, '');           // "Servers" and "Server" are the same
function audienceMatch(rule, sub) {
  const a = String(rule.audience || 'all').trim().toLowerCase();
  if (a === 'all') return true;
  return a.split(',').map((s) => s.trim()).filter(Boolean).some((tok) => {
    if (tok === 'all') return true;
    if (tok === 'managers' || tok === 'manager') return sub.role === 'manager' || norm(sub.position) === 'manager';
    if (tok === 'staff') return sub.role === 'staff' && norm(sub.position) !== 'manager';
    return tok === String(sub.who || '').trim().toLowerCase() || (!!sub.position && norm(tok) === norm(sub.position));   // a name, or a job like Server / Bartender / BOH
  });
}

/* ---------- one pass ---------- */
export async function runReminders({ now = new Date(), db, send }) {
  const out = [];
  const ln = localNow(now);
  const rules = await db.rules();
  if (!rules.length) return out;
  const subs = await db.subs();
  for (const rule of rules) {
    try {
      const [hh, mm] = String(rule.at_time).split(':').map(Number);
      const days = String(rule.days || '').split(',').map((s) => s.trim());
      let run = null;
      for (const back of [0, 1]) {                                               // today's start time, or yesterday's (for windows that cross midnight)
        const anchor = Date.UTC(ln.y, ln.m - 1, ln.d - back, hh, mm);
        if (!days.includes(DOW[new Date(anchor).getUTCDay()])) continue;
        const delta = (ln.ms - anchor) / 60000;
        if (delta >= 0 && delta < rule.window_minutes) { run = { date: ymd(anchor) }; break; }
      }
      if (!run) { out.push({ rule: rule.name, did: 'not in its time window' }); continue; }
      const cond = await evaluate(rule, ln, db);
      if (!cond) { out.push({ rule: rule.name, did: 'nothing to remind (it is done)' }); continue; }
      const log = (await db.logGet(rule.id, run.date))[0];
      const sends = log ? log.sends : 0;
      const last = log && log.last_sent_at ? Date.parse(log.last_sent_at) : 0;
      const maxSends = rule.kind === 'time' ? 1 : rule.max_sends;
      if (sends >= maxSends) { out.push({ rule: rule.name, did: 'already sent the maximum' }); continue; }
      if (sends > 0 && now.getTime() - last < rule.repeat_minutes * 60000 - 90000) { out.push({ rule: rule.name, did: 'waiting to repeat' }); continue; }
      const targets = subs.filter((s) => hasStore(s, rule.store) && audienceMatch(rule, s));
      if (!targets.length) { out.push({ rule: rule.name, did: 'nobody has reminders turned on for this' }); continue; }
      const missing = cond.missing.join(', ');
      const body = String(rule.message).includes('{missing}') ? String(rule.message).replace('{missing}', missing) : (rule.message + (missing ? ' ' + missing : ''));
      const payload = { title: rule.title, body, tag: 'rule-' + rule.id, url: '/alerts/' };
      let ok = 0;
      for (const s of targets) {
        const r = await send(s, payload).catch((e) => ({ ok: false, status: 0, error: String(e) }));
        if (r.ok) ok++; else if (r.gone) await db.delSub(s.id).catch(() => {});
      }
      if (ok > 0) await db.logSet(rule.id, run.date, sends + 1, now.toISOString());
      out.push({ rule: rule.name, did: 'sent', to: ok, of: targets.length, body });
    } catch (e) { out.push({ rule: rule.name, did: 'error: ' + e.message }); }
  }
  return out;
}

/* ---------- the real database ---------- */
export function makeDb(fetchImpl = fetch) {
  const H = { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + SUPABASE_KEY };
  const get = async (path) => { const r = await fetchImpl(SUPABASE_URL + '/rest/v1/' + path, { headers: H }); if (!r.ok) throw new Error(path.split('?')[0] + ' -> HTTP ' + r.status); return r.json(); };
  return {
    rules: () => get('reminder_rules?active=eq.true&order=id.asc'),
    subs: () => get('push_subscriptions?select=*'),
    counts: (store, date) => get(COUNT_TABLE[store] + '?count_date=eq.' + date + '&select=register,count_type'),
    week: (store, weekStart) => get(SCHED_TABLE[store] + '?week_start=eq.' + weekStart + '&select=*'),
    logGet: (ruleId, date) => get('reminder_log?rule_id=eq.' + ruleId + '&run_date=eq.' + date),
    logSet: async (ruleId, date, sends, at) => {
      const r = await fetchImpl(SUPABASE_URL + '/rest/v1/reminder_log?on_conflict=rule_id,run_date', { method: 'POST', headers: { ...H, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ rule_id: ruleId, run_date: date, sends, last_sent_at: at }) });
      if (!r.ok) throw new Error('log -> HTTP ' + r.status);
    },
    delSub: async (id) => { await fetchImpl(SUPABASE_URL + '/rest/v1/push_subscriptions?id=eq.' + id, { method: 'DELETE', headers: H }); },
  };
}

export default async () => {
  const priv = process.env.VAPID_PRIVATE_KEY;
  if (!priv) { console.log('reminders: VAPID_PRIVATE_KEY is not set in Netlify, so nothing can be sent yet.'); return new Response('not configured'); }
  try {
    const result = await runReminders({ db: makeDb(), send: (sub, payload) => sendWebPush(sub, payload, { vapidPublic: VAPID_PUBLIC, vapidPrivate: priv, subject: SUBJECT }) });
    console.log('reminders:', JSON.stringify(result));
  } catch (e) { console.log('reminders failed:', e.message); }
  return new Response('ok');
};
