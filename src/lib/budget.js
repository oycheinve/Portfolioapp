// Budżet miesięczny: tabela kategorii jak w arkuszu – plan, wydane, pozostało (plan − wydane), typ.
// Dane w localStorage (`wealth-app-budget-v1`: { 'RRRR-MM': [wiersze] }) – poza modelem portfela; prefiks
// „wealth-app-” sprawia, że budżet trafia do kopii zapasowej JSON i synchronizacji ustawień w chmurze.

export const BUDGET_KEY = 'wealth-app-budget-v1';

export const BUDGET_TYPES = ['Transport', 'Inwestycje', 'Stałe koszty', 'Zdrowie', 'Życie', 'Oszczędności', 'Inne'];

// Przykładowe kategorie miesiąca bez zapisanych danych (dla nowego użytkownika): ogólne kategorie z losowymi,
// zaokrąglonymi kwotami w podanych zakresach; losowanie zależne od miesiąca (stałe przy odświeżaniu), wydane = 0
export const DEMO_ROWS = [
  { name: 'Jedzenie', range: [800, 1400], step: 50, type: 'Życie' },
  { name: 'Mieszkanie i rachunki', range: [900, 2000], step: 50, type: 'Stałe koszty' },
  { name: 'Transport', range: [150, 400], step: 10, type: 'Transport' },
  { name: 'Zdrowie', range: [50, 200], step: 10, type: 'Zdrowie' },
  { name: 'Chemia i kosmetyki', range: [50, 150], step: 10, type: 'Życie' },
  { name: 'Rozrywka i subskrypcje', range: [60, 250], step: 10, type: 'Stałe koszty' },
  { name: 'Ubrania', range: [50, 250], step: 10, type: 'Życie' },
  { name: 'Inwestycje', range: [200, 800], step: 50, type: 'Inwestycje' },
  { name: 'Oszczędności', range: [100, 500], step: 50, type: 'Oszczędności' },
  { name: 'Nieprzewidziane wydatki', range: [100, 300], step: 10, type: 'Inne' },
];

let seq = 0;
export const newRowId = () => `b${Date.now().toString(36)}${(seq += 1).toString(36)}`;

export function monthKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

export function shiftMonth(key, delta) {
  const [y, m] = key.split('-').map(Number);
  return monthKey(new Date(y, m - 1 + delta, 1));
}

