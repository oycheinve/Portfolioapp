// Osobisty Trener Finansowo-Nawykowy – silnik kompresji i korelacji (0 tokenów AI). Czysty moduł wspólny dla
// aplikacji i funkcji serwerowych: liczy WYŁĄCZNIE z danych przekazanych z Supabase (bez localStorage):
//   raw = { profile (owner_coach_profile), expenses (owner_expense_events), snapshots (owner_budget_snapshots),
//           budget ({ 'RRRR-MM': wiersze }), budgetLog ({ 'RRRR-MM': wpisy }), tasks ({ daily, weekly, monthly }:
//           { tasks, logs }), rules (reguły cykliczności zadań), planner (owner_planner.data), state (portfolios.data),
//           news (skróty ostatnich podsumowań dnia z Newsów), calendar (wycinek iCal właściciela: { events, context }
//           – opcjonalny; klasyfikacja dni i korelacje w ./calendarCoach.js) }
// Wynik – zwięzła „pigułka” liczbowa (~2–3 kB) do kontekstu Trenera (computeCoachPill) i mikro-delta tygodnia
// (coachDelta). sanitizeCoachPayload – anonimizacja przed wysłaniem do Gemini.
import { categoryPacing, defaultFoodRow } from './budget.js';
import { FOOD_GROUPS_KEY, expenseEvents, foodSplit, isWeekendDay, weekdayStats } from './spendingStats.js';
import { KNOWN_SHOPS } from './impulse.js';
import { tasksForDay } from './dailyTasks.js';
import { FREE_KEY, EMPTY_FREE, freeLabel, freeOnDay, normFree } from './freePeriods.js';
import { blockHours } from './planner.js';
import { calendarCorrelations, weekSplit } from './calendarCoach.js';

const r0 = (v) => Math.round(Number(v) || 0);
const r1 = (v) => Math.round((Number(v) || 0) * 10) / 10;
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 100) : null);
const pad = (n) => String(n).padStart(2, '0');
export const isoDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (id, n) => {
  const [y, m, d] = id.split('-').map(Number);
  return isoDay(new Date(y, m - 1, d + n));
};
const dowOf = (id) => {
  const [y, m, d] = id.split('-').map(Number);
  return (new Date(y, m - 1, d).getDay() + 6) % 7;
};
const DOW = ['Pn', 'Wt', 'Śr', 'Cz', 'Pt', 'Sb', 'Nd'];
const clip = (t, n) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, n);
const parseJson = (v, def) => {
  if (v && typeof v === 'object') return v;
  try {
    return JSON.parse(v || 'null') ?? def;
  } catch {
    return def;
  }
};

// Dane z ustawień konta (portfolios.ui_prefs: wartości jako tekst JSON) → obiekty
export function prefsData(uiPrefs = {}) {
  return {
    budget: parseJson(uiPrefs['wealth-app-budget-v1'], {}),
    budgetLog: parseJson(uiPrefs['wealth-app-budget-log-v1'], {}),
    planNotes: parseJson(uiPrefs['wealth-app-budget-plan-notes-v1'], {}),
    rules: parseJson(uiPrefs['wealth-app-task-rules-v1'], {}),
    free: normFree(parseJson(uiPrefs[FREE_KEY], EMPTY_FREE)),
    foodGroups: parseJson(uiPrefs[FOOD_GROUPS_KEY], {}),
    news: parseJson(uiPrefs['wealth-app-news-digests-v1'], []),
  };
}

