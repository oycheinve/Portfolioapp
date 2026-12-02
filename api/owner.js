// /api/owner – funkcje właściciela aplikacji (bramka: api/_lib/owner.js, adres tylko w OWNER_EMAIL na serwerze).
//   GET  /api/owner?op=check   (alias /api/owner-check)   → { isOwner } – dla każdego; bez adresu e-mail
//   GET  /api/owner?op=profile (alias /api/owner-profile) → { profile } – „Mój Profil i Strategia” (tylko właściciel, inni: 403)
//   PUT  /api/owner?op=profile – zapis pól profilu (tylko właściciel, inni: 403); { restore: true } – także pola rozruchu
//   POST /api/owner?op=expense – zdarzenie wydatku / paragonu (zachcianki, zgodność z Listą zakupów); DELETE &id=…
//   POST /api/owner?op=budget-snapshot – migawka limitów budżetu dnia (baza miesiąca, realokacja / pompowanie)
//   GET  /api/owner?op=export · POST ?op=import – tabele właściciela w kopii zapasowej
// Wszystkie operacje poza „check” – tylko właściciel (inne konta: 403), bez zapytań AI.
// Tabela public.owner_coach_profile (supabase/owner_coach_profile.sql): RLS bez polityk dla klientów – odczyt i zapis
// wyłącznie tutaj, kluczem serwisowym, po requireOwner. Rozruch Trenera (28 dni, bez zapytań AI): 21 dni obserwacji
// od pierwszego zapisu profilu → 7 dni nauki (learning_day 1–7) → „active”; faza liczona przy każdym odczycie.
import { isOwnerUser, requireOwner, serviceDb, userFromRequest } from './_lib/owner.js';
import { budgetSnapshot, deleteExpense, exportOwnerTables, importOwnerTables, saveExpense } from './_lib/ownerBudget.js';
import { askCoach, computeCoachPill, learningStep, loadCoachRaw, readMemory, sampleReady, weeklyReport } from './_lib/coach.js';
import { sanitizeCoachPayload } from '../src/lib/coachAnalytics.js';

export const config = { maxDuration: 60 }; // nauka / raport Trenera (jedno wywołanie AI)

const OBSERVATION_DAYS = 21;
const LEARNING_DAYS = 7;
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

// Dzień w Polsce (RRRR-MM-DD) i różnica dni
export const warsawDay = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const toMs = (iso) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
const daysBetween = (a, b) => Math.round((toMs(b) - toMs(a)) / 86400000);
const addDays = (iso, n) => new Date(toMs(iso) + n * 86400000).toISOString().slice(0, 10);

