// Etap 3: szeregi czasowe dla Centrum Wykresów – wycena historyczna wybranego wycinka portfela,
// wkład własny, rozbicie zysku, TWR, drawdown, benchmarki oraz dywidendy miesięczne/roczne.
import { benchmarkDefs, benchmarkLabel } from './constants.js';
import { intradayAt } from './intraday.js';
import { flowItems, isoDay, netFlows, resolveAccountIds, safeInterestFilter, tradeCashDelta, valuePortfolio } from './engine.js';

const DAY = 86400000;

function addDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  return isoDay(new Date(y, m - 1, d + n));
}

function daysBetween(a, b) {
  const [y1, m1, d1] = a.split('-').map(Number);
  const [y2, m2, d2] = b.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / DAY);
}

// Zakresy: 1 dzień i tydzień – notowania śróddzienne (co 5 min, gdy dostępne), dłuższe – każda sesja.
// W rzędzie najczęstsze, reszta (i miniony rok) pod „Więcej”. Dawne zapisy (2L, 3L) nadal działają.
export const RANGE_MAIN = [
  { value: '1D', label: '1D' },
  { value: '1W', label: '1T' },
  { value: '1M', label: '1M' },
  { value: '6M', label: '6M' },
  { value: 'YTD', label: 'YTD' },
];
export const RANGE_MORE = [
  { value: '3M', label: '3M' },
  { value: '1Y', label: '1R' },
  { value: '5Y', label: '5L' },
  { value: 'MAX', label: 'Max' },
];
export const RANGE_PRESETS = [...RANGE_MAIN, ...RANGE_MORE];
export const INTRADAY_RANGES = new Set(['1D', '1W']);
const MONTHS_BACK = { '1M': 1, '3M': 3, '6M': 6, '1Y': 12, '2Y': 24, '3Y': 36, '5Y': 60 };

// Wybór kont/klas: konfiguracje szybkiego wyboru
export function defaultSelection() {
  return { accounts: 'ALL', kinds: { STOCK: true, ETF: true, BONDS: true, CASH: true }, instruments: [], compare: false };
}

// Konta wyboru: 'ALL', filtr tekstowy (jak w statystykach) lub tablica id kont
export function selectionAccountIds(state, selection) {
  if (Array.isArray(selection.accounts)) return selection.accounts.filter((id) => state.accounts.some((a) => a.id === id));
  if (!selection.accounts || selection.accounts === 'ALL') return state.accounts.map((a) => a.id);
  return resolveAccountIds(state, selection.accounts);
}

export function isFullSelection(sel) {
  return sel.kinds.STOCK && sel.kinds.ETF && sel.kinds.BONDS && sel.kinds.CASH && !sel.compare;
}

function firstActivityDate(state, accountIds) {
  const dates = [
    ...state.cashflows.filter((c) => accountIds.includes(c.accountId)).map((c) => c.date),
    ...state.trades.filter((t) => accountIds.includes(t.accountId)).map((t) => t.date),
  ];
  return dates.length ? dates.reduce((m, d) => (d < m ? d : m)) : isoDay(new Date());
}

export function resolveRange(state, range, accountIds, today = isoDay(new Date())) {
  // Etap 5: zakres jawny { start, end }
  if (range && typeof range === 'object') {
    const first = addDays(firstActivityDate(state, accountIds), -1);
    const end = range.end > today ? today : range.end;
    return { start: range.start < first ? first : range.start, end };
  }
  const [ty, tm, td] = today.split('-').map(Number);
  let start;
  let end = today;
  if (range === '1D') start = addDays(today, -1);
  else if (range === '1W') start = addDays(today, -7);
  else if (MONTHS_BACK[range]) start = isoDay(new Date(ty, tm - 1 - MONTHS_BACK[range], td));
  else if (range === 'YTD') start = `${ty - 1}-12-31`;
  else if (/^Y\d{4}$/.test(range)) {
    const y = Number(range.slice(1));
    start = `${y - 1}-12-31`;
    end = `${y}-12-31` < today ? `${y}-12-31` : today;
  } else start = addDays(firstActivityDate(state, accountIds), -1);
  const first = addDays(firstActivityDate(state, accountIds), -1);
  if (start < first) start = first;
  return { start, end };
}