// ── Finanse: zachcianki, godziny pracy, dyscyplina listy, Jedzenie, dni robocze vs weekend ──
function financeBlock(events, profile, today, foodName, foodGroups = {}) {
  const total = events.reduce((s, e) => s + e.amount, 0);
  const impulse = events.reduce((s, e) => s + e.impulse, 0);
  const listed = events.filter((e) => e.list !== null);
  const list = listed.reduce((s, e) => s + e.list, 0);
  const off = listed.reduce((s, e) => s + (e.offList || 0), 0);
  const income = Number(profile?.monthly_net_income ?? profile?.monthlyNetIncome) || 0;
  const hourly = income > 0 ? income / 168 : 0; // ~21 dni × 8 h
  const work = events.filter((e) => !isWeekendDay(e.date));
  const wknd = events.filter((e) => isWeekendDay(e.date));
  const share = (arr) => pct(arr.reduce((s, e) => s + e.impulse, 0), arr.reduce((s, e) => s + e.amount, 0));
  const days = weekdayStats(events, today, 56);
  // Weekend (Pt–Nd) jako sygnał tylko, gdy wyraźnie przekracza średnią poprzednich weekendów
  const weekends = [];
  // Ostatni ZAKOŃCZONY weekend (Pt–Nd ≤ dziś) i 7 poprzednich
  let fri0 = addDays(today, -((dowOf(today) - 4 + 7) % 7));
  if (addDays(fri0, 2) > today) fri0 = addDays(fri0, -7);
  for (let k = 0; k < 8; k += 1) {
    const fri = addDays(fri0, -7 * k);
    const sum = events.filter((e) => e.date >= fri && e.date <= addDays(fri, 2)).reduce((s, e) => s + e.amount, 0);
    weekends.push(sum);
  }
  const prevW = weekends.slice(1).filter((v) => v > 0);
  const meanW = prevW.length ? prevW.reduce((a, b) => a + b, 0) / prevW.length : 0;
  const weekendSpike = meanW > 0 && weekends[0] > meanW * 1.4 && weekends[0] - meanW >= 50;
  // Zachcianki w dni robocze (Pn–Cz): ostatnie 14 dni vs wcześniejsze 14
  const recentWork = work.filter((e) => e.date > addDays(today, -14));
  const olderWork = work.filter((e) => e.date <= addDays(today, -14) && e.date > addDays(today, -28));
  const food = foodName ? events.filter((e) => String(e.category || '').toLowerCase().includes(foodName.toLowerCase())) : [];
  const split = foodSplit(food, [], today.slice(0, 7), () => true, foodGroups);
  return {
    spent: r0(total),
    impulse: r0(impulse),
    impulsePct: pct(impulse, total),
    impulseWorkHours: hourly ? r1(impulse / hourly) : null,
    list: listed.length ? { fromList: r0(list), offList: r0(off), disciplinePct: pct(list, list + off), receipts: listed.length } : null,
    weekdays: {
      avgMonThu: days.monThu,
      avgFriSun: days.friSun,
      impulsePctMonThu: share(work),
      impulsePctFriSun: share(wknd),
      impulsePctMonThu14d: share(recentWork),
      impulsePctMonThuPrev14d: share(olderWork),
      lastWeekend: r0(weekends[0]),
      avgPrevWeekends: r0(meanW),
      weekendSpike,
    },
    // Ręczne wpisy (gdy brak paragonu) – co faktycznie kupiono; słowa powtarzające się w dni robocze i w zachciankach
    manualExpenseNotes: manualNotesDigest(events),
    noteWordsMonThu: noteWords(events, { monThuOnly: true }),
    impulseWords: noteWords(events, { impulseOnly: true }),
    food: foodName ? { category: foodName, spent: r0(food.reduce((s, e) => s + e.amount, 0)), split: split.groups.filter((g) => g.amount > 0).map((g) => `${g.group} ${r0(g.amount)}`), topShops: split.topShops.slice(0, 3).map((s) => `${clip(s.shop, 20)} ${r0(s.amount)}`) } : null,
  };
}

