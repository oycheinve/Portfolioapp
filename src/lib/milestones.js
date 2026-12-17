// Automatyczne kamienie milowe (Cele): progi odhaczane same na podstawie portfela – wartość całego portfela, zysk całkowity,
// stopa zwrotu i dywidendy netto z ostatnich 12 miesięcy. Bez górnego limitu: po ostatnim progu z listy kolejne
// są podwajane. Data pierwszego osiągnięcia progu zapisywana per użytkownik (`wealth-app-milestones-v1`, urządzenie
// + chmura) – osiągnięty próg zostaje odhaczony także po chwilowym spadku wartości.
import { PREFS_CHANGED_EVENT } from './budget.js';

export const MILESTONES_KEY = 'wealth-app-milestones-v1';

// Progi gęsto na starcie, coraz rzadziej dalej (ok. ×1,2–1,5 na początku, ×1,3–1,5 wyżej); po ostatnim – podwajanie.
// „Wartość portfela” zastąpiła „Wartość wpłaconą” (nowe id – zapisane daty starej ścieżki zostają, ale nie są pokazywane). Pasek progów przewija się sam do następnego progu..
export const MILESTONE_TRACKS = [
  { id: 'value', label: 'Wartość portfela', hint: 'łączna wartość całego portfela (wszystkie konta)', unit: 'zł', steps: [5000, 10000, 25000, 50000, 75000, 100000, 150000, 250000, 500000, 750000, 1000000, 2000000] },
  { id: 'gain', label: 'Zysk wygenerowany', hint: 'zysk całkowity od początku (kursy, dywidendy, odsetki)', unit: 'zł', steps: [500, 1000, 2500, 5000, 10000, 25000, 50000, 100000, 250000, 500000] },
  { id: 'gainPct', label: 'Procent zysku', hint: 'stopa zwrotu portfela od początku', unit: '%', steps: [5, 10, 25, 50, 75, 100, 200, 300] },
  { id: 'dividends', label: 'Dywidendy roczne', hint: 'dywidendy netto z ostatnich 12 miesięcy', unit: 'zł/rok', steps: [100, 500, 1000, 2500, 5000, 10000, 25000, 50000] },
];

// Zakres kamieni milowych (`wealth-app-milestones-scope-v1`, urządzenie + chmura):
//   'default' – jak dotąd: wartość – cały majątek, zysk i procent – portfel inwestycyjny (bez poduszki);
//   'INVEST' – sam portfel inwestycyjny (bez kont oszczędnościowych i obligacji); 'ALL' – całość (wszystkie konta);
//   'CUSTOM' – wybrane konta. Każdy zakres (poza domyślnym) ma osobne daty osiągnięcia progów (`id@zakres`).
export const MILESTONES_SCOPE_KEY = 'wealth-app-milestones-scope-v1';
export const SCOPE_OPTIONS = [
  { value: 'default', label: 'Domyślnie (wartość – całość, zysk – inwestycje)' },
  { value: 'INVEST', label: 'Sam portfel inwestycyjny' },
  { value: 'ALL', label: 'Całość (wszystkie konta)' },
  { value: 'CUSTOM', label: 'Wybrane konta' },
];
export function readMilestoneScope() {
  try {
    const v = JSON.parse(localStorage.getItem(MILESTONES_SCOPE_KEY) || 'null');
    const mode = SCOPE_OPTIONS.some((o) => o.value === v?.mode) ? v.mode : 'default';
    return { mode, accounts: Array.isArray(v?.accounts) ? v.accounts.map(String) : [] };
  } catch {
    return { mode: 'default', accounts: [] };
  }
}
export function writeMilestoneScope(scope) {
  try {
    localStorage.setItem(MILESTONES_SCOPE_KEY, JSON.stringify(scope));
    window.dispatchEvent(new CustomEvent(PREFS_CHANGED_EVENT, { detail: { key: MILESTONES_SCOPE_KEY } }));
  } catch {
    // brak localStorage
  }
}
// Sufiks zapisu dat progów dla zakresu ('' – domyślny, zgodny z dotychczasowym zapisem)
export const scopeSuffix = (scope) => (!scope || scope.mode === 'default' ? '' : scope.mode === 'CUSTOM' ? `@c:${[...scope.accounts].sort().join(',')}` : `@${scope.mode}`);

// Progi do wyświetlenia: z listy, a powyżej ostatniego – podwajane, aż do pierwszego nieosiągniętego (bez limitu)
export function thresholds(track, value) {
  const out = [...track.steps];
  while (out.length < 200 && value >= out[out.length - 1]) out.push(out[out.length - 1] * 2);
  return out;
}

export function readMilestones() {
  try {
    const v = JSON.parse(localStorage.getItem(MILESTONES_KEY) || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}
function writeMilestones(all) {
  try {
    localStorage.setItem(MILESTONES_KEY, JSON.stringify(all));
    window.dispatchEvent(new CustomEvent(PREFS_CHANGED_EVENT, { detail: { key: MILESTONES_KEY } }));
  } catch {
    // brak localStorage
  }
}

// Stan ścieżki: wartość, progi (osiągnięty / data), następny próg i postęp od poprzedniego progu do następnego
export function trackStatus(track, value, saved = {}, suffix = '') {
  const v = Number.isFinite(value) ? value : 0;
  const list = thresholds(track, v);
  const reached = saved[track.id + suffix] || {};
  const items = list.map((t) => ({ value: t, done: v >= t || !!reached[t], at: reached[t] || null }));
  const nextIdx = items.findIndex((x) => !x.done);
  const next = nextIdx >= 0 ? items[nextIdx] : null;
  const prev = nextIdx > 0 ? items[nextIdx - 1].value : 0;
  const progress = next ? Math.max(0, Math.min(1, (v - prev) / (next.value - prev))) : 1;
  return { track, value: v, items, next, prev, progress, doneCount: items.filter((x) => x.done).length };
}

// Zapis nowo osiągniętych progów (data pierwszego przekroczenia); zwraca listę nowych [{ track, value }]
export function recordReached(values, today = new Date().toISOString().slice(0, 10), suffix = '') {
  const all = readMilestones();
  const fresh = [];
  for (const track of MILESTONE_TRACKS) {
    const v = values[track.id];
    if (!Number.isFinite(v)) continue;
    const saved = { ...(all[track.id + suffix] || {}) };
    for (const t of thresholds(track, v)) {
      if (v >= t && !saved[t]) {
        saved[t] = today;
        fresh.push({ track, value: t });
      }
    }
    all[track.id + suffix] = saved;
  }
  if (fresh.length) writeMilestones(all);
  return fresh;
}
