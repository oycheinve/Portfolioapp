// Wspólna logika serwerowych powiadomień Web Push (Vercel). Plik z „_” nie jest publicznym endpointem.
// Zmienne środowiskowe (Vercel → Settings → Environment Variables):
//   SUPABASE_URL (albo VITE_SUPABASE_URL), SUPABASE_SERVICE_ROLE_KEY – dostęp serwera do tabel (omija RLS),
//   VAPID_PUBLIC_KEY (albo VITE_VAPID_PUBLIC_KEY), VAPID_PRIVATE_KEY, VAPID_SUBJECT (np. mailto:ty@example.com),
//   CRON_SECRET – sekret wywołań /api/push-cron (harmonogram w Supabase: pg_cron, supabase/push_subscriptions.sql).
import webpush from 'web-push';
import { createClient } from '@supabase/supabase-js';
import { env, envLike, supabaseServiceKey, supabaseUrl } from './_env.js';
import { fetchNews } from './news.js';
import { proxyYahoo } from './yahoo.js';
import { parseYahooChart } from '../src/lib/prices.js';
import { quoteDayChangePct } from '../src/lib/engine.js';
import { NOTIFY_TITLE, articlesMessage, dueKinds, monthlySummaryMessage, weeklySummaryMessage, freshArticles, localClock, quietHour, newsDigest, newsDigestMessage, normalizePrefs, previousDay, priceAlertMessage, priceAlerts, tasksReminderMessage, unfinishedDailyTasks } from '../src/lib/notifyPlan.js';

import { deadlinesMessage, dueDeadlines } from '../src/lib/deadlines.js';
import { coachAlarms, computeCoachPill } from '../src/lib/coachAnalytics.js';
import { weekId } from '../src/lib/weeklyTasks.js';
import { freshShorts, matchShorts, shortsMessage } from '../src/lib/shorts.js';
import { fetchKnfShorts } from './_lib/knf.js';
import { loadCoachRaw } from './_lib/coach.js';
import { OBSERVATION_DAYS, learningDue, observationDay, reportDue, warsawClock, warsawDay } from './_lib/coachPhase.js';

const MAX_TOPICS = 30; // spółki z portfela (do 15) + Twoje frazy z Newsów
const SHORTS_HOUR = 17; // rejestr KNF aktualizowany w ciągu dnia – sprawdzenie od 17:00 (do 21:59), raz dziennie

export function pushConfig() {
  const cfg = {
    supabaseUrl: supabaseUrl(),
    serviceKey: supabaseServiceKey(),
    vapidPublic: env('VAPID_PUBLIC_KEY', 'VITE_VAPID_PUBLIC_KEY') || envLike(/VAPID.*PUB|PUB.*VAPID/),
    vapidPrivate: env('VAPID_PRIVATE_KEY') || envLike(/VAPID.*PRIV|PRIV.*VAPID/),
    vapidSubject: env('VAPID_SUBJECT') || 'mailto:admin@example.com',
    cronSecret: env('CRON_SECRET'),
  };
  const missing = [
    !cfg.supabaseUrl && 'SUPABASE_URL',
    !cfg.serviceKey && 'SUPABASE_SERVICE_ROLE_KEY',
    !cfg.vapidPublic && 'VAPID_PUBLIC_KEY',
    !cfg.vapidPrivate && 'VAPID_PRIVATE_KEY',
  ].filter(Boolean);
  return { ...cfg, missing };
}

export function serviceClient(cfg) {
  return createClient(cfg.supabaseUrl, cfg.serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
}

let vapidSet = '';
export async function sendPush(cfg, sub, message) {
  if (vapidSet !== cfg.vapidPublic) {
    webpush.setVapidDetails(cfg.vapidSubject, cfg.vapidPublic, cfg.vapidPrivate);
    vapidSet = cfg.vapidPublic;
  }
  try {
    await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(message), { TTL: 6 * 3600, urgency: 'normal' });
    return { ok: true };
  } catch (e) {
    // 404 / 410 – subskrypcja wygasła (odinstalowana aplikacja, cofnięta zgoda) – do usunięcia
    return { ok: false, gone: e.statusCode === 404 || e.statusCode === 410, error: e.statusCode ? `HTTP ${e.statusCode}` : e.message };
  }
}

