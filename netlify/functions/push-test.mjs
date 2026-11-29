// "Send me a test" button on the alerts page: sends ONE test notification to the phone that asks (looked up by its own secret address).
import { sendWebPush } from './_lib/webpush.mjs';
import { SUPABASE_URL, SUPABASE_KEY, VAPID_PUBLIC, SUBJECT } from './_lib/config.mjs';
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });

export default async (req) => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  const priv = process.env.VAPID_PRIVATE_KEY;
  if (!priv) return json({ error: 'not-configured', message: 'The server key has not been added in Netlify yet.' }, 200);
  let endpoint = '';
  try { endpoint = (await req.json()).endpoint || ''; } catch (e) {}
  if (!endpoint) return json({ error: 'No phone address given.' }, 400);
  const r = await fetch(SUPABASE_URL + '/rest/v1/push_subscriptions?endpoint=eq.' + encodeURIComponent(endpoint) + '&select=*', { headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + SUPABASE_KEY } });
  if (!r.ok) return json({ error: 'Could not look this phone up (HTTP ' + r.status + '). Has the Supabase setup been run?' }, 200);
  const sub = (await r.json())[0];
  if (!sub) return json({ error: 'This phone is not signed up yet. Tap Turn on reminders first.' }, 200);
  const res = await sendWebPush(sub, { title: "Zazzo's reminders are working", body: 'This is a test. You will get reminders like this one.', tag: 'test', url: '/alerts/' }, { vapidPublic: VAPID_PUBLIC, vapidPrivate: priv, subject: SUBJECT });
  return json(res.ok ? { ok: true } : { error: 'The push service said no (status ' + res.status + ').', status: res.status }, 200);
};
