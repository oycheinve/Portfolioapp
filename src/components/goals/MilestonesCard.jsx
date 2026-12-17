import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Coins, Flag, PiggyBank, Percent, Settings2, TrendingUp, Wallet } from 'lucide-react';
import { useApp } from '../../state/AppContext.jsx';
import { computePeriodStats, incomeEventsWithTax, isSafeAccount } from '../../lib/engine.js';
import { createPriceResolver } from '../../lib/history.js';
import { dividendKpis } from '../../lib/dividends.js';
import { MILESTONES_SCOPE_KEY, MILESTONE_TRACKS, SCOPE_OPTIONS, readMilestoneScope, readMilestones, recordReached, scopeSuffix, trackStatus, writeMilestoneScope } from '../../lib/milestones.js';
import { PREFS_CHANGED_EVENT } from '../../lib/budget.js';
import { formatDate, formatNumber } from '../../lib/format.js';
import { Card } from '../ui.jsx';

const ICONS = { value: Wallet, contrib: PiggyBank, gain: TrendingUp, gainPct: Percent, dividends: Coins };
const short = (v, unit) => {
  if (unit === '%') return `${formatNumber(v, v % 1 ? 1 : 0)}%`;
  const s = v >= 1e6 ? `${formatNumber(v / 1e6, v % 1e6 ? 1 : 0)} mln` : v >= 1000 ? `${formatNumber(v / 1000, v % 1000 ? 1 : 0)}k` : formatNumber(v, 0);
  return `${s} zł${unit === 'zł/rok' ? '/rok' : ''}`;
};
const full = (v, unit) => (unit === '%' ? `${formatNumber(v, 1)}%` : `${formatNumber(v, 0)} zł${unit === 'zł/rok' ? ' / rok' : ''}`);

// Kamienie milowe – odhaczane automatycznie z danych portfela (portfel inwestycyjny, bez poduszki finansowej)
const SCOPE_SHORT = { default: 'wartość – całość, zysk – inwestycje', INVEST: 'sam portfel inwestycyjny', ALL: 'całość (wszystkie konta)', CUSTOM: 'wybrane konta' };

