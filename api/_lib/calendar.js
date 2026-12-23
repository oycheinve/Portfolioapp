// Kalendarz właściciela (Google / Samsung przez tajny link iCal) – WYŁĄCZNIE serwer. Adres: zmienna środowiskowa
// GOOGLE_CALENDAR_ICS_URL (Vercel; nigdy z prefiksem VITE_, nigdy w kodzie aplikacji ani w repozytorium).
// Synchronizacja (otwarcie aplikacji przez /api/calendar-sync i cron /api/push-cron co godzinę):
//   1. pobranie i parsowanie .ics (api/_lib/ical.js) – wycinek: 30 dni wstecz + 14 dni naprzód, do 500 wystąpień,
//   2. zapis wycinka w public.owner_calendar_cache (supabase/owner_calendar.sql; RLS bez polityk – tylko serwer),
//   3. zadania z prefiksów (0 tokenów AI): „! ” → jednorazowe zadanie dzienne na dzień wydarzenia, „T: ” → jednorazowe
//      zadanie tygodniowe na tydzień wydarzenia. Deduplikacja po calendar_event_uid (UID wydarzenia; dla serii
//      „UID|dzień”): zmiana godziny / tytułu aktualizuje zadanie, odhaczone zadanie nie traci zaliczenia.
// Brak zmiennej albo chwilowa niedostępność Google – bez błędów: aplikacja i Trener działają na ostatnim wycinku / bez niego.
import { env } from '../_env.js';
import { addDaysIso, expandEvents, parseIcs, warsawDayOf } from './ical.js';
import { taskPrefix } from '../../src/lib/calendarCoach.js';
import { weekId } from '../../src/lib/weeklyTasks.js';

export const PAST_DAYS = 30;
export const AHEAD_DAYS = 14;
export const MAX_EVENTS = 500;
const FETCH_MS = 8000;
const MAX_BYTES = 3_000_000;
export const MIN_GAP_MIN = 15; // otwarcie aplikacji: nie częściej niż co 15 min
export const CRON_GAP_MIN = 50; // cron: raz na godzinę

// Domyślny kontekst parsera (do edycji w „Mój Profil i Strategia”; tylko serwer i konto właściciela)
export const DEFAULT_CALENDAR_CONTEXT = {
  baseCity: 'Wrocław',
  relaxedPlaces: 'Płock = dom rodzinny / luźniej\nGdańsk = wyjazd do dziewczyny / tryb luźny',
  heavyKeywords: 'kolokwium, egzamin, zaliczenie, projekt, oddanie, praca',
  studyKeywords: 'nauka, uczyć, powtórka, powtórzyć, fiszki',
};
const LIMITS = { baseCity: 60, relaxedPlaces: 1500, heavyKeywords: 800, studyKeywords: 400 };
export function cleanContext(input = {}, base = DEFAULT_CALENDAR_CONTEXT) {
  const out = { ...base };
  for (const [k, n] of Object.entries(LIMITS)) if (k in (input || {})) out[k] = String(input[k] ?? '').slice(0, n);
  return out;
}

