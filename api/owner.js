// /api/owner – funkcje właściciela aplikacji (bramka: api/_lib/owner.js, adres tylko w OWNER_EMAIL na serwerze).
//   GET  /api/owner?op=check   (alias /api/owner-check)   → { isOwner } – dla każdego; bez adresu e-mail
//   GET  /api/owner?op=profile (alias /api/owner-profile) → { profile } – „Mój Profil i Strategia” (tylko właściciel, inni: 403)
//   PUT  /api/owner?op=profile – zapis pól profilu (tylko właściciel, inni: 403); { restore: true } – także pola rozruchu
//   POST /api/owner?op=expense – zdarzenie wydatku / paragonu (zachcianki, zgodność z Listą zakupów); DELETE &id=…
//   POST /api/owner?op=budget-snapshot – migawka limitów budżetu dnia (baza miesiąca, realokacja / pompowanie)
//   GET  /api/owner?op=export · POST ?op=import – tabele właściciela w kopii zapasowej
//   GET  /api/owner?op=calendar – stan kalendarza iCal i kontekst parsera; PUT – zapis kontekstu (tylko właściciel)
//   POST /api/owner?op=calendar-sync (alias /api/calendar-sync) – synchronizacja .ics (GOOGLE_CALENDAR_ICS_URL) i zadania
//        z prefiksów „! ” / „T: ” (tylko właściciel; bez zapytań AI) – api/_lib/calendar.js
// Wszystkie operacje poza „check” – tylko właściciel (inne konta: 403), bez zapytań AI.
// Tabela public.owner_coach_profile (supabase/owner_coach_profile.sql): RLS bez polityk dla klientów – odczyt i zapis
// wyłącznie tutaj, kluczem serwisowym, po requireOwner. Rozruch Trenera (28 dni, bez zapytań AI): 21 dni obserwacji
// od pierwszego zapisu profilu → 7 dni nauki (learning_day 1–7) → „active”; faza liczona przy każdym odczycie.
import { isOwnerUser, requireOwner, requireUser, serviceDb, userFromRequest } from './_lib/owner.js';
import { STATS_TABLES, budgetSnapshot, deleteExpense, exportOwnerTables, importOwnerTables, saveExpense } from './_lib/ownerBudget.js';
import { askCoach, computeCoachPill, loadCoachRaw, readMemory, sampleReady, weeklyReport } from './_lib/coach.js';
import { OBSERVATION_DAYS, coachState, coachTick, latestReport, observationDay, warsawDay } from './_lib/coachPhase.js';
import { sanitizeCoachPayload } from '../src/lib/coachAnalytics.js';
import { calendarConfigured, cleanContext, icsUrls, loadCalendarRow, saveCalendarContext, syncCalendar } from './_lib/calendar.js';
import { classifyDays, parseCalendarContext, upcomingLines } from '../src/lib/calendarCoach.js';
import { addDaysIso } from './_lib/ical.js';
import { COACH_PAUSED, PLANNER_PAUSED } from '../src/lib/features.js';

export const config = { maxDuration: 60 }; // nauka / raport Trenera (jedno wywołanie AI)

const TEXT_MAX = 6000;

// Domyślne zasady budżetu (tylko serwer – nie trafiają do kodu aplikacji w przeglądarce); do edycji w profilu
const DEFAULT_BUDGET_RULES = [
  '• Kategorie podróży (np. „Pociągi”) naturalnie wahają się zależnie od wyjazdów: opłacam je na początku miesiąca, a niewykorzystaną resztę świadomie przerzucam do innych kategorii – to nie jest przekroczenie ani błąd planu.',
  '• Wyższe wydatki w weekendy (pt–nd) wynikają ze spotkań z dziewczyną i wspólnych wyjść – to naturalny element stylu życia, nie brak kontroli.',
].join('\n');

const send = (res, status, body) => {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
};

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body || '{}');
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 4_000_000) throw new Error('za duże zapytanie'); // import kopii tabel właściciela
  }
  return JSON.parse(raw || '{}');
}