// Siatka: każdy dzień sesyjny (pon–pt; w weekend kursy stoją – bez płaskich „schodków”), początek i koniec zawsze.
// Okres sprzed ~5,5 roku (historia Yahoo tygodniowa) – co tydzień.
const isWeekend = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  const wd = new Date(y, m - 1, d).getDay();
  return wd === 0 || wd === 6;
};
function buildGrid(start, end) {
  const weekly = addDays(end, -2000);
  const out = [start];
  for (let d = addDays(start, 1); d < end; d = addDays(d, d < weekly ? 7 : 1)) if (d < weekly || !isWeekend(d)) out.push(d);
  if (end > start) out.push(end);
  return out;
}

// Tryb śróddzienny (1D / 1T): znaczniki czasu 'RRRR-MM-DDTGG:MM' ze wszystkich notowań posiadanych walorów.
// 1D – ostatnia sesja od zamknięcia poprzedniej; 1T – ostatnie 7 dni.
function intradayGrid(range, start, end, intraday, symbols) {
  const all = new Set();
  // 1D – także poprzednia sesja (punkt startowy); 1T – ostatnie 7 dni
  const from = range === '1D' ? '' : start;
  for (const sym of symbols) for (const [t] of intraday?.[sym]?.points || []) if (t.slice(0, 10) > from && t.slice(0, 10) <= end) all.add(t);
  let ts = [...all].sort();
  if (ts.length < 2) return null;
  if (range === '1D') {
    // Start: ostatnie notowanie poprzedniej sesji z tej samej serii (spójny poziom cen, zmiana od wczorajszego zamknięcia)
    const day = ts.at(-1).slice(0, 10);
    const prev = ts.filter((t) => t < day).at(-1);
    ts = ts.filter((t) => t.startsWith(day));
    if (ts.length < 2) return null;
    return prev ? { grid: [prev, ...ts], start: prev.slice(0, 10), prevClose: true } : { grid: ts, start: day };
  }
  // Tydzień: co 15 min (mniej punktów, ten sam kształt)
  ts = ts.filter((t, i) => i === ts.length - 1 || Number(t.slice(14, 16)) % 15 === 0);
  return ts.length >= 2 ? { grid: ts, start: ts[0].slice(0, 10) } : null;
}

function instrumentMatches(sel, inst) {
  if (!inst) return false;
  if (sel.compare || sel.instruments.length > 0) return sel.instruments.includes(inst.id);
  return inst.kind === 'ETF' ? sel.kinds.ETF : sel.kinds.STOCK;
}

// Wartość i składowe wycinka portfela na dzień
function pointFor(state, sel, accountIds, date, resolver) {
  const v = valuePortfolio(state, { asOf: date, accountIds, priceLookup: (inst) => resolver.instrumentPLN(inst, date) });
  const instrumentMode = sel.instruments.length > 0;
  const useBonds = !instrumentMode && sel.kinds.BONDS;
  const useCash = !instrumentMode && sel.kinds.CASH;
  const anySecurities = instrumentMode || sel.kinds.STOCK || sel.kinds.ETF;

  const positions = v.positions.filter((p) => instrumentMatches(sel, p.instrument));
  const secValue = positions.reduce((s, p) => s + p.value, 0);
  const bondsValue = useBonds ? v.totals.bonds : 0;
  const cashValue = useCash ? v.totals.cash : 0;
  const value = secValue + bondsValue + cashValue;

  const instById = Object.fromEntries(state.instruments.map((i) => [i.id, i]));
  const inAcc = (x) => accountIds.includes(x.accountId) && x.date <= date;
  const tradeNet = (filterFn) =>
    state.trades.filter((t) => inAcc(t) && filterFn(instById[t.instrumentId])).reduce((s, t) => s - tradeCashDelta(state, t), 0);
  const income = v.income.filter(inAcc);
  const divNet = (filterFn) => income.filter((i) => i.type === 'DIVIDEND' && filterFn(instById[i.instrumentId])).reduce((s, i) => s + i.net, 0);
  const couponsNet = income.filter((i) => i.source === 'BOND').reduce((s, i) => s + i.net, 0);
  const isInterest = safeInterestFilter(state);
  const otherInterestNet = income.filter((i) => isInterest(i) && i.source !== 'BOND').reduce((s, i) => s + i.net, 0);
  // Kapitał obligacji: zakupy − kupony − wykupy (rejestr obligacji bez gotówki)
  const bondFlows = flowItems(state).filter((f) => String(f.source).startsWith('BOND_') && accountIds.includes(f.accountId) && f.date <= date);
  const bondNetFlows = bondFlows.reduce((s, f) => s + (f.type === 'DEPOSIT' ? 1 : -1) * f.amount, 0);
  const bondRedeemedGain = bondFlows.filter((f) => f.source === 'BOND_REDEEM').reduce((s, f) => s + (f.gain || 0), 0);
  const bondAccrued = v.bonds.reduce((s, b) => s + b.valuation.accruedNet, 0);
  const flows = netFlows(state, accountIds, null, date);

  const matchSel = (inst) => instrumentMatches(sel, inst);
  const all = () => true;
  const secContrib = anySecurities ? tradeNet(matchSel) - divNet(matchSel) : 0;
  const bondsContrib = bondNetFlows;
  const cashContrib = flows - (tradeNet(all) - divNet(all)) - bondsContrib;

  let contrib;
  if (isFullSelection(sel) && !instrumentMode) contrib = flows;
  else contrib = secContrib + (useBonds ? bondsContrib : 0) + (useCash ? cashContrib : 0);

  const dividends = anySecurities ? divNet(matchSel) : 0;
  const interest = (useBonds ? couponsNet + bondAccrued + bondRedeemedGain : 0) + (useCash ? otherInterestNet : 0);
  const profit = value - contrib;
  return {
    date,
    value,
    contrib,
    profit,
    dividends,
    interest,
    price: profit - dividends - interest,
    positions: positions.map((p) => ({ id: p.instrumentId, value: p.value, quantity: p.quantity })),
  };
}

