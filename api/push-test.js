// /api/push-test (POST) – powiadomienie testowe z serwera na wszystkie urządzenia zalogowanego użytkownika.
// Autoryzacja: „Authorization: Bearer <token sesji Supabase>” (wysyła aplikacja z Ustawień powiadomień).
import { bearer, dividendCheck, dividendContext, json, pushConfig, sendPush, serviceClient } from './_push.js';
import { envNames } from './_env.js';
import { NOTIFY_TITLE, localClock, normalizePrefs } from '../src/lib/notifyPlan.js';

// Body { dividends: true } – sprawdzenie nowych dywidend po ręcznym odświeżeniu danych w aplikacji (ten sam mechanizm
// i ta sama deduplikacja co w /api/push-cron: last_sent.divSeen; bez zmiany dziennego znacznika crona)
async function dividendsNow(res, cfg, sb, userId) {
  const { data: subs, error } = await sb.from('push_subscriptions').select('id, endpoint, p256dh, auth, prefs, tz, last_sent').eq('user_id', userId);
  if (error) return json(res, 500, { error: error.message });
  const due = (subs || []).filter((s) => {
    const p = normalizePrefs(s.prefs);
    return p.enabled && p.dividends.on;
  });
  if (!due.length) return json(res, 200, { ok: true, checked: 0 });
  const { data: row } = await sb.from('portfolios').select('data').eq('user_id', userId).maybeSingle();
  const ctx = dividendContext();
  let sent = 0;
  let fresh = 0;
  for (const s of due) {
    const day = localClock(new Date(), s.tz || 'Europe/Warsaw').day;
    const r = await dividendCheck(row?.data || null, s.last_sent?.divSeen, day, ctx);
    if (!r.positions) continue;
    fresh += r.fresh || 0;
    if (r.message) {
      const out = await sendPush(cfg, s, r.message);
      if (out.ok) sent += 1;
    }
    await sb.from('push_subscriptions').update({ last_sent: { ...(s.last_sent || {}), divSeen: r.seen } }).eq('id', s.id);
  }
  return json(res, 200, { ok: true, checked: due.length, fresh, sent });
}

// Body { status: true } – diagnostyka bez wysyłki: konfiguracja serwera, subskrypcje użytkownika (ustawienia,
// strefa, ostatnie wysłanie i ostatni przebieg harmonogramu „checked”), czy to urządzenie jest zapisane (endpoint).
const bodyOf = (req) => {
  if (req.body && typeof req.body === 'object') return req.body;
  try {
    return JSON.parse(typeof req.body === 'string' ? req.body : '{}');
  } catch {
    return {};
  }
};
async function status(req, res, cfg) {
  // vapidNames – same nazwy zmiennych z „VAPID” widoczne dla działającego wdrożenia (bez wartości)
  const out = { missing: cfg.missing, cron: !!cfg.cronSecret, serverTime: new Date().toISOString(), vapidNames: envNames(/VAPID/), env: process.env.VERCEL_ENV || '', devices: [], thisDevice: false, checkedDevices: false };
  // Subskrypcje sprawdzalne bez kluczy VAPID – wystarczy dostęp do Supabase
  if (!cfg.supabaseUrl || !cfg.serviceKey) return json(res, 200, out);
  const token = bearer(req);
  if (!token) return json(res, 401, { error: 'Brak tokenu sesji' });
  const sb = serviceClient(cfg);
  const { data, error } = await sb.auth.getUser(token);
  if (error || !data?.user) return json(res, 401, { error: 'Nieprawidłowa sesja' });
  const { data: subs, error: e2 } = await sb.from('push_subscriptions').select('endpoint, prefs, tz, last_sent, updated_at').eq('user_id', data.user.id);
  if (e2) return json(res, 200, { ...out, tableError: /push_subscriptions/.test(e2.message || '') ? 'missing' : e2.message });
  const endpoint = String(bodyOf(req).endpoint || '');
  out.devices = (subs || []).map((x) => ({ prefs: x.prefs, tz: x.tz, lastSent: x.last_sent || {}, updatedAt: x.updated_at, current: !!endpoint && x.endpoint === endpoint }));
  out.thisDevice = out.devices.some((d) => d.current);
  out.checkedDevices = true;
  return json(res, 200, out);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Użyj POST' });
  const cfg = pushConfig();
  if (bodyOf(req).status) {
    try {
      return await status(req, res, cfg);
    } catch (e) {
      return json(res, 500, { error: e.message });
    }
  }
  if (cfg.missing.length) return json(res, 503, { error: `Powiadomienia z serwera nieskonfigurowane (brak: ${cfg.missing.join(', ')})` });
  const token = bearer(req);
  if (!token) return json(res, 401, { error: 'Brak tokenu sesji' });
  try {
    const sb = serviceClient(cfg);
    const { data, error } = await sb.auth.getUser(token);
    if (error || !data?.user) return json(res, 401, { error: 'Nieprawidłowa sesja' });
    if (bodyOf(req).dividends === true) return await dividendsNow(res, cfg, sb, data.user.id);
    const { data: subs, error: e2 } = await sb.from('push_subscriptions').select('id, endpoint, p256dh, auth').eq('user_id', data.user.id);
    if (e2) return json(res, 500, { error: e2.message });
    if (!subs?.length) return json(res, 404, { error: 'Brak subskrypcji – włącz powiadomienia z serwera na tym urządzeniu' });
    let sent = 0;
    for (const s of subs) {
      const r = await sendPush(cfg, s, { title: NOTIFY_TITLE, body: '✅ Powiadomienia z serwera działają! Będziesz na bieżąco z zadaniami i rynkiem. 📊', url: '/#/settings/notifications', tag: 'push-test' });
      if (r.ok) sent += 1;
      else if (r.gone) await sb.from('push_subscriptions').delete().eq('id', s.id);
    }
    return json(res, 200, { ok: true, sent, devices: subs.length });
  } catch (e) {
    return json(res, 500, { error: e.message });
  }
}