// Faza rozruchu i dzień w Polsce – api/_lib/coachPhase.js (wspólne z cronem Trenera)
export { OBSERVATION_DAYS, coachState, observationDay, warsawDay };

const num = (v, min, max) => {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n * 100) / 100)) : null;
};
const text = (v) => String(v ?? '').slice(0, TEXT_MAX);
const isoOrNull = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);

const FIELDS = {
  age: ['age', (v) => (num(v, 0, 120) === null ? null : Math.round(num(v, 0, 120)))],
  monthlyNetIncome: ['monthly_net_income', (v) => num(v, 0, 10_000_000)],
  monthlyLivingCosts: ['monthly_living_costs', (v) => num(v, 0, 10_000_000)],
  mainGoal: ['main_goal', text],
  strategy: ['strategy', text],
  habitsContext: ['habits_context', text],
  budgetRules: ['budget_rules', text],
};

function toProfile(row, today) {
  const st = coachState(row, today);
  return {
    exists: !!row,
    age: row?.age ?? null,
    monthlyNetIncome: row?.monthly_net_income === null || row?.monthly_net_income === undefined ? null : Number(row.monthly_net_income),
    monthlyLivingCosts: row?.monthly_living_costs === null || row?.monthly_living_costs === undefined ? null : Number(row.monthly_living_costs),
    mainGoal: row?.main_goal || '',
    strategy: row?.strategy || '',
    habitsContext: row?.habits_context || '',
    budgetRules: row ? row.budget_rules || '' : DEFAULT_BUDGET_RULES,
    observationStartedAt: st.observation_started_at,
    learningStartedAt: st.learning_started_at,
    coachPhase: st.coach_phase,
    learningDay: st.learning_day,
    updatedAt: row?.updated_at || null,
  };
}

const COLS = 'user_id, age, monthly_net_income, monthly_living_costs, main_goal, strategy, habits_context, budget_rules, observation_started_at, learning_started_at, coach_phase, learning_day, updated_at';
const missingTable = (e) => ['42P01', 'PGRST205'].includes(e?.code) || /does not exist|could not find the table/i.test(e?.message || '');

async function loadRow(db, userId) {
  const { data, error } = await db.from('owner_coach_profile').select(COLS).eq('user_id', userId).maybeSingle();
  if (error) throw error;
  return data || null;
}