// ── Ręczne notatki wydatków (bez paragonu) – co faktycznie kupiono ──
const WDAY = ['pn', 'wt', 'śr', 'cz', 'pt', 'sb', 'nd'];
const STOP = new Set([...KNOWN_SHOPS, 'mail', 'numer', 'konto', 'telefon', 'oraz', 'dla', 'zakupy', 'zakup', 'obiad', 'kolacja', 'sniadanie', 'paragon', 'cos', 'troche', 'jakies', 'inne', 'rzeczy', 'pln', 'szt']);
const noteFold = (t) => String(t || '').toLowerCase().replace(/ł/g, 'l').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
// Opis zachcianki: impulse_note, a bez kolumny – nazwa pozycji oznaczonej jako zachcianka (wpis „Częściowo”)
const impulseTextOf = (e) => e.impulseNote || (e.items || []).find((it) => it.isImpulse && it.name && it.name !== e.note)?.name || '';
export function manualNotesDigest(events, limit = 850) {
  const manual = events.filter((e) => e.kind !== 'receipt' && String(e.note || '').trim());
  const rank = (e) => (e.kind !== 'receipt' ? (e.impulse > 0 ? 0 : 1) : 2);
  const pool = [...manual, ...events.filter((e) => e.kind === 'receipt' && e.impulse > 0)].sort((a, b) => rank(a) - rank(b) || b.date.localeCompare(a.date));
  const lines = [];
  let len = 0;
  for (const e of pool) {
    const imp = impulseTextOf(e);
    const line = scrubText(`${WDAY[dowOf(e.date)]} | ${clip(e.category, 20) || '—'} | ${r0(e.amount)} zł${e.impulse > 0 ? ` (zachcianka ${r0(e.impulse)} zł${imp ? `: ${clip(imp, 40)}` : ''})` : ''} | ${clip(e.note, 70)}`);
    if (len + line.length + 1 > limit) break;
    lines.push(line);
    len += line.length + 1;
  }
  return lines.join('\n');
}
// Powtarzające się słowa / produkty z ręcznych notatek i opisów zachcianek (np. „batonik 4”)
export function noteWords(events, { monThuOnly = false, impulseOnly = false, top = 8 } = {}) {
  const counts = {};
  for (const e of events) {
    if (e.kind === 'receipt' || (monThuOnly && dowOf(e.date) > 3) || (impulseOnly && !(e.impulse > 0))) continue;
    // anonimizacja PRZED podziałem na słowa (e-mail / numer rozbity na słowa ominąłby filtr)
    const text = scrubText(impulseOnly ? impulseTextOf(e) || e.note : `${e.note} ${impulseTextOf(e)}`);
    const seen = new Set();
    for (const w of noteFold(text).split(/[^a-z0-9]+/)) {
      if (w.length < 3 || /^\d+$/.test(w) || STOP.has(w) || seen.has(w)) continue;
      seen.add(w);
      counts[w] = (counts[w] || 0) + 1;
    }
  }
  return Object.entries(counts)
    .filter(([, n]) => n >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, top)
    .map(([w, n]) => `${w} ${n}`);
}

// ── Budget Drift względem bazy miesiąca: realokacje vs pompowanie, kierunki przesunięć ──
function movesOf(deltas = []) {
  const from = deltas.filter((d) => d.delta < 0).map((d) => ({ ...d, left: -d.delta }));
  const to = deltas.filter((d) => d.delta > 0).map((d) => ({ ...d, left: d.delta }));
  const out = [];
  for (const t of to) {
    for (const f of from) {
      if (t.left <= 0) break;
      const v = Math.min(t.left, f.left);
      if (v <= 0) continue;
      out.push({ from: f.name, to: t.name, amount: r0(v), fromVariable: !!f.variable });
      f.left -= v;
      t.left -= v;
    }
    if (t.left > 0) out.push({ from: '(ponad bazę)', to: t.name, amount: r0(t.left) });
  }
  return out;
}
function driftBlock(snapshots, budget, month, events, planNotes = {}) {
  const byMonth = {};
  for (const s of snapshots || []) (byMonth[s.month] ||= []).push(s);
  const lastOf = (m) => (byMonth[m] || []).sort((a, b) => String(a.day).localeCompare(String(b.day))).at(-1) || null;
  const months = Object.keys(byMonth).sort().slice(-3);
  const cur = lastOf(month);
  const rows = budget?.[month] || [];
  const variable = rows.filter((r) => r.variable).map((r) => clip(r.name, 30));
  // Czy nadwyżki z kategorii „zmiennych / z góry” zasilają potrzeby czy zachcianki (udział zachcianek w kategorii docelowej)
  const impulseShare = (name) => {
    const own = events.filter((e) => String(e.category || '').toLowerCase().includes(String(name).toLowerCase()));
    return pct(own.reduce((s, e) => s + e.impulse, 0), own.reduce((s, e) => s + e.amount, 0)) ?? 0;
  };
  const curMoves = cur ? movesOf(cur.deltas) : [];
  return {
    month: cur ? { type: cur.change_type, total: r0(cur.total_plan), baseline: r0(cur.baseline_total), inflation: r0(cur.inflation_amount), day: Number(String(cur.day).slice(8)), moves: curMoves.slice(0, 5) } : null,
    last3: months.map((m) => {
      const s = lastOf(m);
      const inflated = (byMonth[m] || []).some((x) => x.change_type === 'plan_inflation');
      const lateInflation = (byMonth[m] || []).some((x) => x.change_type === 'plan_inflation' && Number(String(x.day).slice(8)) > 15);
      return { month: m, type: s?.change_type || 'none', inflation: r0(s?.inflation_amount), inflated, lateInflation, moves: movesOf(s?.deltas).slice(0, 3).map((x) => `${x.from}→${x.to} ${x.amount}`) };
    }),
    variable,
    // Zmiany planu z komentarzem właściciela (powód zasilenia / przesunięcia), najnowsze 5
    notes: (Array.isArray(planNotes?.[month]) ? planNotes[month] : [])
      .filter((n) => n && String(n.note || '').trim())
      .slice(0, 5)
      .map((n) => ({ day: Number(String(n.at || '').slice(8, 10)) || null, total: r0(n.total), moves: (n.moves || []).slice(0, 3).map((m) => `${clip(m.from || '(nowe środki)', 30)}→${clip(m.to || '(poza budżet)', 30)} ${r0(m.amount)}`), comment: clip(n.note, 160) })),
    variableSurplus: curMoves.filter((x) => x.fromVariable).map((x) => ({ from: x.from, to: x.to, amount: x.amount, toImpulsePct: impulseShare(x.to) })),
  };
}