export const icsUrl = () => env('GOOGLE_CALENDAR_ICS_URL').replace(/^webcal:\/\//i, 'https://');
export const calendarConfigured = () => /^https:\/\//i.test(icsUrl());

const missing = (e) => ['42P01', 'PGRST205', '42703', 'PGRST204'].includes(e?.code) || /does not exist|could not find/i.test(e?.message || '');

export async function loadCalendarRow(db, userId) {
  const { data, error } = await db.from('owner_calendar_cache').select('user_id, events, context, synced_at, status, error, stats').eq('user_id', userId).maybeSingle();
  if (error) {
    if (missing(error)) return { missingTable: true };
    throw error;
  }
  return data || null;
}

// Wycinek do kontekstu Trenera (null – kalendarz nieskonfigurowany, brak tabeli albo jeszcze bez synchronizacji)
export async function calendarForCoach(db, userId) {
  if (!calendarConfigured()) return null;
  try {
    const row = await loadCalendarRow(db, userId);
    if (!row || row.missingTable || !Array.isArray(row.events)) return null;
    return { events: row.events, context: cleanContext(row.context || {}), syncedAt: row.synced_at };
  } catch {
    return null;
  }
}

async function fetchIcs(url, fetcher = fetch) {
  const res = await fetcher(url, { headers: { Accept: 'text/calendar, text/plain;q=0.8' }, redirect: 'follow', signal: AbortSignal.timeout(FETCH_MS) });
  if (!res.ok) throw new Error(`kalendarz odpowiedział HTTP ${res.status}`);
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new Error('plik kalendarza za duży');
  if (!/BEGIN:VCALENDAR/i.test(text)) throw new Error('to nie jest plik iCal (.ics)');
  return text;
}

// Odchudzone wystąpienia (bez opisu, uczestników i linków)
const slim = (o) => ({ id: String(o.id).slice(0, 300), title: String(o.title || '').slice(0, 100), location: String(o.location || '').slice(0, 60), day: o.day, endDay: o.endDay, allDay: o.allDay, start: o.start, end: o.end, hours: o.hours });

// ── Zadania z prefiksów ──
// occ – wszystkie wystąpienia wycinka. Zwraca { created, updated, removed, setup? }
export async function importCalendarTasks(db, userId, occ, today) {
  const out = { created: 0, updated: 0, removed: 0 };
  const curWeek = weekId(new Date(`${today}T12:00:00`));
  const weekOf = (day) => weekId(new Date(`${day}T12:00:00`));
  const want = { daily: new Map(), weekly: new Map() };
  for (const o of occ) {
    const p = taskPrefix(o.title);
    if (p) want[p.kind].set(o.id, { title: p.title, day: o.day });
  }
  const tables = {
    daily: { table: 'daily_tasks', logs: 'daily_task_logs', period: 'day', current: today, periodOf: (d) => d, maxPeriod: addDaysIso(today, AHEAD_DAYS) },
    weekly: { table: 'weekly_tasks', logs: 'weekly_task_logs', period: 'week_id', current: curWeek, periodOf: weekOf, maxPeriod: weekOf(addDaysIso(today, AHEAD_DAYS)) },
  };
  for (const [kind, t] of Object.entries(tables)) {
    const { data: rows, error } = await db.from(t.table).select(`id, title, ${t.period}, calendar_event_uid`).eq('user_id', userId).not('calendar_event_uid', 'is', null);
    if (error) {
      if (missing(error)) return { ...out, setup: 'owner_calendar.sql (kolumna calendar_event_uid w zadaniach)' };
      throw error;
    }
    const existing = new Map((rows || []).map((r) => [r.calendar_event_uid, r]));
    const ids = (rows || []).map((r) => r.id);
    const done = new Set();
    for (let i = 0; i < ids.length; i += 200) {
      const { data: logs } = await db.from(t.logs).select('task_id').eq('user_id', userId).in('task_id', ids.slice(i, i + 200));
      for (const l of logs || []) done.add(l.task_id);
    }
    let sort = Date.now() % 2147483647;
    for (const [uid, w] of want[kind]) {
      const period = t.periodOf(w.day);
      const row = existing.get(uid);
      if (row) {
        const patch = {};
        if (row.title !== w.title) patch.title = w.title;
        // Termin przesuwany tylko dla zadań nieodhaczonych i na przyszłość (przeniesione ręcznie zaległe – bez zmian)
        if (!done.has(row.id) && period >= t.current && row[t.period] !== period) patch[t.period] = period;
        if (Object.keys(patch).length) {
          const { error: e } = await db.from(t.table).update({ ...patch, updated_at: new Date().toISOString() }).eq('id', row.id).eq('user_id', userId);
          if (!e) out.updated += 1;
        }
        continue;
      }
      if (period < t.current || period > t.maxPeriod) continue; // tylko bieżące i nadchodzące terminy
      sort = (sort + 1) % 2147483647;
      const ins = { user_id: userId, title: w.title, is_recurring: false, [t.period]: period, sort_order: sort, calendar_event_uid: uid };
      const { error: e } = await db.from(t.table).insert(ins);
      if (!e) out.created += 1;
      else if (e.code !== '23505') throw e; // 23505 – równoległa synchronizacja już dodała to zadanie
    }
    // Wydarzenie usunięte z kalendarza albo bez prefiksu: nieodhaczone zadanie na dziś / przyszłość znika
    for (const [uid, row] of existing) {
      if (want[kind].has(uid) || done.has(row.id)) continue;
      if (row[t.period] < t.current || row[t.period] > t.maxPeriod) continue;
      const { error: e } = await db.from(t.table).delete().eq('id', row.id).eq('user_id', userId);
      if (!e) out.removed += 1;
    }
  }
  return out;
}

// Pełna synchronizacja. Zwraca { configured, ok?, skipped?, error?, created, updated, removed, events, syncedAt, setup? }
export async function syncCalendar(db, userId, { force = false, minGapMin = MIN_GAP_MIN, now = new Date(), fetcher } = {}) {
  if (!calendarConfigured()) return { configured: false };
  const row = await loadCalendarRow(db, userId);
  if (row?.missingTable) return { configured: true, ok: false, setup: ['owner_calendar.sql'] };
  if (!force && row?.synced_at && now.getTime() - new Date(row.synced_at).getTime() < minGapMin * 60000) return { configured: true, ok: true, skipped: 'fresh', syncedAt: row.synced_at, events: (row.events || []).length };
  const today = warsawDayOf(now.getTime());
  const context = cleanContext(row?.context || {});
  let occ;
  try {
    const text = await fetchIcs(icsUrl(), fetcher);
    occ = expandEvents(parseIcs(text), addDaysIso(today, -PAST_DAYS), addDaysIso(today, AHEAD_DAYS), { max: MAX_EVENTS }).map(slim);
  } catch (e) {
    // Ostatni poprawny wycinek zostaje; tylko adnotacja błędu (bez adresu kalendarza w treści)
    const msg = String(e?.name === 'TimeoutError' ? 'kalendarz nie odpowiedział w 8 s' : e?.message || 'błąd pobierania').replace(/https?:\/\/\S+/g, '[adres]').slice(0, 200);
    await db.from('owner_calendar_cache').upsert({ user_id: userId, events: row?.events || [], context, synced_at: row?.synced_at || null, status: 'error', error: msg, checked_at: now.toISOString() }, { onConflict: 'user_id' });
    return { configured: true, ok: false, error: msg, syncedAt: row?.synced_at || null, events: (row?.events || []).length };
  }
  let tasks = { created: 0, updated: 0, removed: 0 };
  try {
    tasks = await importCalendarTasks(db, userId, occ, today);
  } catch (e) {
    tasks.error = String(e?.message || e).slice(0, 200);
  }
  const syncedAt = now.toISOString();
  const stats = { created: tasks.created, updated: tasks.updated, removed: tasks.removed, prefixed: occ.filter((o) => taskPrefix(o.title)).length };
  const { error } = await db.from('owner_calendar_cache').upsert({ user_id: userId, events: occ, context, synced_at: syncedAt, checked_at: syncedAt, status: 'ok', error: tasks.error || null, stats }, { onConflict: 'user_id' });
  if (error) throw error;
  return { configured: true, ok: true, syncedAt, events: occ.length, ...stats, ...(tasks.setup ? { setup: [tasks.setup] } : {}), tasksChanged: tasks.created + tasks.updated + tasks.removed > 0 };
}

// Zapis kontekstu z profilu (miasto bazowe, miejsca luźne, słowa obciążenia, słowa nauki)
export async function saveCalendarContext(db, userId, input) {
  const row = await loadCalendarRow(db, userId);
  if (row?.missingTable) return { status: 503, body: { error: 'Uruchom supabase/owner_calendar.sql w Supabase (SQL Editor)', missingTable: true } };
  const context = cleanContext(input, cleanContext(row?.context || {}));
  const { error } = await db.from('owner_calendar_cache').upsert({ user_id: userId, context, events: row?.events || [], synced_at: row?.synced_at || null }, { onConflict: 'user_id' });
  if (error) throw error;
  return { status: 200, body: { context } };
}