export default async function handler(req, res) {
  const url = new URL(req.url || '/', 'http://x');
  const op = url.searchParams.get('op') || (/owner-check/.test(url.pathname) ? 'check' : /owner-profile/.test(url.pathname) ? 'profile' : /calendar-sync/.test(url.pathname) ? 'calendar-sync' : '');
  try {
    if (op === 'check') {
      if (req.method !== 'GET') return send(res, 405, { error: 'Użyj GET' });
      const user = await userFromRequest(req);
      return send(res, 200, { isOwner: isOwnerUser(user) });
    }
    if (!['profile', 'expense', 'budget-snapshot', 'export', 'import', 'planner', 'coach', 'coach-tick', 'coach-start', 'coach-report', 'coach-ask', 'coach-settings', 'memory', 'calendar', 'calendar-sync'].includes(op)) return send(res, 404, { error: 'Nieznana operacja' });
    // Statystyki wydatków (zdarzenia, migawki planu, ich kopia zapasowa) – każde zalogowane konto, wyłącznie własne
    // wiersze (user_id z tokenu); profil, Trener i Planer – tylko właściciel (403 dla innych)
    const STATS_OPS = ['expense', 'budget-snapshot', 'export', 'import'];
    const gate = STATS_OPS.includes(op) ? await requireUser(req) : await requireOwner(req);
    if (!gate.ok) return send(res, gate.status, { error: gate.error });
    // Moduły wstrzymane (src/lib/features.js): Trener (kroki AI) i Planer – bez działania, dane w bazie zostają
    if ((COACH_PAUSED && ['coach-tick', 'coach-start', 'coach-report', 'coach-ask'].includes(op)) || (PLANNER_PAUSED && op === 'planner')) return send(res, 409, { error: 'Moduł tymczasowo wyłączony', paused: true });
    const db = serviceDb();
    if (!db) return send(res, 503, { error: 'Brak SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY na serwerze' });
    if (op === 'expense') {
      if (req.method === 'DELETE') {
        const r = await deleteExpense(db, gate.userId, url.searchParams.get('id'));
        return send(res, r.status, r.body);
      }
      if (req.method !== 'POST' && req.method !== 'PUT') return send(res, 405, { error: 'Użyj POST albo DELETE' });
      const r = await saveExpense(db, gate.userId, await readBody(req));
      return send(res, r.status, r.body);
    }
    if (op === 'budget-snapshot') {
      if (req.method !== 'POST') return send(res, 405, { error: 'Użyj POST' });
      const r = await budgetSnapshot(db, gate.userId, await readBody(req));
      return send(res, r.status, r.body);
    }
    if (op === 'planner') {
      // Planer Tygodnia: jeden dokument JSON na użytkownika (bloki, wpięte zadania, start Tygodnia A)
      if (req.method === 'GET') {
        const { data, error } = await db.from('owner_planner').select('data, updated_at').eq('user_id', gate.userId).maybeSingle();
        if (error) throw error;
        return send(res, 200, { planner: data?.data || null, updatedAt: data?.updated_at || null });
      }
      if (req.method !== 'PUT' && req.method !== 'POST') return send(res, 405, { error: 'Użyj GET albo PUT' });
      const body = await readBody(req);
      const planner = body?.planner && typeof body.planner === 'object' ? body.planner : null;
      if (!planner || JSON.stringify(planner).length > 300_000) return send(res, 400, { error: 'Nieprawidłowy planer' });
      const updatedAt = new Date().toISOString();
      const { error } = await db.from('owner_planner').upsert({ user_id: gate.userId, data: planner, updated_at: updatedAt }, { onConflict: 'user_id' });
      if (error) throw error;
      return send(res, 200, { ok: true, updatedAt });
    }
    if (op === 'calendar' || op === 'calendar-sync') {
      const r = await calendarOp(op, req, db, gate.userId);
      return send(res, r.status, r.body);
    }
    if (op.startsWith('coach') || op === 'memory') {
      const r = await coachOp(op, req, url, db, gate.userId);
      return send(res, r.status, r.body);
    }
    // Inne konta: w kopii tylko tabele statystyk wydatków (bez Planera i pamięci Trenera)
    const only = gate.isOwner ? null : STATS_TABLES;
    if (op === 'export') return send(res, 200, { tables: await exportOwnerTables(db, gate.userId, only) });
    if (op === 'import') {
      if (req.method !== 'POST') return send(res, 405, { error: 'Użyj POST' });
      const body = await readBody(req);
      return send(res, 200, { restored: await importOwnerTables(db, gate.userId, body?.tables, only) });
    }
    const today = warsawDay();
    if (req.method === 'GET') {
      let row = await loadRow(db, gate.userId);
      // Faza rozruchu przesunęła się od ostatniego zapisu – utrwalenie (bez zapytań AI)
      if (row) {
        const st = coachState(row, today);
        if (st.coach_phase !== row.coach_phase || st.learning_day !== row.learning_day || st.learning_started_at !== row.learning_started_at) {
          const { data } = await db.from('owner_coach_profile').update({ ...st, updated_at: new Date().toISOString() }).eq('user_id', gate.userId).select(COLS).maybeSingle();
          if (data) row = data;
        }
      }
      return send(res, 200, { profile: toProfile(row, today) });
    }
    if (req.method !== 'PUT' && req.method !== 'POST') return send(res, 405, { error: 'Użyj GET albo PUT' });
    const body = await readBody(req);
    const patch = {};
    for (const [key, [col, fix]] of Object.entries(FIELDS)) if (key in (body || {})) patch[col] = fix(body[key]);
    const current = await loadRow(db, gate.userId);
    // Pierwszy zapis profilu = start obserwacji (dzień 1 z 28); przy odtwarzaniu kopii – daty z kopii
    let start = current?.observation_started_at || today;
    let learnStart = current?.learning_started_at || null;
    if (body?.restore === true) {
      start = isoOrNull(body.observationStartedAt) || start;
      learnStart = isoOrNull(body.learningStartedAt) || learnStart;
    }
    if (!current && !('budget_rules' in patch)) patch.budget_rules = DEFAULT_BUDGET_RULES;
    const st = coachState({ observation_started_at: start, learning_started_at: learnStart, learning_day: body?.restore === true && Number.isFinite(Number(body.learningDay)) ? Number(body.learningDay) : current?.learning_day }, today);
    const row = { user_id: gate.userId, ...patch, ...st, updated_at: new Date().toISOString() };
    const { data, error } = await db.from('owner_coach_profile').upsert(row, { onConflict: 'user_id' }).select(COLS).maybeSingle();
    if (error) throw error;
    return send(res, 200, { profile: toProfile(data, today) });
  } catch (e) {
    if (missingTable(e)) {
      // Dokładnie której tabeli brakuje (z komunikatu Supabase) → właściwy plik SQL
      const table = (String(e?.message || '').match(/owner_[a-z_]+/) || [])[0] || '';
      const FILES = { owner_calendar_cache: 'owner_calendar', owner_coach_profile: 'owner_coach_profile', owner_ai_memory: 'owner_coach', owner_planner: 'owner_planner', owner_expense_events: 'owner_budget_tracking', owner_budget_baselines: 'owner_budget_tracking', owner_budget_snapshots: 'owner_budget_tracking' };
      const file = FILES[table] || (op === 'profile' ? 'owner_coach_profile' : op === 'planner' ? 'owner_planner' : op.startsWith('coach') || op === 'memory' ? 'owner_coach' : 'owner_budget_tracking');
      return send(res, 503, { error: `Brak tabeli ${table || 'w bazie'} – uruchom supabase/${file}.sql w Supabase (SQL Editor)`, missingTable: true });
    }
    if (/column .* does not exist|last_learning_at|interventions_on/i.test(e?.message || '')) return send(res, 503, { error: 'Uruchom supabase/owner_coach.sql w Supabase (nowe kolumny Trenera)', missingTable: true });
    if (e?.status === 429 || e?.status === 502 || e?.status === 503) return send(res, e.status === 429 ? 429 : 503, { error: e.message });
    return send(res, 500, { error: e.message || 'Błąd serwera' });
  }
}

