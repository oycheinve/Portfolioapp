// Wspólna logika serwerowych powiadomień Web Push (Vercel). Plik z „_” nie jest publicznym endpointem.
// Zmienne środowiskowe (Vercel → Settings → Environment Variables):
//   SUPABASE_URL (albo VITE_SUPABASE_URL), SUPABASE_SERVICE_ROLE_KEY – dostęp serwera do tabel (omija RLS),
//   VAPID_PUBLIC_KEY (albo VITE_VAPID_PUBLIC_KEY), VAPID_PRIVATE_KEY, VAPID_SUBJECT (np. mailto:ty@example.com),
//   CRON_SECRET – sekret wywołań /api/push-cron (harmonogram w Supabase: pg_cron, supabase/push_subscriptions.sql).
import webpush from 'web-push';
import { EMPTY_FREE, FREE_KEY, parseFree } from '../src/lib/freePeriods.js';
import { createClient } from '@supabase/supabase-js';
import { env, envLike, supabaseServiceKey, supabaseUrl } from './_env.js';
import { fetchNews } from './news.js';
import { proxyYahoo } from './yahoo.js';
import { parseYahooChart, parseYahooDividends } from '../src/lib/prices.js';
import { computeHoldings, quoteDayChangePct } from '../src/lib/engine.js';
import { DIVIDENDS_HOUR, detectNewDividends, dividendMessage, heldDividendPositions, scheduleEvents } from '../src/lib/dividendAlerts.js';
import { NOTIFY_TITLE, articlesMessage, dueKinds, monthlySummaryMessage, weeklySummaryMessage, freshArticles, localClock, quietHour, newsDigest, newsDigestMessage, normalizePrefs, previousDay, priceAlertMessage, priceAlerts, tasksReminderMessage, unfinishedDailyTasks } from '../src/lib/notifyPlan.js';