// ── Zadania, prokrastynacja, Planer ──
// Dni z okresów „Wolne” są pomijane w statystykach (inny rytm, plan zajęć nie obowiązuje) – nie psują średnich ani alarmów
function tasksBlock(tasks = {}, rules = {}, planner = null, events = [], today, free = EMPTY_FREE) {
  const daily = tasks.daily || { tasks: [], logs: [] };
  const weekly = tasks.weekly || { tasks: [], logs: [] };
  const done = new Set((daily.logs || []).map((l) => `${l.taskId}|${l.day}`));
  const pinned = new Set((planner?.pins || []).map((p) => `${p.kind}|${p.taskId}`));
  const days = [];
  for (let i = 1; i <= 28; i += 1) days.push(addDays(today, -i));
  const rate = { habit: [0, 0], oneoff: [0, 0], pinned: [0, 0], unpinned: [0, 0], heavy: [0, 0], light: [0, 0] };
  const perDay = {};
  for (const d of days) {
    if (freeOnDay(d, free)) continue;
    const list = tasksForDay(daily.tasks || [], d, rules, EMPTY_FREE);
    if (!list.length) continue;
    const ok = list.filter((t) => done.has(`${t.id}|${d}`)).length;
    perDay[d] = ok / list.length;
    for (const t of list) {
      const hit = done.has(`${t.id}|${d}`) ? 1 : 0;
      const k = t.isRecurring ? 'habit' : 'oneoff';
      rate[k][0] += hit;
      rate[k][1] += 1;
      const p = pinned.has(`daily|${t.id}`) ? 'pinned' : 'unpinned';
      rate[p][0] += hit;
      rate[p][1] += 1;
    }
    if (planner) {
      const h = blockHours(planner, d) >= 4 ? 'heavy' : 'light';
      rate[h][0] += ok;
      rate[h][1] += list.length;
    }
  }
  const r = (k) => (rate[k][1] ? pct(rate[k][0], rate[k][1]) : null);
  // Zadania tygodniowe: dni tygodnia wykonania (done_at) i przekładanie (wykonanie później niż tydzień zadania)
  const hist = new Array(7).fill(0);
  let late = 0;
  let total = 0;
  for (const l of weekly.logs || []) {
    if (!l.doneAt) continue;
    const d = isoDay(new Date(l.doneAt));
    if (d < addDays(today, -56) || freeOnDay(d, free)) continue;
    const w = dowOf(d);
    hist[w] += 1;
    total += 1;
    if (w >= 4) late += 1;
  }
  const topDays = hist
    .map((n, i) => [DOW[i], n])
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([d, n]) => `${d} ${n}`);
  // Nawyki ↔ zachcianki w dni robocze (Pn–Cz): dni z ≥80% zadań vs reszta
  const workDays = Object.keys(perDay).filter((d) => dowOf(d) <= 3);
  const imp = (d) => events.filter((e) => e.date === d).reduce((s, e) => s + e.impulse, 0);
  const good = workDays.filter((d) => perDay[d] >= 0.8);
  const bad = workDays.filter((d) => perDay[d] < 0.8);
  const avg = (arr) => (arr.length ? r0(arr.reduce((s, d) => s + imp(d), 0) / arr.length) : null);
  // Ostatnie 2 dni vs średnia (strażnik: spadek konsekwencji)
  const lastTwo = [addDays(today, -1), addDays(today, -2)].map((d) => perDay[d]).filter((v) => v !== undefined);
  const base = Object.values(perDay);
  return {
    dailyPct28d: base.length ? Math.round((base.reduce((a, b) => a + b, 0) / base.length) * 100) : null,
    lastTwoDaysPct: lastTwo.map((v) => Math.round(v * 100)),
    habitsPct: r('habit'),
    oneOffPct: r('oneoff'),
    pinnedPct: r('pinned'),
    unpinnedPct: r('unpinned'),
    heavyPlanDaysPct: r('heavy'),
    lightPlanDaysPct: r('light'),
    weeklyDoneDays: topDays,
    weeklyLatePct: pct(late, total),
    impulseOnGoodHabitDaysMonThu: avg(good),
    impulseOnWeakHabitDaysMonThu: avg(bad),
    freeNow: freeInfo(free, today),
  };
}

