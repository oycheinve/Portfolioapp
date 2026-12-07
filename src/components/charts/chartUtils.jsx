import { seriesColor } from '../../lib/colors.js';
import { formatAxisPLN, formatDate, formatPLN, formatPercent } from '../../lib/format.js';

// Stałe przypisanie kolorów do benchmarków (kolor podąża za benchmarkiem, nie za kolejnością)
const BENCHMARK_SLOT = { MSCI_WORLD: 1, WIG20TR: 3, WIG: 5, SP500: 6, CPI: 7 };

// Własne benchmarki: stały slot wyliczany z identyfikatora (kolor nie zmienia się po dodaniu kolejnych)
const CUSTOM_SLOTS = [4, 2, 0, 3, 1, 5];

export function benchmarkColor(id, isDark) {
  if (BENCHMARK_SLOT[id] === undefined && typeof id === 'string' && id.startsWith('custom_')) {
    const hash = [...id].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);
    return seriesColor(CUSTOM_SLOTS[hash % CUSTOM_SLOTS.length], isDark);
  }
  return seriesColor(BENCHMARK_SLOT[id] ?? 7, isDark);
}

export const PROFIT_COLORS = { price: 0, dividends: 4, interest: 2 };

// Etykieta punktu: dzień albo dzień i godzina (wykresy 1D / 1T – 'RRRR-MM-DDTGG:MM')
export const pointLabel = (d) => (typeof d === 'string' && d.length > 10 ? `${formatDate(d.slice(0, 10))}, ${d.slice(11, 16)}` : formatDate(d));

export function axisDateFormatter(span) {
  return (d) =>
    typeof d === 'string' && d.length > 10
      ? span <= 1.5
        ? d.slice(11, 16)
        : `${new Date(d).toLocaleDateString('pl-PL', { weekday: 'short' })} ${d.slice(11, 16)}`
      : span <= 100
      ? new Date(d).toLocaleDateString('pl-PL', { day: '2-digit', month: 'short' })
      : new Date(d).toLocaleDateString('pl-PL', { month: 'short', year: '2-digit' });
}

export function SeriesTooltip({ active, payload, label, kind = 'pln' }) {
  if (!active || !payload?.length) return null;
  const fmt = (v) => (kind === 'pct' ? formatPercent(v, { sign: true }) : formatPLN(v));
  return (
    <div className="rounded-lg border border-stone-200 bg-white px-3 py-2 text-xs shadow-lg dark:border-white/10 dark:bg-neutral-900">
      <div className="mb-1 font-medium">{pointLabel(label)}</div>
      {payload
        .filter((p) => p.value !== undefined && p.value !== null)
        .map((p) => (
          <div key={p.dataKey} className="flex items-center gap-2">
            <span className="h-2 w-2 rounded-full" style={{ background: p.color || p.stroke }} />
            <span className="text-stone-500 dark:text-stone-400">{p.name}</span>
            <span className="ml-auto pl-4 font-medium tabular">{fmt(p.value)}</span>
          </div>
        ))}
    </div>
  );
}

export function Legend({ items }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-stone-600 dark:text-stone-300">
      {items.map((it) => (
        <span key={it.key} className="flex items-center gap-1.5">
          {it.dashed ? (
            <span className="w-4 border-t-2 border-dashed" style={{ borderColor: it.color }} />
          ) : it.bar ? (
            <span className="h-2.5 w-2.5 rounded-sm" style={{ background: it.color }} />
          ) : (
            <span className="h-0.5 w-4 rounded" style={{ background: it.color }} />
          )}
          {it.label}
          {it.value != null && <span className="font-semibold tabular text-stone-800 dark:text-stone-100">{it.value}</span>}
        </span>
      ))}
    </div>
  );
}

// Oś kwot z dokładnością dobraną do rozpiętości danych: przy wąskim zakresie (np. ruch dnia 204 000 → 204 600 zł)
// zamiast powtarzających się „204 tys.” – „203,8 tys.”, „204,2 tys.” albo pełne kwoty
export function axisPLNFor(data, keys, extra = []) {
  const vals = [...extra, ...(data || []).flatMap((p) => keys.map((k) => p[k]))].filter(Number.isFinite);
  if (vals.length < 2) return formatAxisPLN;
  const spread = Math.max(...vals) - Math.min(...vals);
  const top = Math.max(...vals.map(Math.abs));
  const unit = top >= 1e6 ? 1e6 : top >= 1e3 ? 1e3 : 1;
  const step = spread / 4;
  if (!(step > 0) || unit === 1) return formatAxisPLN;
  const digits = Math.max(0, Math.ceil(Math.log10(unit / step)));
  if (digits <= (unit === 1e6 ? 1 : 0)) return formatAxisPLN;
  if (digits > 2) return (v) => Math.round(v).toLocaleString('pl-PL');
  const name = unit === 1e6 ? 'mln' : 'tys.';
  return (v) => `${(v / unit).toLocaleString('pl-PL', { minimumFractionDigits: digits, maximumFractionDigits: digits })} ${name}`;
}