async function loadDailyTasks(sb, userId) {
  const [t, l] = await Promise.all([
    sb.from('daily_tasks').select('id, title, is_recurring, day, archived_day').eq('user_id', userId),
    sb.from('daily_task_logs').select('task_id, day').eq('user_id', userId),
  ]);
  if (t.error || l.error) return { tasks: [], logs: [] }; // brak tabel zadań dziennych – brak przypomnienia
  // Reguły cykliczności (np. co 3 dni) z ustawień konta (ui_prefs) – przypomnienie tylko w zaplanowane dni
  let rules = {};
  try {
    const p = await sb.from('portfolios').select('ui_prefs').eq('user_id', userId).maybeSingle();
    rules = JSON.parse(p.data?.ui_prefs?.['wealth-app-task-rules-v1'] || '{}') || {};
  } catch {
    rules = {};
  }
  return {
    rules,
    tasks: (t.data || []).map((r) => ({ id: r.id, title: r.title, isRecurring: r.is_recurring, day: r.day, archivedDay: r.archived_day })),
    logs: (l.data || []).map((r) => ({ taskId: r.task_id, day: r.day })),
  };
}

// Dane portfela użytkownika (portfolios.data) – alerty terminów; brak wiersza – brak alertów
async function loadPortfolio(sb, userId) {
  const { data, error } = await sb.from('portfolios').select('data').eq('user_id', userId).maybeSingle();
  return error ? null : data?.data || null;
}

async function loadNews(watch) {
  const topics = (Array.isArray(watch) ? watch : []).filter((t) => t?.id && t?.query).slice(0, MAX_TOPICS);
  const items = [];
  for (let i = 0; i < topics.length; i += 3) {
    // _topic – z którego tematu pochodzi artykuł (nowe artykuły: fraza liczy się bez klasyfikacji podmiotu)
    const batch = await Promise.all(topics.slice(i, i + 3).map((t) => fetchNews(t.query, t.symbol).then((r) => (r.body?.items || []).map((x) => ({ ...x, _topic: t.id }))).catch(() => [])));
    items.push(...batch.flat());
  }
  return { topics, items };
}

// Dzisiejsza zmiana notowania symbolu (Yahoo / Stooq przez ten sam pośrednik co aplikacja); null – brak danych
async function quoteChange(symbol, now) {
  if (!symbol) return null;
  try {
    const r = await proxyYahoo(`/v8/finance/chart/${encodeURIComponent(symbol)}?range=5d&interval=1d`);
    if (r.status !== 200) return null;
    const q = parseYahooChart(JSON.parse(r.body));
    return quoteDayChangePct(q, now);
  } catch {
    return null;
  }
}

async function loadChanges(watch, now, cache) {
  const topics = (Array.isArray(watch) ? watch : []).filter((t) => t?.id && t?.symbol).slice(0, MAX_TOPICS);
  // Po 4 symbole naraz (wspólna pamięć między subskrypcjami w jednym przebiegu)
  const todo = [...new Set(topics.map((t) => t.symbol))].filter((s) => !cache.has(s));
  for (let i = 0; i < todo.length; i += 4) {
    const chunk = todo.slice(i, i + 4);
    const res = await Promise.all(chunk.map((s) => quoteChange(s, now)));
    chunk.forEach((s, j) => cache.set(s, res[j]));
  }
  return topics
    .map((t) => ({ id: t.id, label: t.label, title: t.title || t.label, pct: cache.get(t.symbol) }))
    .filter((c) => Number.isFinite(c.pct));
}

// Sesje giełdowe: dni robocze 9:00–22:00 w strefie użytkownika (GPW, giełdy europejskie i sesja w USA)
function marketWindow(now, timeZone) {
  try {
    const wd = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(now);
    const { hour } = localClock(now, timeZone);
    return wd !== 'Sat' && wd !== 'Sun' && hour >= 9 && hour < 22;
  } catch {
    return true;
  }
}

