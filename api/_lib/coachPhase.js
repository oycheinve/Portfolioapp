// Faza rozruchu Trenera i jego „tik” – wspólne dla /api/owner (otwarcie aplikacji) i /api/coach-intervention
// (wywołanie z crona co godzinę, bez otwierania aplikacji). Tik: przejście obserwacja → nauka (po 21 dniach i przy
// wystarczającej próbce), jedna paczka nauki na ~24 h, raport tygodnia w niedzielę od 18:00 (zaległy – w poniedziałek).
import { learningStep, loadCoachRaw, readMemory, sampleReady, weeklyReport } from './coach.js';

export const OBSERVATION_DAYS = 21;
export const LEARNING_DAYS = 7;
const HOUR = 3600000;
export const LEARNING_GAP_H = 20;

// Dzień w Polsce (RRRR-MM-DD) i różnica dni
export const warsawDay = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const toMs = (iso) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
export const daysBetween = (a, b) => Math.round((toMs(b) - toMs(a)) / 86400000);

// Faza rozruchu Trenera: obserwacja (dni 1–21, aż do minimalnej próbki danych) → nauka (learning_day = liczba
// przetworzonych paczek 1–7, najwyżej jedna dziennie) → „active”.
// eslint-disable-next-line no-unused-vars
export function coachState(row, today = warsawDay()) {
  const obs = row?.observation_started_at || null;
  if (!obs || !row?.learning_started_at) return { observation_started_at: obs, learning_started_at: null, coach_phase: 'observing', learning_day: 0 };
  const day = Math.max(0, Math.min(LEARNING_DAYS, Math.round(Number(row.learning_day) || 0)));
  return { observation_started_at: obs, learning_started_at: row.learning_started_at, coach_phase: day >= LEARNING_DAYS ? 'active' : 'learning', learning_day: day };
}
export const observationDay = (row, today = warsawDay()) => (row?.observation_started_at ? daysBetween(row.observation_started_at, today) + 1 : 0);

// Czas w Polsce: dzień tygodnia (0 = niedziela) i godzina
export function warsawClock(now = new Date()) {
  const local = new Date(now.toLocaleString('en-US', { timeZone: 'Europe/Warsaw' }));
  return { dow: local.getDay(), hour: local.getHours() };
}
// Raport tygodnia należny: niedziela od 18:00 albo zaległy w poniedziałek; nie częściej niż co 6 dni
export function reportDue(row, now = new Date()) {
  const { dow, hour } = warsawClock(now);
  const fresh = row?.last_report_at && now.getTime() - new Date(row.last_report_at).getTime() < 6 * 24 * HOUR;
  return !fresh && ((dow === 0 && hour >= 18) || dow === 1);
}
export const learningDue = (row, now = new Date()) => !row?.last_learning_at || now.getTime() - new Date(row.last_learning_at).getTime() >= LEARNING_GAP_H * HOUR;

// Jeden krok Trenera (najwyżej jedno wywołanie AI). Zwraca { phase, learningDay?, learned?, report?, waiting?, next? }
export async function coachTick(db, userId, row, now = new Date()) {
  const today = warsawDay(now);
  const st = coachState(row || {}, today);
  let phase = st.coach_phase;
  if (phase === 'observing' && observationDay(row, today) > OBSERVATION_DAYS) {
    const sample = sampleReady(await loadCoachRaw(db, userId));
    if (!sample.ok) return { phase, waiting: 'sample', sample }; // obserwacja spokojnie się wydłuża
    const { error: e } = await db.from('owner_coach_profile').update({ learning_started_at: today, learning_day: 0, coach_phase: 'learning' }).eq('user_id', userId);
    if (e) throw e;
    row.learning_started_at = today;
    row.learning_day = 0;
    phase = 'learning';
  }
  if (phase === 'learning') {
    if (!learningDue(row, now)) return { phase, learningDay: st.learning_day, next: 'jutro' };
    const step = await learningStep(db, userId, row);
    return { phase: step.day >= LEARNING_DAYS ? 'active' : 'learning', learningDay: step.day, learned: step };
  }
  if (phase === 'active' && reportDue(row, now)) return { phase, report: await weeklyReport(db, userId, { background: true }) };
  return { phase };
}

// Najnowszy raport (wnioski do karty nad wykresami w Budżecie) – aplikacja odbiera raport przygotowany w tle
export async function latestReport(db, userId) {
  const rep = (await readMemory(db, userId)).find((m) => m.kind === 'report');
  return rep ? { ...rep.data, createdAt: rep.created_at } : null;
}