import { deadlinesMessage, dueDeadlines } from '../src/lib/deadlines.js';
import { coachAlarms, computeCoachPill } from '../src/lib/coachAnalytics.js';
import { freshShorts, matchShorts, shortsMessage } from '../src/lib/shorts.js';
import { fetchKnfShorts } from './_lib/knf.js';
import { loadCoachRaw } from './_lib/coach.js';
import { OBSERVATION_DAYS, learningDue, observationDay, reportDue, warsawClock, warsawDay } from './_lib/coachPhase.js';
import { CRON_GAP_MIN, calendarConfigured, syncCalendar } from './_lib/calendar.js';
import { isOwnerUser } from './_lib/owner.js';
import { addDay, classifyDays, parseCalendarContext, studyStatus, upcomingDeadline } from '../src/lib/calendarCoach.js';
import { freeOnDay } from '../src/lib/freePeriods.js';
import { COACH_PAUSED } from '../src/lib/features.js';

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
  let free = EMPTY_FREE; // tryb „Wolne” – bez przypomnień o zwykłych zadaniach w dni wolne
  try {
    const p = await sb.from('portfolios').select('ui_prefs').eq('user_id', userId).maybeSingle();
    rules = JSON.parse(p.data?.ui_prefs?.['wealth-app-task-rules-v1'] || '{}') || {};
    free = parseFree(p.data?.ui_prefs?.[FREE_KEY]);
  } catch {
    rules = {};
  }
  return {
    rules,
    free,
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

// ── Nowe dywidendy (0 tokenów AI): raz dziennie od 9:00 + ręczne odświeżenie (/api/push-test { dividends: true }) ──
// Twardy budżet czasu na zapytania do Yahoo (cron ma limit 10 s): symbole bez odpowiedzi – w kolejnym przebiegu.
export const DIV_BUDGET_MS = 3000;
const DIV_PARALLEL = 5;
async function yahooDividends(symbol) {
  const r = await proxyYahoo(`/v8/finance/chart/${encodeURIComponent(symbol)}?range=1y&interval=1mo&events=div`);
  if (r.status === 404 || r.status === 400) return { events: [], currency: null }; // nieznany symbol – sprawdzony, bez dywidend
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
  return parseYahooDividends(JSON.parse(r.body));
}
// Wspólny kontekst przebiegu: pamięć zapytań (kilka urządzeń / kont z tymi samymi spółkami) i termin końcowy
export function dividendContext({ loaders = {}, budgetMs = DIV_BUDGET_MS } = {}) {
  const cache = new Map();
  const deadline = Date.now() + budgetMs;
  const fetchOne = loaders.loadDividends || yahooDividends;
  const timed = (symbol) => {
    if (!cache.has(symbol)) {
      const left = deadline - Date.now();
      cache.set(
        symbol,
        left <= 0
          ? Promise.resolve(null)
          : new Promise((res) => {
              const t = setTimeout(() => res(null), left);
              Promise.resolve(fetchOne(symbol))
                .catch(() => null)
                .then((v) => {
                  clearTimeout(t);
                  res(v);
                });
            }),
      );
    }
    return cache.get(symbol);
  };
  return {
    async histories(symbols) {
      const out = {};
      const list = [...symbols];
      let i = 0;
      await Promise.all(
        Array.from({ length: Math.min(DIV_PARALLEL, list.length) }, async () => {
          while (i < list.length) {
            const s = list[i++];
            out[s] = await timed(s);
          }
        }),
      );
      return out;
    },
  };
}
// Sprawdzenie dla jednej subskrypcji. state – portfolios.data. Zwraca { message, seen, complete }
export async function dividendCheck(state, seen, today, ctx) {
  if (!state?.trades?.length) return { message: null, seen, complete: true, positions: 0 };
  let positions;
  try {
    positions = heldDividendPositions(state, computeHoldings({ instruments: [], accounts: [], trades: [], ...state }, today, null));
  } catch {
    return { message: null, seen, complete: true, positions: 0 };
  }
  if (!positions.length) return { message: null, seen, complete: true, positions: 0 }; // bez akcji / ETF-ów – pominięte
  const hist = await ctx.histories(positions.map((p) => p.symbol));
  const checked = new Set(Object.entries(hist).filter(([, h]) => h).map(([s]) => s));
  const events = [];
  for (const [symbol, h] of Object.entries(hist)) for (const e of h?.events || []) events.push({ symbol, exDate: e.exDate, dps: e.amount, currency: h.currency, payDate: null, source: 'yahoo' });
  events.push(...scheduleEvents(state, positions));
  const r = detectNewDividends(positions, events, seen || {}, { today, checked });
  return { message: dividendMessage(r.fresh), seen: r.seen, complete: checked.size === positions.length, positions: positions.length, fresh: r.fresh.length };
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
  let divCtx = null; // kontekst dywidend – tworzony przy pierwszej należnej subskrypcji (budżet czasu od tej chwili)
  for (const sub of subs || []) {
    const prefs = normalizePrefs(sub.prefs);
    if (!prefs.enabled) continue;
    const clock = localClock(now, sub.tz || 'Europe/Warsaw');
    const kinds = dueKinds(prefs, clock, sub.last_sent || {});
    if (prefs.prices.on && (loaders.anyTime || marketWindow(now, sub.tz || 'Europe/Warsaw'))) kinds.push('prices'); // zmiany notowań – co godzinę w czasie sesji
    if (prefs.articles.on && (loaders.anyTime || !quietHour(clock.hour))) kinds.push('articles'); // nowe artykuły – co godzinę, poza nocą
    if (prefs.shorts.on && (loaders.anyTime || (clock.hour >= SHORTS_HOUR && clock.hour < 22)) && (sub.last_sent || {}).shorts !== clock.day) kinds.push('shorts'); // rejestr KNF – raz dziennie
    if (prefs.dividends.on && (loaders.anyTime || (clock.hour >= DIVIDENDS_HOUR && clock.hour < 21)) && (sub.last_sent || {}).dividends !== clock.day) kinds.push('dividends'); // nowe dywidendy – raz dziennie
    // Ślad przebiegu harmonogramu (diagnostyka w aplikacji: „serwer ostatnio sprawdzał …”)
    const lastSent = { ...(sub.last_sent || {}), checked: now.toISOString() };
    if (!kinds.length) {
      if (!dry) await sb.from('push_subscriptions').update({ last_sent: lastSent }).eq('id', sub.id);
      continue;
    }
    for (const kind of kinds) {
      let msg = null;
      let keepDue = false; // dywidendy: część symboli bez odpowiedzi – dzień nieoznaczony (dokończenie w kolejnym przebiegu)
      if (kind === 'tasks') {
        if (!taskCache.has(sub.user_id)) taskCache.set(sub.user_id, await loadTasks(sub.user_id));
        msg = tasksReminderMessage(unfinishedDailyTasks(taskCache.get(sub.user_id), clock.day, taskCache.get(sub.user_id).rules || {}, taskCache.get(sub.user_id).free || EMPTY_FREE));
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
      } else if (kind === 'dividends') {
        // Nowe dywidendy spółek / ETF-ów z portfela: baseline przy pierwszym sprawdzeniu, klucze w last_sent.divSeen
        if (!stateCache.has(sub.user_id)) stateCache.set(sub.user_id, await loadState(sub.user_id));
        divCtx ||= dividendContext({ loaders });
        const r = await dividendCheck(stateCache.get(sub.user_id), lastSent.divSeen, clock.day, divCtx);
        if (r.positions) lastSent.divSeen = r.seen;
        msg = r.message;
        // Część symboli bez odpowiedzi Yahoo w budżecie czasu – dzień nieoznaczony, reszta w kolejnym przebiegu
        keepDue = !r.complete;
        if (keepDue && !msg) continue;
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
      if (kind !== 'prices' && kind !== 'articles' && !keepDue) lastSent[kind] = clock.day;
      report.push(entry);
    }
    if (!dry && !report.some((e) => e.sub === sub.id && e.removed)) {
      await sb.from('push_subscriptions').update({ last_sent: lastSent }).eq('id', sub.id);
    }
  }
  try {
    report.push(...(await calendarCronSync({ sb, now, dry, loaders })));
  } catch (e) {
    report.push({ kind: 'calendar-sync', error: e.message });
  }
  // Trener wstrzymany (src/lib/features.js) – bez alarmów, przypomnień i kroków AI w cronie
  if (!COACH_PAUSED || loaders.coachForce) {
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
  }
  return report;
}

// ── Kalendarz iCal właściciela (co godzinę, bez AI): wycinek wydarzeń + zadania z prefiksów „! ” / „T: ”.
// Tylko gdy GOOGLE_CALENDAR_ICS_URL jest ustawiona; konto musi być właścicielem (OWNER_EMAIL, adres potwierdzony).
export async function calendarCronSync({ sb, now, dry, loaders }) {
  const out = [];
  if (!loaders.calendarSync && !calendarConfigured()) return out;
  const ids = new Set();
  for (const t of ['owner_calendar_cache', 'owner_coach_profile']) {
    const { data } = await sb.from(t).select('user_id');
    for (const r of data || []) ids.add(r.user_id);
  }
  for (const userId of ids) {
    if (!loaders.calendarSync) {
      const { data: u } = await sb.auth.admin.getUserById(userId);
      if (!isOwnerUser(u?.user)) continue;
    }
    if (dry) {
      out.push({ kind: 'calendar-sync', user: userId, dry: true });
      continue;
    }
    const r = await (loaders.calendarSync || ((id) => syncCalendar(sb, id, { minGapMin: CRON_GAP_MIN, now })))(userId);
    out.push({ kind: 'calendar-sync', user: userId, ok: r.ok, skipped: r.skipped, events: r.events, created: r.created, updated: r.updated, removed: r.removed, error: r.error });
  }
  return out;
}

// ── Strażnik Trenera (0 wywołań AI w cronie): konto właściciela, raz dziennie 18:00–20:59 ──
// Bez sztywnych przypomnień o dniu wykonania zadań (zadania tygodniowe można robić w dowolny dzień). Alarmy wymagające
// komentarza AI (tylko faza „active”) → osobny endpoint /api/coach-intervention (CRON_SECRET, fastFail), bez czekania
// na odpowiedź modelu. Kalendarz: dzień „Wyjazd” wycisza alarmy; w mieście bazowym – jedno przypomnienie o terminie
// (Kolokwium / Deadline za 1–3 dni) przy nauce nieodhaczonej od ≥ 2 dni (stały tekst, 0 tokenów, raz na termin).
const GUARD_COOLDOWN_H = 60;
async function coachGuard({ cfg, sb, now, dry, loaders, subs, send }) {
  const out = [];
  const { data: owners, error } = await sb.from('owner_coach_profile').select('user_id, coach_phase, interventions_on, last_intervention_at, guard_state');
  if (error || !owners?.length) return out;
  for (const o of owners) {
    const mine = subs.filter((s) => s.user_id === o.user_id && normalizePrefs(s.prefs).enabled);
    if (!mine.length) continue;
    const active = o.coach_phase === 'active';
    const clock = localClock(now, mine[0].tz || 'Europe/Warsaw');
    if (!loaders.anyTime && (clock.hour < 18 || clock.hour >= 21)) continue;
    if (o.guard_state?.day === clock.day) continue;
    if (!active && !loaders.loadCoachRaw && !calendarConfigured()) continue; // bez kalendarza – jak dotąd tylko faza „active”
    const raw = await (loaders.loadCoachRaw || loadCoachRaw)(sb, o.user_id, { days: 70 });
    // Poza fazą „active” – tylko przypomnienie z kalendarza (gdy jest wycinek)
    if (!active && !raw.calendar) continue;
    const pill = computeCoachPill(raw, { now });
    // Bez przypomnień „zwykle dziś robisz…” – dni z Planera / historii są orientacyjne, nie terminy
    const entry = { kind: 'coach-guard', user: o.user_id, day: clock.day, alarms: [] };
    const alarms = active ? coachAlarms(pill, now).filter((a) => a.ai) : [];
    entry.alarms = alarms.map((a) => a.id);
    if (pill.calendar?.today?.trip) entry.calendarTrip = true;
    const cooled = !o.last_intervention_at || now.getTime() - new Date(o.last_intervention_at).getTime() >= GUARD_COOLDOWN_H * 3600000;
    if (alarms.length && o.interventions_on !== false && cooled && !dry) {
      // Wywołanie bez czekania na AI (1,5 s na wysłanie zapytania) – endpoint kończy pracę jako osobna funkcja
      const call = loaders.callIntervention || ((body) => fetch(`${cfg.baseUrl}/api/coach-intervention`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.cronSecret}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(1500) }));
      if (cfg.baseUrl || loaders.callIntervention) await Promise.resolve(call({ userId: o.user_id, alarms, notes: String(pill.finance.manualExpenseNotes || '').slice(0, 500) })).catch(() => {});
      entry.intervention = true;
    }
    const reminders = { ...(o.guard_state?.deadlineReminders || {}) };
    const dl = !entry.intervention && o.interventions_on !== false ? deadlineReminder(raw, clock.day, reminders) : null;
    if (dl) {
      entry.deadline = { inDays: dl.inDays, msg: dl.message };
      if (!dry) {
        for (const s of mine) {
          const r = await send(s, dl.message);
          if (r?.ok) entry.deadline.sent = (entry.deadline.sent || 0) + 1;
        }
      }
      reminders[dl.key] = clock.day;
    }
    // Pamięć przypomnień – ostatnie 30 terminów
    const keptReminders = Object.fromEntries(Object.entries(reminders).sort((a, b) => String(b[1]).localeCompare(String(a[1]))).slice(0, 30));
    if (!dry) await sb.from('owner_coach_profile').update({ guard_state: { ...(o.guard_state || {}), day: clock.day, alarms: entry.alarms, deadlineReminders: keptReminders } }).eq('user_id', o.user_id);
    out.push(entry);
  }
  return out;
}