// Przegląd wszystkich subskrypcji: co jest należne o tej godzinie (strefa użytkownika), treść i wysyłka.
// dry – bez wysyłki i bez zapisu last_sent (podgląd planu). Zwraca raport.
export async function runPushCron({ cfg, sb, now = new Date(), dry = false, loaders = {} }) {
  const loadTasks = loaders.loadTasks || ((userId) => loadDailyTasks(sb, userId));
  // Wiadomości pobierane raz na przebieg dla tej samej listy tematów (raport + nowe artykuły, kilka urządzeń)
  const newsCache = new Map();
  const loadNewsFn = (w) => {
    const k = JSON.stringify(w || []);
    if (!newsCache.has(k)) newsCache.set(k, (loaders.loadNews || loadNews)(w));
    return newsCache.get(k);
  };
  const send = loaders.send || ((sub, msg) => sendPush(cfg, sub, msg));
  const quoteCache = new Map();
  const loadChangesFn = loaders.loadChanges || ((watch) => loadChanges(watch, now, quoteCache));
  // Rejestr krótkich pozycji KNF – jedno pobranie na przebieg (wspólne dla wszystkich subskrypcji)
  let shortsP = null;
  const loadShortsFn = () => (shortsP ||= (loaders.loadShorts || fetchKnfShorts)().then((r) => r.positions));
  const { data: subs, error } = await sb.from('push_subscriptions').select('id, user_id, endpoint, p256dh, auth, prefs, watch, tz, last_sent');
  if (error) throw new Error(error.message);
  const report = [];
  const taskCache = new Map();
  const stateCache = new Map();
  const loadState = loaders.loadPortfolio || ((userId) => loadPortfolio(sb, userId));
  for (const sub of subs || []) {
    const prefs = normalizePrefs(sub.prefs);
    if (!prefs.enabled) continue;
    const clock = localClock(now, sub.tz || 'Europe/Warsaw');
    const kinds = dueKinds(prefs, clock, sub.last_sent || {});
    if (prefs.prices.on && (loaders.anyTime || marketWindow(now, sub.tz || 'Europe/Warsaw'))) kinds.push('prices'); // zmiany notowań – co godzinę w czasie sesji
    if (prefs.articles.on && (loaders.anyTime || !quietHour(clock.hour))) kinds.push('articles'); // nowe artykuły – co godzinę, poza nocą
    if (prefs.shorts.on && (loaders.anyTime || (clock.hour >= SHORTS_HOUR && clock.hour < 22)) && (sub.last_sent || {}).shorts !== clock.day) kinds.push('shorts'); // rejestr KNF – raz dziennie
    // Ślad przebiegu harmonogramu (diagnostyka w aplikacji: „serwer ostatnio sprawdzał …”)
    const lastSent = { ...(sub.last_sent || {}), checked: now.toISOString() };
    if (!kinds.length) {
      if (!dry) await sb.from('push_subscriptions').update({ last_sent: lastSent }).eq('id', sub.id);
      continue;
    }
    for (const kind of kinds) {
      let msg = null;
      if (kind === 'tasks') {
        if (!taskCache.has(sub.user_id)) taskCache.set(sub.user_id, await loadTasks(sub.user_id));
        msg = tasksReminderMessage(unfinishedDailyTasks(taskCache.get(sub.user_id), clock.day, taskCache.get(sub.user_id).rules || {}));
      } else if (kind === 'news') {
        const { topics: all, items } = await loadNewsFn(sub.watch);
        const topics = all.filter((t) => !String(t.id).startsWith('custom:')); // raport – tylko spółki z portfela (jak dotąd)
        msg = topics.length ? newsDigestMessage(newsDigest(items, topics, previousDay(clock.day), sub.tz), prefs.news.min) : null;
      } else if (kind === 'weekly') {
        msg = weeklySummaryMessage();
      } else if (kind === 'monthly') {
        msg = monthlySummaryMessage(clock.day);
      } else if (kind === 'deadlines') {
        // Daty graniczne (0 tokenów): jeden odczyt portfela na użytkownika w przebiegu, deduplikacja w last_sent
        if (!stateCache.has(sub.user_id)) stateCache.set(sub.user_id, await loadState(sub.user_id));
        const { alerts, sent } = dueDeadlines(stateCache.get(sub.user_id) || {}, clock.day, lastSent.deadlineKeys || {}, prefs.deadlines);
        lastSent.deadlineKeys = sent;
        msg = deadlinesMessage(alerts);
      } else if (kind === 'articles') {
        const { topics, items } = await loadNewsFn(sub.watch);
        const { fresh, state } = freshArticles(items, topics, lastSent.articles, now);
        lastSent.articles = state;
        msg = articlesMessage(fresh);
        if (!msg) continue; // brak nowych – bez wpisu w raporcie
      } else if (kind === 'shorts') {
        // Krótkie pozycje ≥ 0,5% na spółkach z portfela: nowa pozycja albo wzrost o ≥ 0,1 pkt proc. (stan w last_sent.shortsSeen)
        const held = (sub.watch || []).filter((t) => t && !String(t.id).startsWith('custom:')).map((t) => ({ key: t.id, ticker: t.label, name: t.title, symbol: t.symbol }));
        let positions;
        try {
          positions = await loadShortsFn();
        } catch (e) {
          report.push({ sub: sub.id, user: sub.user_id, kind, error: e.message });
          continue; // KNF niedostępny – kolejna próba w następnym przebiegu
        }
        const { fresh, state } = freshShorts(matchShorts(positions, held), lastSent.shortsSeen || {});
        lastSent.shortsSeen = state;
        msg = shortsMessage(fresh, NOTIFY_TITLE);
      } else if (kind === 'prices') {
        const { alerts, state } = priceAlerts(await loadChangesFn(sub.watch), prefs.prices.threshold, lastSent.prices, clock.day);
        msg = priceAlertMessage(alerts);
        lastSent.prices = state;
        if (!msg) continue; // bez przekroczeń – bez wpisu w raporcie
      }
      const entry = { sub: sub.id, user: sub.user_id, kind, day: clock.day, hour: clock.hour, message: msg };
      if (msg && !dry) {
        const r = await send(sub, msg);
        entry.sent = r.ok;
        if (!r.ok) entry.error = r.error;
        if (r.gone) {
          await sb.from('push_subscriptions').delete().eq('id', sub.id);
          entry.removed = true;
          break;
        }
      }
      // Odnotowanie także bez treści (np. wszystkie zadania wykonane) – kolejne sprawdzenie dopiero następnego dnia
      if (kind !== 'prices' && kind !== 'articles') lastSent[kind] = clock.day;
      report.push(entry);
    }
    if (!dry && !report.some((e) => e.sub === sub.id && e.removed)) {
      await sb.from('push_subscriptions').update({ last_sent: lastSent }).eq('id', sub.id);
    }
  }
  try {
    report.push(...(await coachGuard({ cfg, sb, now, dry, loaders, subs: subs || [], send })));
  } catch (e) {
    report.push({ kind: 'coach-guard', error: e.message });
  }
  try {
    report.push(...(await coachTickGuard({ cfg, sb, now, dry, loaders })));
  } catch (e) {
    report.push({ kind: 'coach-tick', error: e.message });
  }
  return report;
}

