// Powiadomienia o nowych dywidendach (0 tokenów AI) – czyste funkcje wspólne dla serwera (/api/push-cron, ręczne
// odświeżenie przez /api/push-test { dividends: true }) i testów.
//  • tylko instrumenty obecnie posiadane (akcje i ETF-y, ilość > 0, symbol Yahoo),
//  • źródła: historia dywidend z Yahoo (dzień dywidendy + stawka) i harmonogram dywidend z rejestru (ogłoszone /
//    zweryfikowane wypłaty z dniem wypłaty),
//  • baseline: pierwsze sprawdzenie symbolu zapisuje znane dywidendy BEZ powiadomień (brak fali za przeszłość),
//  • deduplikacja: klucz „symbol|dzień dywidendy|stawka” w stanie subskrypcji (push_subscriptions.last_sent.divSeen);
//    to samo zdarzenie z drugiego źródła (±4 dni, stawka ±1%) nie przychodzi drugi raz.
import { NOTIFY_TITLE, plural } from './notifyPlan.js';

export const DIVIDENDS_HOUR = 9; // raz dziennie od 9:00 (do 20:59) – po porannej aktualizacji danych Yahoo
export const DIV_RECENT_DAYS = 45; // nowe zdarzenia: dzień dywidendy najwyżej 45 dni wstecz (bieżący / kolejny rok)
const KEEP_DAYS = 550; // pamięć kluczy (stare – usuwane)
const TAX_FREE = new Set(['IKE', 'IKZE', 'OKI']);
const BELKA = 0.19;
const DAY = 86400000;

const ms = (iso) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
const addDays = (iso, n) => new Date(ms(iso) + n * DAY).toISOString().slice(0, 10);
const norm = (s) => String(s || '').trim().toUpperCase();

// Symbol Yahoo instrumentu (jak w aplikacji: yahooSymbol albo ticker + sufiks waluty)
const SUFFIX = { PLN: '.WA', EUR: '.DE', GBP: '.L', GBp: '.L', USD: '' };
export function divSymbol(inst) {
  if (inst?.yahooSymbol) return norm(inst.yahooSymbol);
  const t = norm(inst?.ticker);
  if (!t) return null;
  if (t.includes('.')) return t;
  return `${t}${SUFFIX[inst.currency || 'PLN'] ?? ''}`;
}
export const isStockLike = (inst) => !!inst && (!inst.kind || inst.kind === 'STOCK' || inst.kind === 'ETF') && !inst.alternative;

// Posiadane pozycje dywidendowe: { symbol, instrumentId, ticker, name, currency, qtyTaxFree, qtyTaxed }
// holdings – wynik computeHoldings (jeden wpis na konto × instrument)
export function heldDividendPositions(state, holdings) {
  const accounts = Object.fromEntries((state?.accounts || []).map((a) => [a.id, a]));
  const out = new Map();
  for (const h of holdings || []) {
    const inst = h.instrument || (state?.instruments || []).find((i) => i.id === h.instrumentId);
    if (!(h.quantity > 1e-9) || !isStockLike(inst)) continue;
    const symbol = divSymbol(inst);
    if (!symbol) continue;
    const acc = accounts[h.accountId];
    if (acc && (acc.type === 'SAVINGS' || acc.type === 'BONDS')) continue;
    if (!out.has(symbol)) out.set(symbol, { symbol, instrumentId: inst.id, ticker: inst.ticker || symbol, name: inst.name || inst.ticker || symbol, currency: inst.currency || 'PLN', qtyTaxFree: 0, qtyTaxed: 0 });
    const p = out.get(symbol);
    if (TAX_FREE.has(acc?.type)) p.qtyTaxFree += h.quantity;
    else p.qtyTaxed += h.quantity;
  }
  return [...out.values()];
}

// Zdarzenia z harmonogramu (rejestr) dla posiadanych instrumentów: { symbol, exDate, payDate, dps, currency, source }
export function scheduleEvents(state, positions) {
  const bySymbol = new Map(positions.map((p) => [p.instrumentId, p.symbol]));
  return (state?.dividendSchedule || [])
    .filter((it) => bySymbol.has(it.instrumentId) && it.exDate && Number(it.dps) > 0 && !it.estimated)
    .map((it) => ({ symbol: bySymbol.get(it.instrumentId), exDate: it.exDate, payDate: it.payDateEstimated ? null : it.payDate || null, dps: Number(it.dps), currency: it.currency || null, source: 'schedule' }));
}

export const divKey = (symbol, exDate, dps) => `${symbol}|${exDate}|${(Math.round(Number(dps) * 10000) / 10000).toFixed(4)}`;
const parseKey = (k) => {
  const [symbol, exDate, dps] = String(k).split('|');
  return { symbol, exDate, dps: Number(dps) };
};
// To samo zdarzenie: ten sam symbol, dzień ±4 dni (strefa / źródło), stawka ±1%
const sameEvent = (a, b) => a.symbol === b.symbol && Math.abs(ms(a.exDate) - ms(b.exDate)) <= 4 * DAY && Math.abs(a.dps - b.dps) <= Math.max(0.0001, Math.max(a.dps, b.dps) * 0.01);