// ── Trener (tylko właściciel; brama requireOwner wyżej) ──
async function coachOp(op, req, url, db, userId) {
  const today = warsawDay();
  const { data: row, error } = await db.from('owner_coach_profile').select('*').eq('user_id', userId).maybeSingle();
  if (error) throw error;
  if (!row && op !== 'memory') return { status: 200, body: { phase: 'none', message: 'Uzupełnij „Mój Profil i Strategia” – zapis profilu startuje 28-dniowy rozruch Trenera.' } };
  const st = coachState(row || {}, today);
  if (op === 'coach') {
    const raw = await loadCoachRaw(db, userId);
    const pill = sanitizeCoachPayload(computeCoachPill(raw));
    // Brak tabeli pamięci (SQL Trenera jeszcze nieuruchomiony) – widok działa dalej, z dokładną wskazówką
    let memory = [];
    const setup = [];
    try {
      memory = await readMemory(db, userId);
    } catch (e) {
      if (missingTable(e)) setup.push('owner_coach.sql (tabela owner_ai_memory)');
      else throw e;
    }
    if (!('interventions_on' in row) || !('last_learning_at' in row)) setup.push('owner_coach.sql (nowe kolumny owner_coach_profile)');
    const report = memory.find((m) => m.kind === 'report');
    return { status: 200, body: { setup: [...new Set(setup)], phase: st.coach_phase, observationDay: observationDay(row, today), observationDays: OBSERVATION_DAYS, learningDay: st.learning_day, sample: sampleReady(raw), pill, report: report ? { ...report.data, createdAt: report.created_at } : null, interventionsOn: row.interventions_on !== false, lastLearningAt: row.last_learning_at || null } };
  }
  if (op === 'memory') {
    if (req.method === 'GET') return { status: 200, body: { memory: await readMemory(db, userId) } };
    if (req.method === 'DELETE') {
      const id = String(url.searchParams.get('id') || '');
      const { error: e } = await db.from('owner_ai_memory').delete().eq('user_id', userId).eq('id', id);
      if (e) throw e;
      return { status: 200, body: { ok: true } };
    }
    const body = await readBody(req);
    const content = String(body?.content || '').trim().slice(0, 4000);
    if (!body?.id || !content) return { status: 400, body: { error: 'Brak treści' } };
    const { error: e } = await db.from('owner_ai_memory').update({ content, updated_at: new Date().toISOString() }).eq('user_id', userId).eq('id', String(body.id));
    if (e) throw e;
    return { status: 200, body: { ok: true } };
  }
  if (req.method !== 'POST' && req.method !== 'PUT') return { status: 405, body: { error: 'Użyj POST' } };
  if (op === 'coach-settings') {
    const body = await readBody(req);
    const { error: e } = await db.from('owner_coach_profile').update({ interventions_on: body?.interventionsOn !== false }).eq('user_id', userId);
    if (e) throw e;
    return { status: 200, body: { ok: true } };
  }
  if (op === 'coach-start') {
    if (st.coach_phase !== 'observing') return { status: 200, body: { phase: st.coach_phase } };
    const { error: e } = await db.from('owner_coach_profile').update({ learning_started_at: today, learning_day: 0, coach_phase: 'learning', updated_at: new Date().toISOString() }).eq('user_id', userId);
    if (e) throw e;
    return { status: 200, body: { phase: 'learning', learningDay: 0 } };
  }
  if (op === 'coach-ask') return askCoach(db, userId, (await readBody(req))?.question);
  if (op === 'coach-report') {
    if (st.coach_phase !== 'active') return { status: 409, body: { error: 'Raport tygodnia jest dostępny po zakończeniu 28-dniowego rozruchu' } };
    return { status: 200, body: { report: await weeklyReport(db, userId) } };
  }
  // coach-tick: przy otwarciu aplikacji (co kilka godzin) – ten sam krok co w cronie (api/_lib/coachPhase.js); gdy raport
  // przygotował już serwer w tle – zwracany, by aplikacja odświeżyła wnioski w Budżecie
  const out = await coachTick(db, userId, row);
  if (out.phase === 'active' && !out.report) {
    const rep = await latestReport(db, userId).catch(() => null);
    if (rep) out.latestReport = { foodChartsInsight: rep.foodChartsInsight || '', createdAt: rep.createdAt };
  }
  return { status: 200, body: out };
}