// ── Strażnik Trenera (0 wywołań AI w cronie): konto właściciela w fazie „active”, raz dziennie 18:00–20:59 ──
// Szybkie przypomnienie bez AI: zadanie tygodniowe nieodhaczone w dniu, w którym zwykle je robisz. Alarmy wymagające
// komentarza AI → osobny endpoint /api/coach-intervention (CRON_SECRET, fastFail), bez czekania na odpowiedź modelu.
const GUARD_COOLDOWN_H = 60;
async function coachGuard({ cfg, sb, now, dry, loaders, subs, send }) {
  const out = [];
  const { data: owners, error } = await sb.from('owner_coach_profile').select('user_id, coach_phase, interventions_on, last_intervention_at, guard_state').eq('coach_phase', 'active');
  if (error || !owners?.length) return out;
  for (const o of owners) {
    const mine = subs.filter((s) => s.user_id === o.user_id && normalizePrefs(s.prefs).enabled);
    if (!mine.length) continue;
    const clock = localClock(now, mine[0].tz || 'Europe/Warsaw');
    if (!loaders.anyTime && (clock.hour < 18 || clock.hour >= 21)) continue;
    if (o.guard_state?.day === clock.day) continue;
    const raw = await (loaders.loadCoachRaw || loadCoachRaw)(sb, o.user_id, { days: 70 });
    const pill = computeCoachPill(raw, { now });
    const dow = (new Date(`${clock.day}T12:00:00Z`).getUTCDay() + 6) % 7;
    const wk = weekId(new Date(`${clock.day}T12:00:00`));
    const doneWeek = new Set(raw.tasks.weekly.logs.filter((l) => l.weekId === wk).map((l) => l.taskId));
    const due = raw.tasks.weekly.tasks.filter((t) => pill.tasks.typicalWeeklyDow[t.id] === dow && !doneWeek.has(t.id) && (t.isRecurring || t.weekId === wk));
    const entry = { kind: 'coach-guard', user: o.user_id, day: clock.day, reminders: due.length, alarms: [] };
    if (due.length) {
      const msg = { title: 'FinTrack 🧭 Zwykle dziś', body: `Zwykle właśnie dziś robisz: ${due.slice(0, 3).map((t) => t.title).join(', ')} – jeszcze nieodhaczone w tym tygodniu.`, url: '/#/tasks', tag: 'coach-reminder' };
      entry.message = msg;
      if (!dry) for (const s of mine) await send(s, msg);
    }
    const alarms = coachAlarms(pill, now).filter((a) => a.ai);
    entry.alarms = alarms.map((a) => a.id);
    const cooled = !o.last_intervention_at || now.getTime() - new Date(o.last_intervention_at).getTime() >= GUARD_COOLDOWN_H * 3600000;
    if (alarms.length && o.interventions_on !== false && cooled && !dry) {
      // Wywołanie bez czekania na AI (1,5 s na wysłanie zapytania) – endpoint kończy pracę jako osobna funkcja
      const call = loaders.callIntervention || ((body) => fetch(`${cfg.baseUrl}/api/coach-intervention`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.cronSecret}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(1500) }));
      if (cfg.baseUrl || loaders.callIntervention) await Promise.resolve(call({ userId: o.user_id, alarms, notes: String(pill.finance.manualExpenseNotes || '').slice(0, 500) })).catch(() => {});
      entry.intervention = true;
    }
    if (!dry) await sb.from('owner_coach_profile').update({ guard_state: { ...(o.guard_state || {}), day: clock.day, alarms: entry.alarms } }).eq('user_id', o.user_id);
    out.push(entry);
  }
  return out;
}