/**
 * Główny generator szeregów.
 * Zwraca punkty z wartością, wkładem, zyskiem w okresie (PLN, rozbicie), indeksem TWR, drawdownem
 * oraz liniami benchmarków (% i „gdyby wpłaty szły w benchmark” w PLN).
 */
export function buildPortfolioSeries(state, { range, selection, benchmarks = [], resolver, intraday = null }) {
  const accountIds = selectionAccountIds(state, selection);
  const resolved = resolveRange(state, range, accountIds);
  const { end } = resolved;
  let { start } = resolved;
  const instById = Object.fromEntries(state.instruments.map((i) => [i.id, i]));
  const bDefs = benchmarkDefs(state.settings);
  // Siatka śróddzienna tylko z walorów posiadanych w wybranym wycinku – notowania sprzedanej / niewybranej spółki
  // (np. z USA do 22:00) dawały płaską linię po zamknięciu GPW
  const heldSymbols = () => {
    const ids = new Set(pointFor(state, selection, accountIds, end, resolver).positions.filter((x) => x.quantity > 1e-9).map((x) => x.id));
    return state.instruments.filter((i) => i.yahooSymbol && ids.has(i.id)).map((i) => i.yahooSymbol);
  };
  const intra = INTRADAY_RANGES.has(range) && intraday ? intradayGrid(range, start, end, intraday, heldSymbols()) : null;
  if (intra) start = intra.start;
  const dayOf = (d) => d.slice(0, 10);
  // Cena śróddzienna (PLN) – ostatnie notowanie ≤ czas; poza nim cena dzienna z resolvera
  // Jeden (bieżący) kurs waluty dla wszystkich punktów 1D / 1T – bez sztucznego skoku między kursem z zamknięcia
  // a bieżącym; ruch walut w ciągu dnia / tygodnia jest pomijalny wobec ruchu notowań
  const fxDay = (cur) => resolver.fxAt?.(cur, resolver.today || end) ?? 1;
  const instAt = (inst, d) => {
    if (d.length > 10 && inst?.yahooSymbol) {
      const s = intraday?.[inst.yahooSymbol];
      const v = intradayAt(s, d);
      if (v !== null) return v * fxDay(s.currency || inst.currency);
    }
    return resolver.instrumentPLN(inst, dayOf(d));
  };
  const benchAt = (id, d) => {
    const sym = bDefs[id]?.yahooSymbol;
    if (d.length > 10 && sym) {
      const s = intraday?.[sym];
      const v = intradayAt(s, d);
      if (v !== null) return v * fxDay(s.currency || bDefs[id].currency);
    }
    return resolver.benchmarkPLN(id, dayOf(d));
  };
  const dayPoints = new Map();
  const dayPoint = (d) => {
    if (!dayPoints.has(d)) dayPoints.set(d, pointFor(state, selection, accountIds, d, resolver));
    return dayPoints.get(d);
  };
  // Punkt śróddzienny: dzienny punkt (wkład, dywidendy, odsetki, obligacje, gotówka) + walory po cenie z danej chwili
  const intradayPoint = (t) => {
    const base = dayPoint(dayOf(t));
    let delta = 0;
    const positions = base.positions.map((pos) => {
      const price = instAt(instById[pos.id], t);
      const value = Number.isFinite(price) && pos.quantity ? pos.quantity * price : pos.value;
      delta += value - pos.value;
      return { ...pos, value };
    });
    const value = base.value + delta;
    const profit = value - base.contrib;
    return { ...base, date: t, value, profit, price: profit - base.dividends - base.interest, positions };
  };
  // Cały wycinek kont (bez filtra klas/instrumentów): wartości z zapisanych migawek dziennych,
  // które odzwierciedlają rzeczywiste wyceny z dnia – o ile jest ich wystarczająco dużo w okresie.
  const full = isFullSelection(selection) && selection.instruments.length === 0;
  const snapsByDate = new Map(state.snapshots.map((sn) => [sn.date, sn]));
  const inRange = state.snapshots.filter((sn) => sn.date > start && sn.date < end).map((sn) => sn.date);
  // Migawki tylko, gdy pokrywają co najmniej co drugi dzień okresu – przy rzadszych (aplikacja otwierana co kilka dni)
  // wykres łączyłby odległe punkty i wyglądał na spłaszczony; wtedy gęsta siatka z dziennych kursów Yahoo
  const useSnaps = !intra && full && inRange.length >= daysBetween(start, end) / 2;
  const grid = intra ? intra.grid : useSnaps ? [start, ...inRange, end] : buildGrid(start, end);
  const raw = grid.map((d) => {
    if (d.length > 10) return intradayPoint(d);
    const p = intra ? { ...dayPoint(d) } : pointFor(state, selection, accountIds, d, resolver);
    // Migawki tylko w trybie migawek – w wycenie historycznej pojedyncze dni z migawką (cena z pory zapisu) robiły „ząbki”;
    // ceny z migawek i tak służą resolverowi dla walorów bez historii Yahoo
    const snap = useSnaps && d < end ? snapsByDate.get(d) : null;
    if (snap) {
      p.value = accountIds.reduce((acc, id) => acc + (snap.accounts?.[id]?.value || 0), 0);
      p.profit = p.value - p.contrib;
      p.price = p.profit - p.dividends - p.interest;
    }
    return p;
  });

  const base = raw[0];
  let twrIndex = 1;
  let peak = 1;
  const benchState = Object.fromEntries(benchmarks.map((id) => [id, { units: 0, start: benchAt(id, grid[0]) }]));
  const instStart = {};
  for (const inst of state.instruments) instStart[inst.id] = instAt(inst, grid[0]);

  let maxDrawdown = 0;
  const points = raw.map((p, i) => {
    if (i > 0) {
      const prev = raw[i - 1];
      const flow = p.contrib - prev.contrib;
      const denom = prev.value + 0.5 * flow;
      const r = denom > 1e-6 ? (p.value - prev.value - flow) / denom : 0;
      if (Number.isFinite(r) && r > -1) twrIndex *= 1 + r;
    }
    peak = Math.max(peak, twrIndex);
    const drawdown = twrIndex / peak - 1;
    maxDrawdown = Math.min(maxDrawdown, drawdown);
    const out = {
      date: p.date,
      value: p.value,
      contrib: p.contrib,
      income: p.dividends + p.interest, // skumulowane dywidendy i odsetki (od początku)
      profitTotal: p.profit,
      profit: p.profit - base.profit,
      profitPrice: p.price - base.price,
      profitDividends: p.dividends - base.dividends,
      profitInterest: p.interest - base.interest,
      twr: twrIndex - 1,
      drawdown,
    };
    // Benchmarki: % od początku okresu oraz symulacja tych samych przepływów (PLN)
    for (const id of benchmarks) {
      const b = benchState[id];
      const price = benchAt(id, p.date);
      if (!Number.isFinite(price) || !Number.isFinite(b.start) || b.start <= 0) continue;
      const flow = i === 0 ? p.value : p.contrib - raw[i - 1].contrib;
      b.units += flow / price;
      out[`b_${id}_pct`] = price / b.start - 1;
      out[`b_${id}_value`] = b.units * price;
      b.peak = Math.max(b.peak || 0, price);
      out[`b_${id}_dd`] = price / b.peak - 1;
    }
    // Porównanie instrumentów: zmiana ceny %, wartość pozycji i drawdown ceny
    if (selection.instruments.length > 0) {
      for (const id of selection.instruments) {
        const price = instAt(instById[id], p.date);
        const s = instStart[id];
        if (Number.isFinite(price) && Number.isFinite(s) && s > 0) {
          out[`i_${id}_pct`] = price / s - 1;
          instStart[`${id}_peak`] = Math.max(instStart[`${id}_peak`] || 0, price);
          out[`i_${id}_dd`] = price / instStart[`${id}_peak`] - 1;
        }
        out[`i_${id}_value`] = p.positions.filter((x) => x.id === id).reduce((acc, x) => acc + x.value, 0);
      }
    }
    return out;
  });

  const last = points[points.length - 1];
  // 1D: linia od otwarcia sesji do ostatniego notowania (teraz albo zamknięcie); poprzednie zamknięcie – tylko poziom
  // odniesienia (zysk / TWR w okresie nadal liczone od niego)
  const prevClose = intra?.prevClose ? points[0].value : null;
  const shown = intra?.prevClose ? points.slice(1) : points;
  const years = daysBetween(start, end) / 365.25;
  return {
    start,
    end,
    accountIds,
    valueSource: intra ? 'intraday' : useSnaps ? 'snapshots' : 'revaluation',
    intraday: !!intra,
    session: !!intra && range === '1D',
    prevClose,
    points: shown,
    summary: {
      value: last.value,
      contrib: last.contrib,
      profit: last.profit,
      profitPrice: last.profitPrice,
      profitDividends: last.profitDividends,
      profitInterest: last.profitInterest,
      twr: last.twr,
      annualized: years >= 1 ? Math.pow(1 + last.twr, 1 / years) - 1 : null,
      maxDrawdown,
      currentDrawdown: last.drawdown,
      benchmarks: Object.fromEntries(benchmarks.map((id) => [id, { pct: last[`b_${id}_pct`], value: last[`b_${id}_value`], label: benchmarkLabel(state.settings, id) }])),
    },
  };
}