// ── Kalendarz iCal (tylko właściciel; brama requireOwner wyżej). Adres .ics wyłącznie w zmiennej serwera. ──
async function calendarOp(op, req, db, userId) {
  if (op === 'calendar-sync') {
    if (req.method !== 'POST') return { status: 405, body: { error: 'Użyj POST' } };
    const body = await readBody(req).catch(() => ({}));
    return { status: 200, body: await syncCalendar(db, userId, { force: body?.force === true }) };
  }
  if (req.method === 'PUT' || req.method === 'POST') return saveCalendarContext(db, userId, (await readBody(req))?.context || {});
  if (req.method !== 'GET') return { status: 405, body: { error: 'Użyj GET albo PUT' } };
  const row = await loadCalendarRow(db, userId);
  if (row?.missingTable) return { status: 200, body: { configured: calendarConfigured(), setup: ['owner_calendar.sql'], context: cleanContext({}) } };
  const context = cleanContext(row?.context || {});
  const today = warsawDay();
  const events = Array.isArray(row?.events) ? row.events : [];
  const labels = events.length ? classifyDays(events, parseCalendarContext(context), today, addDaysIso(today, 7)) : {};
  return {
    status: 200,
    body: { configured: calendarConfigured(), sourceCount: icsUrls().length, context, syncedAt: row?.synced_at || null, status: row?.status || 'new', error: row?.error || null, events: events.length, stats: row?.stats || {}, upcoming: events.length ? upcomingLines(labels, today) : [], today: labels[today]?.label || null },
  };
}
