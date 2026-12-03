// Notowania śróddzienne (Yahoo, co 5 min, ostatnie 5 sesji) dla wykresów 1D / 1T. Trzymane tylko w pamięci
// (bez zapisu w stanie i w chmurze), odświeżane najwyżej co 5 min. Czas lokalny urządzenia: 'RRRR-MM-DDTGG:MM'.
import { fetchYahooData, mapLimited, normalizeYahooSymbol } from './yahooFetch.js';

const TTL = 5 * 60 * 1000;
const cache = new Map(); // symbol → { at, points, currency } | { at, error }
const pad = (n) => String(n).padStart(2, '0');
const localStamp = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

export function parseIntraday(json) {
  const result = json?.chart?.result?.[0];
  if (!result) throw new Error('Brak notowań śróddziennych');
  const ts = result.timestamp || [];
  const close = result.indicators?.quote?.[0]?.close || [];
  let currency = result.meta?.currency || null;
  const divisor = currency === 'GBp' || currency === 'GBX' ? 100 : 1;
  if (divisor === 100) currency = 'GBP';
  const points = [];
  for (let i = 0; i < ts.length; i += 1) {
    if (!Number.isFinite(close[i])) continue;
    const t = localStamp(new Date(ts[i] * 1000));
    if (points.length && points[points.length - 1][0] === t) points[points.length - 1][1] = close[i] / divisor;
    else points.push([t, close[i] / divisor]);
  }
  if (points.length < 2) throw new Error('Za mało notowań śróddziennych');
  return { points, currency };
}

// Ostatnie notowanie ≤ czas t tego samego dnia; null – brak (wtedy cena dzienna)
export function intradayAt(series, t) {
  const pts = series?.points;
  if (!pts?.length) return null;
  const day = t.slice(0, 10);
  let lo = 0;
  let hi = pts.length - 1;
  if (pts[0][0] > t) return null;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (pts[mid][0] <= t) lo = mid;
    else hi = mid - 1;
  }
  return pts[lo][0].startsWith(day) ? pts[lo][1] : null;
}

// { symbol: { points, currency } } dla podanych symboli (błędy pomijane – wykres użyje cen dziennych)
export async function fetchIntraday(symbols, corsProxy) {
  const now = Date.now();
  const need = [...new Set(symbols.filter(Boolean))].filter((s) => !(cache.get(s)?.at > now - TTL));
  await mapLimited(need, 3, async (sym) => {
    try {
      const path = `/v8/finance/chart/${encodeURIComponent(normalizeYahooSymbol(sym))}?range=5d&interval=5m`;
      const { json } = await fetchYahooData(path, { corsProxy, validate: parseIntraday });
      cache.set(sym, { at: Date.now(), ...parseIntraday(json) });
    } catch (e) {
      cache.set(sym, { at: Date.now(), error: e.message });
    }
  });
  return Object.fromEntries(symbols.map((s) => [s, cache.get(s)]).filter(([, v]) => v?.points));
}