// Dywidendy z rejestru przychodów dla wyboru (konta + instrumenty/klasy)
export function dividendEvents(state, selection, { net = true } = {}) {
  const accountIds = selectionAccountIds(state, selection);
  const instById = Object.fromEntries(state.instruments.map((i) => [i.id, i]));
  const v = valuePortfolio(state, { asOf: isoDay(new Date()), accountIds, priceLookup: () => null });
  return v.income
    .filter((i) => i.type === 'DIVIDEND' && accountIds.includes(i.accountId) && i.date <= isoDay(new Date()))
    .filter((i) => {
      const inst = instById[i.instrumentId];
      if (!inst) return selection.instruments.length === 0 && (selection.kinds.STOCK || selection.kinds.ETF);
      return instrumentMatches(selection, inst);
    })
    .map((i) => ({ date: i.date, amount: net ? i.net : Number(i.gross) || 0, instrumentId: i.instrumentId, accountId: i.accountId }));
}

const MONTHS = ['Sty', 'Lut', 'Mar', 'Kwi', 'Maj', 'Cze', 'Lip', 'Sie', 'Wrz', 'Paź', 'Lis', 'Gru'];

export function dividendsByMonth(events, year) {
  const rows = MONTHS.map((m, i) => ({ month: m, idx: i, current: 0, previous: 0 }));
  for (const e of events) {
    const y = Number(e.date.slice(0, 4));
    const m = Number(e.date.slice(5, 7)) - 1;
    if (y === year) rows[m].current += e.amount;
    else if (y === year - 1) rows[m].previous += e.amount;
  }
  return rows;
}