// Okres „Wolne” dziś / najbliższy (dla AI: neutralny czas poza zwykłym rytmem – bez oceniania zadań)
function freeInfo(free, today) {
  const p = freeOnDay(today, free) || (free.periods || []).filter((x) => x.from > today).sort((a, b) => a.from.localeCompare(b.from))[0];
  if (!p) return null;
  return { active: p.from <= today, label: clip(freeLabel(p), 40), from: p.from, to: p.to, habitsPaused: p.daily === 'pause' };
}

// Skład portfela (bez wyceny rynkowej): udział kont w ostatniej migawce wartości i walory z dodatnią liczbą sztuk
function compositionOf(state) {
  const last = (Array.isArray(state?.snapshots) ? state.snapshots : []).at(-1);
  const accounts = Array.isArray(state?.accounts) ? state.accounts : [];
  const vals = Object.entries(last?.accounts || {}).map(([id, v]) => ({ id, value: Number(v?.value) || 0 })).filter((x) => x.value > 0);
  const sum = vals.reduce((a, x) => a + x.value, 0);
  const byAccount = vals
    .sort((a, b) => b.value - a.value)
    .slice(0, 8)
    .map((x) => {
      const a = accounts.find((y) => y.id === x.id);
      return { type: a?.type || 'inne', pct: pct(x.value, sum) }; // bez nazw kont (mogą zawierać dane osobowe)
    });
  const qty = {};
  for (const t of Array.isArray(state?.trades) ? state.trades : []) qty[t.instrumentId] = (qty[t.instrumentId] || 0) + (t.side === 'SELL' ? -1 : 1) * (Number(t.quantity) || 0);
  const instruments = Array.isArray(state?.instruments) ? state.instruments : [];
  const holdings = Object.entries(qty)
    .filter(([, q]) => q > 1e-9)
    .map(([id]) => instruments.find((i) => i.id === id))
    .filter(Boolean)
    .slice(0, 20)
    .map((i) => clip(`${i.ticker || i.name || ''}${i.type ? ` (${i.type})` : ''}`, 60));
  return { byAccount, holdings };
}
const newsBlock = (news) =>
  (Array.isArray(news) ? news : [])
    .filter((n) => n && n.event)
    .slice(0, 7)
    .map((n) => ({ day: clip(n.day, 10), event: clip(n.event, 400), impact: (Array.isArray(n.impact) ? n.impact : []).slice(0, 3).map((x) => clip(x, 160)), sentiment: clip(n.sentiment, 12) }));

