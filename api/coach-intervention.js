// /api/coach-intervention (POST) – proaktywna interwencja Trenera AI: jedno krótkie powiadomienie Web Push.
// Wywoływany WYŁĄCZNIE przez strażnika w api/push-cron.js (nagłówek „Authorization: Bearer <CRON_SECRET>”), osobno
// od głównej pętli crona – cron nie czeka na AI. Treść: { userId, alarms: [{ id, text }] }.
// Zabezpieczenia: CRON_SECRET, konto musi być właścicielem (OWNER_EMAIL, adres potwierdzony), faza „active”,
// włączone interwencje, cooldown 60 h od ostatniej interwencji, dzienny bezpiecznik AI (tryb fastFail < 10 s).
import { bearer, json, pushConfig, sendPush, serviceClient } from './_push.js';
import { isOwnerUser } from './_lib/owner.js';
import { interventionMessage, memoryProfile } from './_lib/coach.js';

export const COOLDOWN_H = 60; // 48–72 h
export const config = { maxDuration: 15 };

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body || '{}');
  let raw = '';
  for await (const chunk of req) raw += chunk;
  return JSON.parse(raw || '{}');
}

export default async function handler(req, res) {
  const cfg = pushConfig();
  if (!cfg.cronSecret || bearer(req) !== cfg.cronSecret) return json(res, 401, { error: 'Brak uprawnień' });
  if (req.method !== 'POST') return json(res, 405, { error: 'Użyj POST' });
  if (cfg.missing.length) return json(res, 503, { error: `Brak zmiennych: ${cfg.missing.join(', ')}` });
  const sb = serviceClient(cfg);
  try {
    const body = await readBody(req);
    const userId = String(body?.userId || '');
    const alarms = (Array.isArray(body?.alarms) ? body.alarms : []).slice(0, 4).map((a) => ({ id: String(a?.id || '').slice(0, 40), text: String(a?.text || '').slice(0, 200) }));
    if (!userId || !alarms.length) return json(res, 400, { error: 'Brak danych' });
    const { data: u } = await sb.auth.admin.getUserById(userId);
    if (!isOwnerUser(u?.user)) return json(res, 403, { error: 'Brak dostępu' });
    const { data: row } = await sb.from('owner_coach_profile').select('coach_phase, interventions_on, last_intervention_at').eq('user_id', userId).maybeSingle();
    if (row?.coach_phase !== 'active' || row.interventions_on === false) return json(res, 200, { skipped: 'wyłączone / rozruch' });
    if (row.last_intervention_at && Date.now() - new Date(row.last_intervention_at).getTime() < COOLDOWN_H * 3600000) return json(res, 200, { skipped: 'cooldown' });
    // Znacznik od razu – równoległe wywołania nie wyślą drugiej interwencji
    await sb.from('owner_coach_profile').update({ last_intervention_at: new Date().toISOString() }).eq('user_id', userId);
    const msg = await interventionMessage(userId, alarms, await memoryProfile(sb, userId), String(body?.notes || '').slice(0, 500));
    const { data: subs } = await sb.from('push_subscriptions').select('id, endpoint, p256dh, auth, prefs').eq('user_id', userId);
    let sent = 0;
    for (const s of subs || []) {
      if (s.prefs?.enabled === false) continue;
      const r = await sendPush(cfg, s, { title: `🧭 ${msg.title || 'Trener'}`, body: msg.body, url: '/#/coach', tag: 'coach' });
      if (r.ok) sent += 1;
    }
    await sb.from('owner_ai_memory').insert({ user_id: userId, kind: 'intervention', topic: alarms.map((a) => a.id).join(','), content: `${msg.title}: ${msg.body}`.slice(0, 600) });
    return json(res, 200, { ok: true, sent });
  } catch (e) {
    return json(res, e.status === 429 ? 429 : 500, { error: e.message });
  }
}