// Ostatnie 12 miesięcy (do bieżącego włącznie): [{ key: 'RRRR-MM', label: 'RRRR/MM', amount }]
export function dividendsLast12(events, today = new Date()) {
  const rows = [];
  for (let i = 11; i >= 0; i -= 1) {
    const d = new Date(today.getFullYear(), today.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    rows.push({ key, label: key.replace('-', '/'), amount: 0 });
  }
  const byKey = new Map(rows.map((r) => [r.key, r]));
  for (const e of events) {
    const r = byKey.get(String(e.date).slice(0, 7));
    if (r) r.amount += e.amount;
  }
  return rows;
}

export function dividendsByYear(events, today = new Date()) {
  const map = new Map();
  for (const e of events) {
    const y = Number(e.date.slice(0, 4));
    map.set(y, (map.get(y) || 0) + e.amount);
  }
  const years = [...map.keys()].sort();
  if (!years.length) return [];
  const out = [];
  for (let y = years[0]; y <= Math.max(years[years.length - 1], today.getFullYear()); y += 1) {
    const total = map.get(y) || 0;
    const months = y === today.getFullYear() ? today.getMonth() + 1 : 12;
    out.push({ year: String(y), total, monthlyAvg: total / months, partial: y === today.getFullYear() });
  }
  return out;
}