// ── Portfel: zmiana Net Worth (migawki dzienne), cel, skład portfela, podsumowania Newsów ──
function portfolioBlock(state, profile, news, today) {
  const snaps = Array.isArray(state?.snapshots) ? state.snapshots : [];
  const total = (s) => Object.values(s?.accounts || {}).reduce((a, v) => a + (Number(v?.value) || 0), 0);
  const last = snaps.at(-1);
  const prev = [...snaps].reverse().find((s) => s.date <= addDays(today, -28));
  const fire = state?.settings?.fire || {};
  const nw = last ? total(last) : null;
  return {
    netWorth: nw !== null ? r0(nw) : null,
    change28d: nw !== null && prev ? r0(nw - total(prev)) : null,
    goal: clip(profile?.main_goal ?? profile?.mainGoal, 160) || null,
    fireTargetPct: nw !== null && Number(fire.targetNetWorth) > 0 ? pct(nw, Number(fire.targetNetWorth)) : null,
    composition: compositionOf(state),
    news: newsBlock(news),
  };
}

// Pigułka: okno `days` dni do `now`
export function computeCoachPill(raw, { now = new Date(), days = 28 } = {}) {
  const today = isoDay(now);
  const from = addDays(today, -days);
  const month = today.slice(0, 7);
  const all = expenseEvents(raw.expenses || []).sort((a, b) => a.date.localeCompare(b.date));
  const events = all.filter((e) => e.date > from && e.date <= today);
  const rows = raw.budget?.[month] || [];
  const food = defaultFoodRow(rows);
  return {
    v: 1,
    period: { from, to: today, days },
    finance: financeBlock(events, raw.profile, today, food?.name || '', raw.foodGroups || {}),
    drift: driftBlock(raw.snapshots, raw.budget, month, events, raw.planNotes),
    pacing: categoryPacing(rows, month, now, raw.budgetLog?.[month] || []).slice(0, 8),
    tasks: tasksBlock(raw.tasks, raw.rules, raw.planner, all, today, normFree(raw.free)),
    portfolio: portfolioBlock(raw.state, raw.profile, raw.news, today),
    // Kalendarz (tylko gdy jest wycinek): etykiety dni, koszt ciężkiego dnia, okno terminów, efekt domina, 7 dni naprzód
    ...(raw.calendar ? { calendar: calendarCorrelations(raw, today, { days: 30, foodName: food?.name || '' }) } : {}),
  };
}

// Mikro-delta tygodnia (tryb „active”): ostatnie 7 dni vs poprzednie 7
export function coachDelta(raw, { now = new Date() } = {}) {
  const cur = computeCoachPill(raw, { now, days: 7 });
  const prevNow = new Date(now);
  prevNow.setDate(prevNow.getDate() - 7);
  const prev = computeCoachPill(raw, { now: prevNow, days: 7 });
  const d = (a, b) => (a === null || b === null || a === undefined || b === undefined ? null : a - b);
  return {
    week: cur.period,
    spent: cur.finance.spent,
    spentChange: d(cur.finance.spent, prev.finance.spent),
    impulse: cur.finance.impulse,
    impulseChange: d(cur.finance.impulse, prev.finance.impulse),
    impulsePctMonThu: cur.finance.weekdays.impulsePctMonThu,
    discipline: cur.finance.list?.disciplinePct ?? null,
    weekendSpike: cur.finance.weekdays.weekendSpike,
    drift: cur.drift.month,
    pacing: cur.pacing.filter((p) => p.overPct !== null).map((p) => `${p.name}: ${p.perDay} zł/dz., prognoza ${p.projected} (${p.overPct > 0 ? '+' : ''}${p.overPct}%)`),
    tasks: { dailyPct: computeCoachPill(raw, { now, days: 7 }).tasks.dailyPct28d, prevDailyPct: prev.tasks.dailyPct28d, weeklyDoneDays: cur.tasks.weeklyDoneDays },
    food: cur.finance.food,
    manualExpenseNotes: cur.finance.manualExpenseNotes,
    impulseWords: cur.finance.impulseWords,
    // Kalendarz: tydzień – dni zwykłe vs wyjazdowe; korelacje 30 dni; plan 7 dni; twarda liczba w 1. tygodniu miesiąca
    ...(cur.calendar
      ? {
          calendar: {
            week: weekSplit(raw, cur.period.to),
            correlations: { baseCity: cur.calendar.baseCity, dayCounts: cur.calendar.dayCounts, perDay: cur.calendar.perDay, heavyDayCost: cur.calendar.heavyDayCost, deadlineWindow: cur.calendar.deadlineWindow, domino: cur.calendar.domino },
            next7: cur.calendar.next7,
            includeHeavyCost: now.getDate() <= 7,
          },
        }
      : {}),
  };
}