export default function MilestonesCard() {
  const { state, actions } = useApp();
  const resolver = useMemo(() => createPriceResolver(state), [state]);
  // Zakres: domyślny / inwestycje / całość / wybrane konta (ustawienie konta, synchronizowane)
  const [scope, setScopeState] = useState(readMilestoneScope);
  const [showScope, setShowScope] = useState(false);
  useEffect(() => {
    const on = (e) => (!e.detail?.key || e.detail.key === MILESTONES_SCOPE_KEY) && setScopeState(readMilestoneScope());
    window.addEventListener(PREFS_CHANGED_EVENT, on);
    return () => window.removeEventListener(PREFS_CHANGED_EVENT, on);
  }, []);
  const setScope = (next) => {
    setScopeState(next);
    writeMilestoneScope(next);
  };
  const custom = scope.mode === 'CUSTOM' ? scope.accounts.filter((id) => state.accounts.some((a) => a.id === id)) : null;
  const suffix = scopeSuffix(scope.mode === 'CUSTOM' ? { ...scope, accounts: custom } : scope);
  const values = useMemo(() => {
    const stats = (filter) => computePeriodStats(state, { period: 'ALL', filter, priceAt: resolver.instrumentPLN, preferHistory: true, ...(filter === 'CUSTOM' ? { accountIds: custom, filter: 'ALL' } : {}) });
    if (scope.mode === 'default') {
      const all = stats('INVEST');
      const whole = stats('ALL');
      return { value: Math.max(0, whole.endValue || 0), gain: Math.max(0, all.totalReturn || 0), gainPct: Math.max(0, (all.totalReturnPct || 0) * 100), dividends: dividendKpis(state).last12Net || 0 };
    }
    if (scope.mode === 'CUSTOM' && !custom.length) return { value: 0, gain: 0, gainPct: 0, dividends: 0 };
    const st = stats(scope.mode);
    const ids = new Set(scope.mode === 'CUSTOM' ? custom : state.accounts.filter((a) => scope.mode === 'ALL' || !isSafeAccount(a)).map((a) => a.id));
    const from = new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10);
    const dividends = incomeEventsWithTax(state)
      .filter((i) => i.type === 'DIVIDEND' && ids.has(i.accountId) && i.date > from)
      .reduce((a, i) => a + (Number.isFinite(i.net) ? i.net : 0), 0);
    return { value: Math.max(0, st.endValue || 0), gain: Math.max(0, st.totalReturn || 0), gainPct: Math.max(0, (st.totalReturnPct || 0) * 100), dividends };
  }, [state, resolver, scope.mode, custom?.join(',')]);
  const [saved, setSaved] = useState(readMilestones);
  // Nowe progi: zapis daty i krótkie gratulacje (pierwsze uruchomienie – zapis po cichu, bez zalewu komunikatów)
  useEffect(() => {
    // Powiadomienie tylko o progach powyżej najwyższego dotąd zapisanego w danej ścieżce – nowa ścieżka albo progi
    // dopisane do listy poniżej osiągniętego poziomu zapisują się po cichu
    const before = readMilestones();
    const top = (id) => Math.max(-Infinity, ...Object.keys(before[id + suffix] || {}).map(Number));
    const all = recordReached(values, undefined, suffix);
    if (!all.length) return;
    setSaved(readMilestones());
    // nowy zakres – pierwsze progi zapisują się po cichu
    const fresh = all.filter((f) => Object.keys(before[f.track.id + suffix] || {}).length && f.value > top(f.track.id));
    if (fresh.length) {
      const last = fresh.slice(-1)[0];
      actions.notify(`🎯 Kamień milowy osiągnięty: ${last.track.label} – ${full(last.value, last.track.unit)}${fresh.length > 1 ? ` (i ${fresh.length - 1} więcej)` : ''}`, 'success');
    }
  }, [values, suffix]); // eslint-disable-line react-hooks/exhaustive-deps
  const tracks = MILESTONE_TRACKS.map((t) => trackStatus(t, values[t.id], saved, suffix));
  const done = tracks.reduce((s, t) => s + t.doneCount, 0);
  // Gęste progi – pasek chipów przewinięty tak, by następny próg (z dwoma osiągniętymi przed nim) był widoczny
  const listRef = useRef(null);
  useEffect(() => {
    for (const el of listRef.current?.querySelectorAll('[data-next]') || []) {
      const row = el.parentElement;
      row.scrollLeft = Math.max(0, el.offsetLeft - row.offsetLeft - row.clientWidth / 3);
    }
  }, [values, saved]);

  return (
    <Card collapsible storageKey="fintrack-goals-open-milestones" defaultOpen title="Kamienie milowe" subtitle="Odhaczają się same – na podstawie portfela" icon={Flag} summary={`${done} osiągniętych`}>
      {/* Zakres: na czym liczone są progi */}
      <div className="mb-3 text-xs">
        <button type="button" onClick={() => setShowScope((v) => !v)} aria-expanded={showScope} className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-stone-200 px-2.5 py-1 text-stone-600 hover:bg-stone-50 dark:border-white/10 dark:text-stone-300 dark:hover:bg-white/5">
          <Settings2 size={13} className="shrink-0" />
          <span className="truncate">
            Liczone dla: <b>{SCOPE_SHORT[scope.mode]}</b>
            {scope.mode === 'CUSTOM' ? ` (${custom.length})` : ''}
          </span>
        </button>
        {showScope && (
          <div className="mt-2 space-y-1.5 rounded-xl border border-stone-200 p-2.5 dark:border-white/10">
            {SCOPE_OPTIONS.map((o) => (
              <label key={o.value} className="flex items-center gap-2">
                <input type="radio" name="milestones-scope" checked={scope.mode === o.value} onChange={() => setScope({ ...scope, mode: o.value, accounts: o.value === 'CUSTOM' && !scope.accounts.length ? state.accounts.filter((a) => !isSafeAccount(a)).map((a) => a.id) : scope.accounts })} />
                {o.label}
              </label>
            ))}
            {scope.mode === 'CUSTOM' && (
              <div className="ml-5 space-y-1 border-l border-stone-200 pl-2.5 dark:border-white/10">
                {state.accounts.map((a) => (
                  <label key={a.id} className="flex items-center gap-2">
                    <input type="checkbox" checked={scope.accounts.includes(a.id)} onChange={(e) => setScope({ ...scope, accounts: e.target.checked ? [...scope.accounts, a.id] : scope.accounts.filter((x) => x !== a.id) })} />
                    <span className="truncate">{a.name}</span>
                  </label>
                ))}
              </div>
            )}
            <p className="text-[11px] text-stone-500 dark:text-stone-400">Każdy zakres ma własne osiągnięte progi – zmiana nie kasuje dotychczasowych.</p>
          </div>
        )}
      </div>
      <ul ref={listRef} className="space-y-4" aria-label="Kamienie milowe">
        {tracks.map((s) => {
          const Icon = ICONS[s.track.id];
          return (
            <li key={s.track.id} aria-label={s.track.label}>
              <div className="flex items-center gap-2">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-stone-100 text-stone-600 dark:bg-white/5 dark:text-stone-300">
                  <Icon size={16} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-sm font-semibold" title={s.track.hint}>
                      {s.track.label}
                    </span>
                    <span className="shrink-0 text-sm font-semibold tabular">{full(s.value, s.track.unit)}</span>
                  </div>
                  <div className="text-[11px] text-stone-500 dark:text-stone-400">
                    {s.next ? `Następny: ${short(s.next.value, s.track.unit)} · brakuje ${full(s.next.value - s.value, s.track.unit)}` : 'Wszystkie progi osiągnięte'}
                  </div>
                </div>
              </div>
              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-stone-100 dark:bg-white/10" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(s.progress * 100)} aria-label={`Postęp do progu ${s.next ? short(s.next.value, s.track.unit) : ''}`}>
                <div className="h-full rounded-full bg-emerald-500" style={{ width: `${s.progress * 100}%` }} />
              </div>
              <div className="mt-1.5 flex gap-1 overflow-x-auto pb-0.5" aria-label={`Progi: ${s.track.label}`}>
                {s.items.map((x) => (
                  <span
                    key={x.value}
                    data-next={x === s.next ? '' : undefined}
                    title={x.done ? `Osiągnięto${x.at ? ` ${formatDate(x.at)}` : ''}` : 'Jeszcze nie osiągnięto'}
                    className={`inline-flex shrink-0 items-center gap-0.5 rounded-full px-2 py-0.5 text-[11px] font-medium tabular ${
                      x.done ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300' : x === s.next ? 'border border-emerald-400 text-emerald-700 dark:border-emerald-500/50 dark:text-emerald-300' : 'bg-stone-100 text-stone-500 dark:bg-white/5 dark:text-stone-400'
                    }`}
                  >
                    {x.done && <Check size={11} strokeWidth={3} />}
                    {short(x.value, s.track.unit)}
                  </span>
                ))}
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