// Wykrycie nowych dywidend. seen – { base: { symbol: dzień }, keys: { klucz: dzień } } (z last_sent.divSeen).
// events – [{ symbol, exDate, payDate?, dps, currency? }] z Yahoo i harmonogramu. checked – symbole sprawdzone w tym
// przebiegu (Yahoo odpowiedziało); symbol bez odpowiedzi nie dostaje baseline'u (sprawdzony później).
// Zwraca { fresh: [zdarzenia do powiadomienia], seen: nowy stan }
export function detectNewDividends(positions, events, seen = {}, { today, checked = null } = {}) {
  const base = { ...(seen.base || {}) };
  const keys = { ...(seen.keys || {}) };
  const known = Object.keys(keys).map(parseKey);
  const fresh = [];
  const held = new Map(positions.map((p) => [p.symbol, p]));
  const minDay = addDays(today, -DIV_RECENT_DAYS);
  // Najpierw zdarzenia z datą wypłaty (harmonogram) – lepsza treść, gdy oba źródła podają to samo
  const list = [...events].filter((e) => held.has(e.symbol) && e.exDate && Number(e.dps) > 0).sort((a, b) => (b.payDate ? 1 : 0) - (a.payDate ? 1 : 0));
  const baselined = new Set();
  for (const symbol of held.keys()) {
    if (base[symbol] || (checked && !checked.has(symbol))) continue;
    // Pierwsze sprawdzenie symbolu: wszystko, co znane teraz – bez powiadomień
    for (const e of list.filter((x) => x.symbol === symbol)) keys[divKey(symbol, e.exDate, e.dps)] = today;
    base[symbol] = today;
    baselined.add(symbol);
  }
  for (const e of list) {
    if (baselined.has(e.symbol) || !base[e.symbol]) continue; // baseline z tego przebiegu / symbol jeszcze bez odpowiedzi
    const k = divKey(e.symbol, e.exDate, e.dps);
    const ev = { symbol: e.symbol, exDate: e.exDate, dps: Number(e.dps) };
    if (keys[k] || known.some((x) => sameEvent(x, ev)) || fresh.some((x) => sameEvent(x, ev))) {
      keys[k] ||= today;
      continue;
    }
    keys[k] = today;
    known.push(ev);
    if (e.exDate < minDay) continue; // starsze uzupełnienie historii – zapamiętane, bez powiadomienia
    fresh.push({ ...e, position: held.get(e.symbol) });
  }
  // Porządki: klucze sprzed ~1,5 roku i baseline'y symboli już nieposiadanych zostają (ponowny zakup bez fali)
  const cut = addDays(today, -KEEP_DAYS);
  for (const k of Object.keys(keys)) if (parseKey(k).exDate < cut) delete keys[k];
  return { fresh, seen: { base, keys } };
}

const money = (v, cur, exact = false) => `${Number(v).toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: exact && v < 1 ? 4 : 2 })} ${cur === 'PLN' || !cur ? 'zł' : cur}`;
const dmy = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
// Szacunek netto dla posiadanej liczby akcji: IKE / IKZE 0%, konto zwykłe – 19% podatku Belki
export function estimateNet(e) {
  const p = e.position || {};
  return (p.qtyTaxFree || 0) * e.dps + (p.qtyTaxed || 0) * e.dps * (1 - BELKA);
}
function line(e, { short = false } = {}) {
  const cur = e.currency || e.position?.currency || 'PLN';
  const net = estimateNet(e);
  const date = e.payDate ? `wypłata ${dmy(e.payDate)}` : `dzień dyw. ${dmy(e.exDate)}`;
  const name = short ? e.position?.ticker || e.symbol : e.position?.name || e.symbol;
  if (short) return `${name} ${money(e.dps, cur, true)}/akcję${net > 0 ? ` (~${money(net, cur)} netto)` : ''}`;
  return `${name} — ${money(e.dps, cur, true)}/akcję (szac. ${money(net, cur)} netto · ${date})`;
}

// Jedno powiadomienie (także zbiorcze dla 2+ dywidend); kliknięcie → zakładka Dywidendy
export function dividendMessage(fresh) {
  if (!fresh?.length) return null;
  const body = fresh.length === 1 ? `💰 Nowa dywidenda: ${line(fresh[0])}` : `💰 ${fresh.length} ${plural(fresh.length, 'nowa dywidenda', 'nowe dywidendy', 'nowych dywidend')}: ${fresh.slice(0, 4).map((e) => line(e, { short: true })).join(' · ')}${fresh.length > 4 ? ` · +${fresh.length - 4}` : ''}`;
  return { title: NOTIFY_TITLE, body: body.slice(0, 240), url: '/#/dividends', tag: 'dividends' };
}
