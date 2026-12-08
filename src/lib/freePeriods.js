// Tryb „Wolne” (np. ferie świąteczne, wakacje): okresy, w których stały rytm nie obowiązuje. Czysty moduł wspólny
// dla aplikacji i serwera (Trener, przypomnienia) – zapis w ustawieniach konta `wealth-app-free-periods-v1`
// (urządzenie + chmura, ui_prefs), bez zmian w tabelach Supabase:
//   { periods: [{ id, from, to, label, daily: 'pause' | 'keep' }], tasks: { [id zadania]: id okresu } }
// W okresie wolnym:
//   • tygodniowe – tydzień, którego ≥ 4 dni przypada na wolne: zwykłe zadania tygodniowe znikają (pusta lista),
//   • miesięczne – tylko przy wolnym ≥ 28 dni: miesiąc, którego ≥ 15 dni przypada na wolne,
//   • dzienne – wg wyboru: 'pause' (nawyki wstrzymane, seria się nie przerywa) albo 'keep' (bez zmian),
//   • Planer – plan zajęć i wpięte zadania nie obowiązują,
//   • zadania dodane w czasie wolnego należą do tego okresu (`tasks`) – widoczne tylko w nim.
// Trener nie rozlicza dni wolnych (konsekwencja, alarmy, przypomnienia).
export const FREE_KEY = 'wealth-app-free-periods-v1';
export const EMPTY_FREE = { periods: [], tasks: {} };

const DAY = 86400000;
const ms = (id) => {
  const [y, m, d] = String(id).split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};
const toId = (t) => new Date(t).toISOString().slice(0, 10);
const shift = (id, n) => toId(ms(id) + n * DAY);
export const periodDays = (p) => Math.round((ms(p.to) - ms(p.from)) / DAY) + 1;
const overlap = (p, from, to) => {
  const a = Math.max(ms(p.from), ms(from));
  const b = Math.min(ms(p.to), ms(to));
  return b < a ? 0 : Math.round((b - a) / DAY) + 1;
};
const valid = (p) => p && /^\d{4}-\d{2}-\d{2}$/.test(p.from || '') && /^\d{4}-\d{2}-\d{2}$/.test(p.to || '') && p.from <= p.to;

export function normFree(v) {
  const o = v && typeof v === 'object' ? v : {};
  return {
    periods: (Array.isArray(o.periods) ? o.periods : []).filter(valid).map((p) => ({ id: String(p.id || `fp${p.from}`), from: p.from, to: p.to, label: String(p.label || '').slice(0, 60), daily: p.daily === 'keep' ? 'keep' : 'pause' })),
    tasks: o.tasks && typeof o.tasks === 'object' ? o.tasks : {},
  };
}
export function parseFree(v) {
  if (v && typeof v === 'object') return normFree(v);
  try {
    return normFree(JSON.parse(v || 'null'));
  } catch {
    return normFree(null);
  }
}
export function readFree() {
  try {
    return typeof localStorage === 'undefined' ? EMPTY_FREE : parseFree(localStorage.getItem(FREE_KEY));
  } catch {
    return EMPTY_FREE;
  }
}
export function writeFree(v) {
  const next = normFree(v);
  try {
    localStorage.setItem(FREE_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent('wealth-app-prefs-changed', { detail: { key: FREE_KEY } }));
  } catch {
    // brak localStorage
  }
  return next;
}

// Okres wolny obejmujący dzień / tydzień ISO (poniedziałek RRRR-MM-DD) / miesiąc (RRRR-MM)
export const freeOnDay = (day, free = readFree()) => free.periods.find((p) => p.from <= day && day <= p.to) || null;
export const freeForWeek = (monday, free = readFree()) => free.periods.find((p) => overlap(p, monday, shift(monday, 6)) >= 4) || null;
export function freeForMonth(month, free = readFree()) {
  const first = `${month}-01`;
  const [y, m] = month.split('-').map(Number);
  const last = toId(Date.UTC(y, m, 0));
  return free.periods.find((p) => periodDays(p) >= 28 && overlap(p, first, last) >= 15) || null;
}
// Dzień wolny ze wstrzymanymi nawykami (nie liczy się do serii ani do konsekwencji)
export const pausedDay = (day, free = readFree()) => freeOnDay(day, free)?.daily === 'pause';

// Widoczność zadania w okresie: zadanie okresu wolnego – tylko w nim; zwykłe – poza wolnym (dzienne przy 'keep' – też)
export function visibleIn(taskId, period, free, { keepRegular = false } = {}) {
  const own = free.tasks?.[taskId];
  if (own) return !!period && own === period.id;
  return !period || keepRegular;
}

// Monday (RRRR-MM-DD) tygodnia ISO 'RRRR-Www'
export function mondayOfWeekId(id) {
  const [y, w] = String(id).split('-W').map(Number);
  const jan4 = Date.UTC(y, 0, 4);
  const dow = (new Date(jan4).getUTCDay() + 6) % 7;
  return toId(jan4 - dow * DAY + (w - 1) * 7 * DAY);
}

export const freeLabel = (p) => p.label || 'Wolne';
const pl = (id) => {
  const [, m, d] = id.split('-').map(Number);
  return `${d}.${String(m).padStart(2, '0')}`;
};
export const freeRange = (p) => `${pl(p.from)}–${pl(p.to)}`;
