// Miesięczne podsumowanie budżetu (AI, BETA): zagregowane liczby miesiąca (plan i wydatki w kategoriach, największe
// zakupy z dziennika, paragony, porównanie z poprzednim miesiącem) → /api/news-summary (tryb „budget”, czysty JSON).
// Archiwum per użytkownik: `wealth-app-budget-ai-v1` { 'RRRR-MM': { summary, stats, at, seen } } (urządzenie + chmura).
// Generowane automatycznie przy pierwszym otwarciu aplikacji w nowym miesiącu (za miesiąc poprzedni).
import { PREFS_CHANGED_EVENT, budgetTotals, isTransferRow, monthKey, parseAmount, readBudget, readBudgetLog, readPlanNotes, shiftMonth } from './budget.js';
import { logEvents, weekdayStats } from './spendingStats.js';
import { expenseStatsOn } from './expenseStats.js';
import { readReceipts } from './receipts.js';
import { requestBudgetSummary } from './newsAi.js';

export const BUDGET_AI_KEY = 'wealth-app-budget-ai-v1';
const MONTHS = ['styczeń', 'luty', 'marzec', 'kwiecień', 'maj', 'czerwiec', 'lipiec', 'sierpień', 'wrzesień', 'październik', 'listopad', 'grudzień'];
export const monthLabel = (key) => {
  const [y, m] = key.split('-').map(Number);
  return `${MONTHS[m - 1]} ${y}`;
};
// Kwoty z tabeli bywają tekstem z przecinkiem („974,39”) – ten sam odczyt co w tabeli budżetu (inaczej plan = 0 zł)
const money = (v) => Math.round(parseAmount(v) * 100) / 100;