// Faza rozruchu Trenera na dany dzień (observing → learning 1–7 → active)
// Faza rozruchu Trenera: obserwacja (dni 1–21, aż do minimalnej próbki danych) → nauka (learning_day = liczba
// przetworzonych paczek 1–7, najwyżej jedna dziennie) → „active”. Przejście do nauki robi /api/owner?op=coach-tick
// (po 21 dniach i przy wystarczającej próbce) albo przycisk „Rozpocznij 7-dniową naukę wcześniej”.
// eslint-disable-next-line no-unused-vars
export function coachState(row, today = warsawDay()) {
  const obs = row?.observation_started_at || null;
  if (!obs || !row?.learning_started_at) return { observation_started_at: obs, learning_started_at: null, coach_phase: 'observing', learning_day: 0 };
  const day = Math.max(0, Math.min(LEARNING_DAYS, Math.round(Number(row.learning_day) || 0)));
  return { observation_started_at: obs, learning_started_at: row.learning_started_at, coach_phase: day >= LEARNING_DAYS ? 'active' : 'learning', learning_day: day };
}
export const observationDay = (row, today = warsawDay()) => (row?.observation_started_at ? daysBetween(row.observation_started_at, today) + 1 : 0);
export { OBSERVATION_DAYS };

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
  const op = url.searchParams.get('op') || (/owner-check/.test(url.pathname) ? 'check' : /owner-profile/.test(url.pathname) ? 'profile' : '');
  try {
    if (op === 'check') {
      if (req.method !== 'GET') return send(res, 405, { error: 'Użyj GET' });
      const user = await userFromRequest(req);
      return send(res, 200, { isOwner: isOwnerUser(user) });
    }
    if (!['profile', 'expense', 'budget-snapshot', 'export', 'import', 'planner', 'coach', 'coach-tick', 'coach-start', 'coach-report', 'coach-ask', 'coach-settings', 'memory'].includes(op)) return send(res, 404, { error: 'Nieznana operacja' });
    const gate = await requireOwner(req);
    if (!gate.ok) return send(res, gate.status, { error: gate.error });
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
    if (op.startsWith('coach') || op === 'memory') {
      const r = await coachOp(op, req, url, db, gate.userId);
      return send(res, r.status, r.body);
    }
    if (op === 'export') return send(res, 200, { tables: await exportOwnerTables(db, gate.userId) });
    if (op === 'import') {
      if (req.method !== 'POST') return send(res, 405, { error: 'Użyj POST' });
      const body = await readBody(req);
      return send(res, 200, { restored: await importOwnerTables(db, gate.userId, body?.tables) });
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
      const FILES = { owner_coach_profile: 'owner_coach_profile', owner_ai_memory: 'owner_coach', owner_planner: 'owner_planner', owner_expense_events: 'owner_budget_tracking', owner_budget_baselines: 'owner_budget_tracking', owner_budget_snapshots: 'owner_budget_tracking' };
      const file = FILES[table] || (op === 'profile' ? 'owner_coach_profile' : op === 'planner' ? 'owner_planner' : op.startsWith('coach') || op === 'memory' ? 'owner_coach' : 'owner_budget_tracking');
      return send(res, 503, { error: `Brak tabeli ${table || 'w bazie'} – uruchom supabase/${file}.sql w Supabase (SQL Editor)`, missingTable: true });
    }
    if (/column .* does not exist|last_learning_at|interventions_on/i.test(e?.message || '')) return send(res, 503, { error: 'Uruchom supabase/owner_coach.sql w Supabase (nowe kolumny Trenera)', missingTable: true });
    if (e?.status === 429 || e?.status === 502 || e?.status === 503) return send(res, e.status === 429 ? 429 : 503, { error: e.message });
    return send(res, 500, { error: e.message || 'Błąd serwera' });
  }
}

// ── Trener (tylko właściciel; brama requireOwner wyżej) ──
const HOUR = 3600000;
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
  // coach-tick: przy otwarciu aplikacji (najwyżej raz na 24 h jedna paczka nauki; w niedzielę wieczorem raport)
  let phase = st.coach_phase;
  if (phase === 'observing' && observationDay(row, today) > OBSERVATION_DAYS) {
    const sample = sampleReady(await loadCoachRaw(db, userId));
    if (!sample.ok) return { status: 200, body: { phase, waiting: 'sample', sample } }; // obserwacja spokojnie się wydłuża
    const { error: e } = await db.from('owner_coach_profile').update({ learning_started_at: today, learning_day: 0, coach_phase: 'learning' }).eq('user_id', userId);
    if (e) throw e;
    row.learning_started_at = today;
    row.learning_day = 0;
    phase = 'learning';
  }
  if (phase === 'learning') {
    if (row.last_learning_at && Date.now() - new Date(row.last_learning_at).getTime() < 20 * HOUR) return { status: 200, body: { phase, learningDay: st.learning_day, next: 'jutro' } };
    const step = await learningStep(db, userId, row);
    return { status: 200, body: { phase: step.day >= 7 ? 'active' : 'learning', learningDay: step.day, learned: step } };
  }
  if (phase === 'active') {
    const now = new Date();
    const local = new Date(now.toLocaleString('en-US', { timeZone: 'Europe/Warsaw' }));
    const sundayEvening = local.getDay() === 0 && local.getHours() >= 18;
    const fresh = row.last_report_at && Date.now() - new Date(row.last_report_at).getTime() < 6 * 24 * HOUR;
    if (sundayEvening && !fresh) return { status: 200, body: { phase, report: await weeklyReport(db, userId, { background: true }) } };
  }
  return { status: 200, body: { phase } };
}