export function readBudget() {
  try {
    const v = JSON.parse(localStorage.getItem(BUDGET_KEY) || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

// Zapis tylko przy faktycznej zmianie; zgłoszenie zmiany ustawień (`wealth-app-prefs-changed`) – synchronizacja
// z chmurą wysyła wtedy aktualny budżet, a po odświeżeniu nie nadpisuje go starszą kopią z chmury
export const PREFS_CHANGED_EVENT = 'wealth-app-prefs-changed';
export function writeBudget(data) {
  try {
    const json = JSON.stringify(data);
    if (localStorage.getItem(BUDGET_KEY) === json) return true;
    localStorage.setItem(BUDGET_KEY, json);
    window.dispatchEvent(new CustomEvent(PREFS_CHANGED_EVENT, { detail: { key: BUDGET_KEY } }));
    return true;
  } catch {
    return false;
  }
}

// Dziennik szybkich zakupów (`wealth-app-budget-log-v1`: { 'RRRR-MM': [{ id, rowId, name, amount, note, at }] }) –
// osobny klucz, by nie zmieniać kształtu danych budżetu; prefiks „wealth-app-” → kopia zapasowa i chmura
export const BUDGET_LOG_KEY = 'wealth-app-budget-log-v1';
export const LOG_LIMIT = 200;
export function readBudgetLog() {
  try {
    const v = JSON.parse(localStorage.getItem(BUDGET_LOG_KEY) || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}
export function writeBudgetLog(log) {
  try {
    const json = JSON.stringify(log);
    if ((localStorage.getItem(BUDGET_LOG_KEY) || '{}') === json) return true;
    localStorage.setItem(BUDGET_LOG_KEY, json);
    window.dispatchEvent(new CustomEvent(PREFS_CHANGED_EVENT, { detail: { key: BUDGET_LOG_KEY } }));
    return true;
  } catch {
    return false;
  }
}

// Zmiany planu z komentarzem (`wealth-app-budget-plan-notes-v1`: { 'RRRR-MM': [{ id, at, total, moves, note }] }) –
// osobny klucz (kształt budżetu bez zmian), prefiks „wealth-app-” → kopia zapasowa i chmura. Najnowsze na początku.
export const PLAN_NOTES_KEY = 'wealth-app-budget-plan-notes-v1';
export const PLAN_NOTES_LIMIT = 50;
export function readPlanNotes() {
  try {
    const v = JSON.parse(localStorage.getItem(PLAN_NOTES_KEY) || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}
export function writePlanNotes(notes) {
  try {
    const json = JSON.stringify(notes);
    if ((localStorage.getItem(PLAN_NOTES_KEY) || '{}') === json) return true;
    localStorage.setItem(PLAN_NOTES_KEY, json);
    window.dispatchEvent(new CustomEvent(PREFS_CHANGED_EVENT, { detail: { key: PLAN_NOTES_KEY } }));
    return true;
  } catch {
    return false;
  }
}

// Różnica kwot planowanych (przed → po, wiersze po id; nowe / usunięte kategorie to wzrost / spadek do 0).
// total – zmiana łącznego planu (+ zasilenie, − obcięcie); moves – przesunięcia: { from, to, amount };
// from: null = dodatkowe środki (zasilenie), to: null = zdjęte z budżetu. Brak zmian kwot planowanych → null.
export function planChange(before = [], after = []) {
  const r2 = (v) => Math.round(v * 100) / 100;
  const label = (r) => String(r?.name || '').trim() || 'bez nazwy';
  const map = new Map();
  for (const r of before || []) map.set(r.id, { name: label(r), from: num(r.planned), to: 0 });
  for (const r of after || []) {
    const cur = map.get(r.id);
    if (cur) Object.assign(cur, { name: label(r), to: num(r.planned) });
    else map.set(r.id, { name: label(r), from: 0, to: num(r.planned) });
  }
  const deltas = [...map.values()].map((x) => ({ name: x.name, delta: r2(x.to - x.from) })).filter((x) => Math.abs(x.delta) >= 0.005);
  if (!deltas.length) return null;
  const down = deltas.filter((d) => d.delta < 0).map((d) => ({ ...d, left: -d.delta })).sort((a, b) => b.left - a.left);
  const up = deltas.filter((d) => d.delta > 0).map((d) => ({ ...d, left: d.delta })).sort((a, b) => b.left - a.left);
  const moves = [];
  for (const t of up) {
    for (const f of down) {
      const v = r2(Math.min(t.left, f.left));
      if (v <= 0) continue;
      moves.push({ from: f.name, to: t.name, amount: v });
      f.left = r2(f.left - v);
      t.left = r2(t.left - v);
    }
    if (t.left > 0) moves.push({ from: null, to: t.name, amount: t.left });
  }
  for (const f of down) if (f.left > 0) moves.push({ from: f.name, to: null, amount: f.left });
  return { total: r2(deltas.reduce((s, d) => s + d.delta, 0)), moves };
}

// Prosty generator pseudolosowy z ziarnem (miesiąc „RRRR-MM”) – te same kwoty przy każdym otwarciu tego miesiąca
const seeded = (seed) => {
  let h = 2166136261;
  for (const c of String(seed)) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507) ^ Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
};
export const demoRows = (seed = monthKey()) => {
  const rnd = seeded(seed);
  return DEMO_ROWS.map(({ range: [min, max], step, ...r }) => ({ id: newRowId(), ...r, planned: Math.round((min + rnd() * (max - min)) / step) * step, spent: 0 }));
};

// Kwota z tabeli budżetu: liczba albo tekst z przecinkiem dziesiętnym i spacjami („974,39”, „1 234,50”)
export const parseAmount = (v) => num(v);
function num(v) {
  const n = Number(String(v ?? '').replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
}

export function rowLeft(r) {
  return num(r.planned) - num(r.spent);
}

// Kategoria powiązana z kontem oszczędnościowym (row.savings = { accountId, dir: 'out' | 'in' }): wpis w budżecie
// zapisuje wypłatę ('out', domyślnie – odejmuje ze stanu konta) albo wpłatę ('in') na tym koncie. Taka kategoria to
// transfer – widoczna w tabeli, ale poza sumą wydatków bieżących (RAZEM, statystyki, podsumowania, koszty życia).
export const isTransferRow = (r) => !!r?.savings?.accountId;

export function budgetTotals(rows) {
  const all = rows || [];
  const cons = all.filter((r) => !isTransferRow(r));
  const tr = all.filter(isTransferRow);
  const planned = cons.reduce((s, r) => s + num(r.planned), 0);
  const spent = cons.reduce((s, r) => s + num(r.spent), 0);
  const byType = BUDGET_TYPES.map((t) => {
    const list = cons.filter((r) => (r.type || 'Inne') === t);
    return { type: t, planned: list.reduce((s, r) => s + num(r.planned), 0), spent: list.reduce((s, r) => s + num(r.spent), 0) };
  }).filter((x) => x.planned > 0 || x.spent > 0);
  const transfer = { planned: tr.reduce((s, r) => s + num(r.planned), 0), spent: tr.reduce((s, r) => s + num(r.spent), 0), count: tr.length };
  return { planned, spent, left: planned - spent, used: planned > 0 ? spent / planned : 0, over: cons.filter((r) => rowLeft(r) < -0.004).length, byType, transfer };
}

// Dzienna statystyka kategorii jedzeniowej: dni do końca miesiąca (z dzisiejszym) i średnia dzienna kwota do wydania
export const DAILY_KEY = 'wealth-app-budget-daily';
const FOOD_RE = /jedzeni|żywnoś|zywnos|spożyw|spozyw|zakupy spo|food/i;
export function defaultFoodRow(rows) {
  const named = rows.filter((r) => String(r.name || '').trim());
  return named.find((r) => FOOD_RE.test(r.name)) || named.find((r) => r.type === 'Życie') || named[0] || null;
}
// closedToday – dzisiejsze wydatki spisane (zadanie odhaczone): pozostałe dni liczone od jutra
export function dailyAllowance(row, month, now = new Date(), { closedToday = false } = {}) {
  const [y, m] = month.split('-').map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();
  const current = monthKey(now);
  const daysLeft = month === current ? daysInMonth - now.getDate() + (closedToday ? 0 : 1) : month > current ? daysInMonth : 0;
  const planned = row ? num(row.planned) : 0;
  const left = row ? rowLeft(row) : 0;
  return { daysInMonth, daysLeft, planned, left, perDay: daysLeft > 0 ? Math.max(0, left) / daysLeft : 0, planPerDay: planned / daysInMonth, past: month < current };
}

// Tempo wydatków w bieżącym miesiącu (prognoza na koniec miesiąca) – wyłącznie z historii danej kategorii:
// • opłata jednorazowa / stała – typ „Stałe koszty”, „Inwestycje”, „Oszczędności” albo najwyżej jeden wpis w
//   miesiącu (np. abonament Canal+, bilet miesięczny): prognoza = wydane, a gdy mniej niż plan – plan (bez
//   przeliczania dziennym tempem); ostrzeżenie tylko przy faktycznym przekroczeniu planu;
// • kategoria w pełni wykorzystana (pozostało 0) bez wpisu dzisiaj – prognoza = wydane;
// • pozostałe (kilka wpisów) – średnie dzienne tempo tej kategorii (wydane / dni, które minęły × dni w miesiącu).
// entries – dziennik miesiąca (wpisy z „Dodaj zakup” / paragonów: { rowId, amount, at }). Od 3. dnia miesiąca.
const ONE_OFF_TYPES = new Set(['Stałe koszty', 'Inwestycje', 'Oszczędności']);
// minDays – od którego dnia miesiąca liczyć (domyślnie 3: wykresy i Trener); kafelek „Na co dzień” podaje 1 –
// w 1.–2. dniu prognoza wstępna (early: true), liczona z tempa dla kategorii codziennych
// closedToday (zamknięcie dnia, budgetDayClose.js): true – dziś spisany, liczony jako pełny dzień; false – dzień
// otwarty: tempo z dni zamkniętych (bez dzisiejszych wpisów), dziś co najmniej to tempo albo to, co już wydano;
// undefined (brak zadania „Spisać wydatki”) – jak dotąd. todaySpent – wydane dziś (gdy wpisy nie mają czasu).
export function spendingPace(row, month, now = new Date(), entries = [], { minDays = 3, closedToday, todaySpent } = {}) {
  if (!row || month !== monthKey(now)) return null;
  const [y, m] = month.split('-').map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();
  const elapsed = now.getDate();
  const spent = num(row.spent);
  const planned = num(row.planned);
  if (elapsed < minDays || spent <= 0) return null;
  const early = elapsed < 3;
  const own = (entries || []).filter((e) => e && e.rowId === row.id);
  const today = now.toLocaleDateString('sv');
  const todayMoved = own.some((e) => e.at && new Date(e.at).toLocaleDateString('sv') === today);
  const result = (projected, mode) => ({ projected, planned, diff: projected - planned, over: planned > 0 && projected > planned + 0.004, elapsed, daysInMonth, mode, early });
  if (ONE_OFF_TYPES.has(row.type) || (own.length <= 1 && !early)) return result(Math.round(Math.max(spent, planned) * 100) / 100, 'oneoff');
  if (planned > 0 && spent >= planned - 0.004 && !todayMoved) return result(Math.round(spent * 100) / 100, 'closed');
  if (closedToday === false && elapsed > 1) {
    const today0 = todaySpent ?? own.filter((e) => e.at && new Date(e.at).toLocaleDateString('sv') === today).reduce((acc, e) => acc + num(e.amount), 0);
    const done = Math.max(0, spent - today0);
    const rate = done / (elapsed - 1);
    return result(Math.round(done + Math.max(today0, rate) + rate * (daysInMonth - elapsed)), 'pace');
  }
  return result(Math.round((spent / elapsed) * daysInMonth), 'pace');
}

// Tempo per kategoria (wspólne: Budżet, wykresy, Trener na serwerze) – dzienny budżet („Jedzenie: Y zł / dzień”)
// i prognoza na koniec miesiąca („przy obecnym tempie wydasz ok. X zł”) wyłącznie dla kategorii zmiennych /
// codziennych: bez stałych opłat (Stałe koszty, Inwestycje, Oszczędności), transferów na konto i kategorii
// oznaczonych jako „zmienna / z góry” (rozliczane z góry, np. Pociągi). entries – dziennik miesiąca.
export function categoryPacing(rows, month, now = new Date(), entries = []) {
  return (rows || [])
    .filter((r) => String(r?.name || '').trim() && !isTransferRow(r) && !r.variable && !ONE_OFF_TYPES.has(r.type) && num(r.planned) > 0)
    .map((r) => {
      const d = dailyAllowance(r, month, now);
      const pace = spendingPace(r, month, now, entries);
      return {
        id: r.id,
        name: String(r.name).trim(),
        planned: Math.round(num(r.planned)),
        spent: Math.round(num(r.spent)),
        perDay: Math.round(d.perDay),
        planPerDay: Math.round(d.planPerDay),
        projected: pace ? Math.round(pace.projected) : null,
        overPct: pace && num(r.planned) > 0 ? Math.round(((pace.projected - num(r.planned)) / num(r.planned)) * 100) : null,
      };
    });
}
