// Planer Tygodnia (tylko właściciel) – plan lekcji: sztywne bloki godzinne stałego harmonogramu (co tydzień,
// co 2 tygodnie – Tydzień A / B, jednorazowe) i luźno wpięte zadania z modułu Zadania (dzień tygodnia + opcjonalnie
// pora dnia, bez minut). Zapis: jeden dokument JSON w Supabase (/api/owner?op=planner, tabela owner_planner).
// Odhaczenia zadań – w tabelach Zadań (done_at), więc Planer i Zadania widzą ten sam stan (dwukierunkowo).
import { ownerApi } from './owner.js';
import { dayId } from './dailyTasks.js';
import { weekId } from './weeklyTasks.js';
import { monthId } from './monthlyTasks.js';

export const PARTS = [
  { id: 'morning', label: 'Rano' },
  { id: 'afternoon', label: 'Po południu' },
  { id: 'evening', label: 'Wieczorem' },
];
export const REPEATS = [
  { id: 'weekly', label: 'Co tydzień' },
  { id: 'weekA', label: 'Co 2 tyg. – Tydzień A' },
  { id: 'weekB', label: 'Co 2 tyg. – Tydzień B' },
  { id: 'once', label: 'Jednorazowe' },
];
export const PIN_MODES = [
  { id: 'fixed', label: 'Stałe' },
  { id: 'variable', label: 'Zmienne' },
  { id: 'once', label: 'Jednorazowe' },
];
export const DOW = ['Pn', 'Wt', 'Śr', 'Cz', 'Pt', 'Sb', 'Nd']; // indeks 0 = poniedziałek
export const EMPTY_PLANNER = { version: 1, weekAStart: '', blocks: [], pins: [] };

const parse = (id) => {
  const [y, m, d] = id.split('-').map(Number);
  return new Date(y, m - 1, d);
};
export const addDays = (id, n) => {
  const d = parse(id);
  d.setDate(d.getDate() + n);
  return dayId(d);
};
export const dowOf = (id) => (parse(id).getDay() + 6) % 7; // 0 = pn
export const mondayOf = (id) => addDays(id, -dowOf(id));
const weeksBetween = (a, b) => Math.round((parse(mondayOf(b)) - parse(mondayOf(a))) / (7 * 86400000));

// Tydzień A / B względem daty startowej Tygodnia A (bez daty – bieżący tydzień traktowany jako A)
export function weekLetter(planner, day) {
  const start = /^\d{4}-\d{2}-\d{2}$/.test(planner?.weekAStart || '') ? planner.weekAStart : mondayOf(dayId());
  return ((weeksBetween(start, day) % 2) + 2) % 2 === 0 ? 'A' : 'B';
}

export function blocksForDay(planner, day) {
  const dow = dowOf(day);
  const letter = weekLetter(planner, day);
  return (planner?.blocks || [])
    .filter((b) => (b.repeat === 'once' ? b.date === day : b.dow === dow && (b.repeat === 'weekly' || (b.repeat === 'weekA' && letter === 'A') || (b.repeat === 'weekB' && letter === 'B'))))
    .sort((a, b) => String(a.start).localeCompare(String(b.start)));
}
// Wpięte zadania dnia: stałe / zmienne – co tydzień w swoim dniu; jednorazowe – tylko w tygodniu wpięcia
export function pinsForDay(planner, day) {
  const dow = dowOf(day);
  const week = mondayOf(day);
  const order = { morning: 0, afternoon: 1, evening: 2, '': 3 };
  const letter = weekLetter(planner, day);
  return (planner?.pins || [])
    .filter((p) => {
      if (p.mode === 'once') return p.dow === dow && p.week === week;
      // Zmienne: kilka możliwych dni (p.dows) i powtarzalność co tydzień / co 2 tygodnie (Tydzień A / B)
      const days = p.mode === 'variable' && Array.isArray(p.dows) && p.dows.length ? p.dows : [p.dow];
      if (!days.includes(dow)) return false;
      return !p.repeat || p.repeat === 'weekly' || (p.repeat === 'weekA' && letter === 'A') || (p.repeat === 'weekB' && letter === 'B');
    })
    .sort((a, b) => (order[a.part || ''] ?? 3) - (order[b.part || ''] ?? 3));
}
// Godziny planu zajęć w dniu – miara „ciężkości” dnia (korelacje Trenera)
export function blockHours(planner, day) {
  const m = (t) => {
    const [h, mm] = String(t || '0:0').split(':').map(Number);
    return h * 60 + (mm || 0);
  };
  return Math.round(blocksForDay(planner, day).reduce((s, b) => s + Math.max(0, m(b.end) - m(b.start)), 0) / 6) / 10;
}

// Okres zadania dla dnia (klucz odhaczenia w tabelach Zadań)
export const periodFor = (kind, day) => (kind === 'daily' ? day : kind === 'weekly' ? weekId(parse(day)) : monthId(parse(day)));
export function isPinDone(pin, day, tasks) {
  const data = tasks?.[pin.kind];
  if (!data) return false;
  const period = periodFor(pin.kind, day);
  const field = pin.kind === 'daily' ? 'day' : pin.kind === 'weekly' ? 'weekId' : 'month';
  return (data.logs || []).some((l) => l.taskId === pin.taskId && l[field] === period && l.done !== false);
}

export const newId = (p = 'pl') => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

export async function loadPlanner() {
  const r = await ownerApi('planner');
  if (r.status !== 200) throw new Error(r.body?.error || `HTTP ${r.status}`);
  return { ...EMPTY_PLANNER, ...(r.body.planner || {}) };
}
export async function savePlanner(planner) {
  const r = await ownerApi('planner', { method: 'PUT', body: { planner } });
  if (r.status !== 200) throw new Error(r.body?.error || `HTTP ${r.status}`);
  return r.body.updatedAt;
}