export function readBudgetAi() {
  try {
    const v = JSON.parse(localStorage.getItem(BUDGET_AI_KEY) || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}
export function writeBudgetAi(all) {
  try {
    localStorage.setItem(BUDGET_AI_KEY, JSON.stringify(all));
    window.dispatchEvent(new CustomEvent(PREFS_CHANGED_EVENT, { detail: { key: BUDGET_AI_KEY } }));
  } catch {
    // brak localStorage
  }
}

// Statystyki miesiąca (także do wysłania do AI – tylko liczby i nazwy kategorii)
export function monthStats(month, data = readBudget(), log = readBudgetLog(), receipts = readReceipts()) {
  const rows = data[month] || [];
  if (!rows.length) return null;
  const t = budgetTotals(rows);
  const prevRows = data[shiftMonth(month, -1)] || [];
  const prev = prevRows.length ? budgetTotals(prevRows) : null;
  // Kategorie powiązane z kontem oszczędnościowym – transfery, nie wydatki (osobno, bez oceny przekroczeń)
  const categories = rows.filter((r) => !isTransferRow(r)).map((r) => ({ name: r.name || '(bez nazwy)', type: r.type || '', planned: money(r.planned), spent: money(r.spent) }));
  const transfers = rows.filter(isTransferRow).map((r) => ({ name: r.name || '(bez nazwy)', planned: money(r.planned), amount: money(r.spent), direction: r.savings.dir === 'in' ? 'wpłata na konto oszczędnościowe' : 'wypłata z konta oszczędnościowego' }));
  const top = [...(log[month] || [])].sort((a, b) => b.amount - a.amount).slice(0, 10).map((e) => ({ name: e.name, amount: money(e.amount), note: e.note || '' }));
  // Przekroczenie tylko, gdy wydano więcej niż plan (równe lub mniejsze – w planie)
  const overspent = categories.filter((c) => c.spent > c.planned + 0.005).map((c) => ({ ...c, over: money(c.spent - c.planned) }));
  return {
    month,
    label: monthLabel(month),
    planned: money(t.planned),
    spent: money(t.spent),
    left: money(t.planned - t.spent),
    categories,
    ...(transfers.length ? { transfers } : {}),
    top,
    overspent,
    receipts: receipts.filter((r) => (r.month || String(r.date || '').slice(0, 7)) === month).length,
    entries: (log[month] || []).length,
    previous: prev ? { planned: money(prev.planned), spent: money(prev.spent) } : null,
  };
}

// Nawyki miesiąca (Statystyki wydatków) – policzone w aplikacji, do AI idą tylko te liczby (kilkaset tokenów raz
// w miesiącu): zachcianki, zakupy z listy / poza listą, Pn–Cz vs Pt–Nd, zmiany planu z komentarzami, zwroty kaucji
export function habitsStats(month, data = readBudget(), log = readBudgetLog(), notes = readPlanNotes()) {
  const rows = (data[month] || []).filter((r) => !isTransferRow(r));
  const ids = new Set(rows.map((r) => r.id));
  const events = logEvents({ [month]: log[month] || [] }, (e) => ids.has(e.rowId));
  if (!events.length) return null;
  const r0 = (v) => Math.round(Number(v) || 0);
  const spend = events.filter((e) => !e.deposit);
  const total = spend.reduce((s, e) => s + e.amount, 0);
  const impulse = spend.reduce((s, e) => s + e.impulse, 0);
  const listed = spend.filter((e) => e.list !== null);
  const fromList = listed.reduce((s, e) => s + e.list, 0);
  const offList = listed.reduce((s, e) => s + (e.offList || 0), 0);
  const [y, m] = month.split('-').map(Number);
  const days = new Date(y, m, 0).getDate();
  const wd = weekdayStats(events, `${month}-${String(days).padStart(2, '0')}`, days);
  const impulseNotes = [...new Set(spend.filter((e) => e.impulse > 0).map((e) => String(e.impulseNote || e.note || '').trim()).filter(Boolean))].slice(0, 6).map((t) => t.slice(0, 40));
  const changes = (notes[month] || []).slice(0, 6);
  return {
    wydatki: r0(total),
    zachcianki: r0(impulse),
    zachcianki_proc: total > 0 ? Math.round((impulse / total) * 100) : 0,
    ...(impulseNotes.length ? { przyklady_zachcianek: impulseNotes } : {}),
    ...(listed.length ? { z_listy: r0(fromList), poza_lista: r0(offList), paragony_z_lista: listed.length } : {}),
    srednio_dziennie_pn_cz: wd.monThu,
    srednio_dziennie_pt_nd: wd.friSun,
    ...(changes.length ? { zmiany_planu: changes.map((c) => ({ zmiana_lacznie: r0(c.total), przesuniecia: (c.moves || []).slice(0, 3).map((x) => `${x.from || 'dodatkowe środki'} → ${x.to || 'poza budżet'} ${r0(x.amount)} zł`), ...(c.note ? { komentarz: String(c.note).slice(0, 100) } : {}) })) } : {}),
    ...(events.some((e) => e.deposit) ? { zwroty_kaucji: r0(-events.filter((e) => e.deposit).reduce((s, e) => s + e.amount, 0)) } : {}),
  };
}
// Ostatni komentarz AI do nawyków (z podsumowania z ostatnich ~45 dni) – nad wykresami wydatków
// Komentarz do nawyków z podsumowania danego miesiąca (wyświetlany przy tym miesiącu, nie przy następnym)
export function habitsCommentFor(month, all = readBudgetAi()) {
  const text = all[month]?.summary?.habits;
  return text ? `${monthLabel(month)}: ${text}` : null;
}
export function latestHabitsComment(all = readBudgetAi()) {
  const key = Object.keys(all).filter((k) => all[k]?.summary?.habits).sort().at(-1);
  if (!key || Date.now() - new Date(all[key].at).getTime() > 45 * 86400000) return null;
  return `${monthLabel(key)}: ${all[key].summary.habits}`;
}

export async function generateMonthSummary(month, { background = false } = {}) {
  const stats = monthStats(month);
  if (!stats) throw new Error('Brak budżetu w tym miesiącu');
  const habits = expenseStatsOn() ? habitsStats(month) : null;
  const res = await requestBudgetSummary({ month, label: stats.label, planned: stats.planned, spent: stats.spent, categories: stats.categories, ...(stats.transfers ? { transfers: stats.transfers } : {}), top: stats.top, receipts: stats.receipts, previous: stats.previous, ...(habits ? { habits } : {}) }, { background });
  const all = readBudgetAi();
  all[month] = { summary: res.summary, stats, at: new Date().toISOString(), seen: false };
  writeBudgetAi(all);
  return all[month];
}

// Start aplikacji w nowym miesiącu: podsumowanie poprzedniego (raz – próba zapisana także przy błędzie na dany dzień)
const ATTEMPT_KEY = 'fintrack-budget-ai-attempt';
export async function autoMonthlySummary(today = new Date()) {
  const prev = shiftMonth(monthKey(today), -1);
  if (readBudgetAi()[prev]) return null;
  if (!(readBudget()[prev] || []).length) return null;
  const stamp = `${prev}|${today.toISOString().slice(0, 10)}`;
  try {
    if (localStorage.getItem(ATTEMPT_KEY) === stamp) return null;
    localStorage.setItem(ATTEMPT_KEY, stamp);
  } catch {
    // brak localStorage
  }
  return { month: prev, entry: await generateMonthSummary(prev, { background: true }) };
}