// ── Trener w tle (co godzinę, 7:00–21:59 w Polsce, bez otwierania aplikacji): gdy coś jest należne – przejście do
// nauki, paczka nauki (co ~24 h) albo raport tygodnia (niedziela od 18:00 / zaległy w poniedziałek) – osobna funkcja
// /api/coach-intervention { tick: true } (AI poza cronem). Niezależnie od subskrypcji push.
export async function coachTickGuard({ cfg, sb, now, dry, loaders }) {
  const out = [];
  const { hour } = warsawClock(now);
  if (!loaders.anyTime && (hour < 7 || hour >= 22)) return out;
  const { data: owners, error } = await sb.from('owner_coach_profile').select('user_id, coach_phase, observation_started_at, learning_started_at, learning_day, last_learning_at, last_report_at, guard_state');
  if (error || !owners?.length) return out;
  const today = warsawDay(now);
  for (const o of owners) {
    const observing = !o.learning_started_at;
    const phase = observing ? 'observing' : Number(o.learning_day) >= 7 ? 'active' : 'learning';
    // obserwacja po 21 dniach – sprawdzenie próbki raz dziennie
    const due = phase === 'observing' ? observationDay(o, today) > OBSERVATION_DAYS && o.guard_state?.tickDay !== today : phase === 'learning' ? learningDue(o, now) : reportDue(o, now);
    if (!due) continue;
    const entry = { kind: 'coach-tick', user: o.user_id, phase };
    if (!dry) {
      if (phase === 'observing') await sb.from('owner_coach_profile').update({ guard_state: { ...(o.guard_state || {}), tickDay: today } }).eq('user_id', o.user_id);
      const call = loaders.callIntervention || ((body) => fetch(`${cfg.baseUrl}/api/coach-intervention`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.cronSecret}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(1500) }));
      if (cfg.baseUrl || loaders.callIntervention) await Promise.resolve(call({ tick: true, userId: o.user_id })).catch(() => {});
      entry.called = true;
    }
    out.push(entry);
  }
  return out;
}

export function bearer(req) {
  const h = req.headers?.authorization || req.headers?.Authorization || '';
  return String(h).replace(/^Bearer\s+/i, '').trim();
}

export function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}