// Przypomnienie o terminie z kalendarza (null – brak powodu). Warunki: kalendarz jest, dziś nie „Wyjazd” i nie okres
// „Wolne”, Kolokwium / Deadline za 1–3 dni, nawyk nauki śledzony i nieodhaczony od ≥ 2 kolejnych dni, termin bez
// wcześniejszego przypomnienia
export function deadlineReminder(raw, today, sent = {}) {
  if (!raw?.calendar?.events) return null;
  const ctx = parseCalendarContext(raw.calendar.context || {});
  const labels = classifyDays(raw.calendar.events, ctx, today, addDay(today, 3));
  if (labels[today]?.label === 'trip' || freeOnDay(today, raw.free || EMPTY_FREE)) return null;
  const dl = upcomingDeadline(labels, today, 3);
  if (!dl) return null;
  const key = `${dl.id || dl.name}|${dl.day}`;
  if (sent[key]) return null;
  const study = studyStatus(raw.tasks, raw.rules || {}, today, ctx.study, raw.free || EMPTY_FREE);
  if (!study.tracked || study.missedDays < 2) return null;
  const when = dl.inDays === 1 ? 'Jutro' : `Za ${dl.inDays} dni`;
  return {
    key,
    inDays: dl.inDays,
    message: { title: `📚 ${when}: ${dl.name}`.slice(0, 60), body: `Nauka nieodhaczona od ${study.missedDays} dni. Krótka sesja dziś (np. 25 min) zdejmie presję przed terminem.`, url: '/#/tasks', tag: 'coach-deadline' },
  };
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