// Minimalna próbka danych do zakończenia obserwacji: ≥15 wydatków z notatkami i ≥14 dni logów zadań
export function sampleReady(raw) {
  const notes = (raw.expenses || []).filter((e) => String(e.note || '').trim()).length;
  const logDays = new Set();
  for (const k of ['daily', 'weekly', 'monthly']) for (const l of raw.tasks?.[k]?.logs || []) if (l.doneAt) logDays.add(isoDay(new Date(l.doneAt)));
  const sorted = [...logDays].sort();
  const span = sorted.length ? Math.round((new Date(sorted.at(-1)) - new Date(sorted[0])) / 86400000) + 1 : 0;
  return { ok: notes >= 15 && span >= 14, notes, logSpanDays: span };
}

// ── Anonimizacja przed wysłaniem do Gemini ──
const SENSITIVE_KEYS = /^(email|e-mail|mail|user_?id|userid|uid|id|account_?id|accountid|iban|nrb|phone|telefon|name_?full|first_?name|last_?name|imie|nazwisko|token|endpoint|p256dh|auth)$/i;
export function scrubText(t) {
  return String(t)
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[e-mail]')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[id]')
    .replace(/\bPL\d{2}[\d ]{20,32}\b/gi, '[konto]')
    .replace(/\b\d(?:[ -]?\d){9,}\b/g, '[numer]')
    .replace(/(\+48[ -]?)?\b\d{3}[ -]\d{3}[ -]\d{3}\b/g, '[telefon]');
}
export function sanitizeCoachPayload(value, depth = 0) {
  if (depth > 8 || value === null || value === undefined) return value ?? null;
  if (typeof value === 'string') return scrubText(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => sanitizeCoachPayload(v, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEYS.test(k)) continue; // identyfikatory zadań / kont – nie są potrzebne AI
      out[k] = sanitizeCoachPayload(v, depth + 1);
    }
    return out;
  }
  return null;
}

// Strażnik (cron, 0 tokenów): reguły alarmów dla fazy „active”
export function coachAlarms(pill, now = new Date()) {
  const out = [];
  const t = pill.tasks;
  if (t.freeNow?.active) return out; // okres „Wolne” – Trener nie alarmuje
  if (pill.calendar?.today?.trip) return out; // dzień „Wyjazd” w kalendarzu – bez zaczepek o naukę i dyscyplinę
  if (t.lastTwoDaysPct.length === 2 && t.dailyPct28d !== null && t.lastTwoDaysPct.every((v) => v <= t.dailyPct28d - 25)) out.push({ id: 'consistency', ai: true, text: `2 dni z rzędu konsekwencja ${t.lastTwoDaysPct.join('% i ')}% (średnio ${t.dailyPct28d}%)` });
  const f = pill.finance.weekdays;
  if (f.impulsePctMonThu14d !== null && f.impulsePctMonThuPrev14d !== null && f.impulsePctMonThu14d >= f.impulsePctMonThuPrev14d + 10) out.push({ id: 'weekday-impulse', ai: true, text: `zachcianki w dni robocze ${f.impulsePctMonThu14d}% (wcześniej ${f.impulsePctMonThuPrev14d}%)` });
  const dm = pill.drift.month;
  if (dm && dm.type === 'plan_inflation' && now.getDate() > 15) out.push({ id: 'plan-inflation', ai: true, text: `budżet podniesiony o ${dm.inflation} zł ponad bazę po 15. dniu` });
  if (now.getDate() >= 10) {
    const main = pill.pacing.find((p) => p.name === pill.finance.food?.category) || pill.pacing[0];
    if (main && main.overPct !== null && main.overPct > 15 && (f.impulsePctMonThu14d ?? 0) >= (f.impulsePctMonThuPrev14d ?? 0)) out.push({ id: 'pace', ai: true, text: `${main.name}: prognoza ${main.projected} zł (+${main.overPct}% ponad plan) przy rosnących zachciankach` });
  }
  return out;
}
