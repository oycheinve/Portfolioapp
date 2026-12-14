import { useEffect, useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Cell, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { BarChart3 } from 'lucide-react';
import { useApp } from '../../state/AppContext.jsx';
import { chartChrome, seriesColor } from '../../lib/colors.js';
import { formatPLN } from '../../lib/format.js';
import { defaultFoodRow, isTransferRow, spendingPace } from '../../lib/budget.js';
import { readReceipts } from '../../lib/receipts.js';
import { burnup, foodNamesToClassify, foodSplit, logEvents, monthsHistory, readFoodGroups, weekdayStats, weeklyMix } from '../../lib/spendingStats.js';
import { learnFoodGroups } from '../../lib/productLearning.js';
import { dayCloseFlag, useDayClose } from '../../lib/budgetDayClose.js';
import { Card, ChartTooltip, Segmented } from '../ui.jsx';

const ALL = '__all';
const zl = (v) => formatPLN(v, { compact: true });
const norm = (t) => String(t || '').trim().toLowerCase();

// Budżet → „Wykresy wydatków” (zwijane, 0 tokenów AI): tempo miesiąca (burn-up z projekcją z algorytmu tempa),
// potrzeby vs zachcianki i z listy vs poza listą (tygodnie / 6 miesięcy), podział „Jedzenia” i top sklepy,
// średnie wg dnia tygodnia z rozbiciem Pn–Cz vs Pt–Nd. Domyślnie kategoria jedzeniowa.
export default function SpendingCharts({ rows, month, log, insight = null }) {
  const { isDark } = useApp();
  const chrome = chartChrome(isDark);
  const c = (i) => seriesColor(i, isDark);
  const named = rows.filter((r) => String(r.name || '').trim() && !isTransferRow(r));
  const food = defaultFoodRow(named);
  const [pick, setPick] = useState('');
  const selName = pick === ALL ? ALL : pick || food?.name || ALL;
  const row = selName === ALL ? null : named.find((r) => norm(r.name) === norm(selName)) || null;
  const [tab, setTab] = useState('pace');
  const [range, setRange] = useState('weeks');

  const names = useMemo(() => new Set(named.map((r) => norm(r.name))), [named]);
  const match = useMemo(() => (selName === ALL ? (e) => e.rowId !== '__savings' && (names.has(norm(e.name)) || !e.name) : (e) => norm(e.name) === norm(selName) || (row && e.rowId === row.id)), [selName, names, row]);
  const events = useMemo(() => logEvents(log, match), [log, match]);
  const planned = selName === ALL ? named.reduce((s, r) => s + (Number(String(r.planned).replace(',', '.')) || 0), 0) : Number(String(row?.planned ?? 0).replace(',', '.')) || 0;
  // Zamknięcie dnia („Spisać wydatki” odhaczone) – prognoza i projekcja liczą dziś jako pełny dzień
  const { cloud, state: appState } = useApp();
  const settings = appState?.settings;
  const closedToday = dayCloseFlag(useDayClose(cloud?.enabled ? cloud.user?.id : null, month === new Date().toLocaleDateString('sv').slice(0, 7)));
  const pace = useMemo(() => {
    if (selName === ALL) {
      const spent = named.reduce((s, r) => s + (Number(String(r.spent).replace(',', '.')) || 0), 0);
      const todayIso = new Date().toLocaleDateString('sv');
      const todaySpent = events.filter((e) => e.date === todayIso).reduce((s, e) => s + e.amount, 0);
      return spendingPace({ id: ALL, planned, spent, type: 'Życie' }, month, new Date(), events.length > 1 ? [{ rowId: ALL }, { rowId: ALL }] : [], { closedToday, todaySpent });
    }
    return row ? spendingPace(row, month, new Date(), (log[month] || []).filter((e) => e.rowId === row.id), { closedToday }) : null;
  }, [selName, row, month, log, events, planned, named, closedToday]);
  // Kwota wydana z tabeli (źródło prawdy) – wykres i nagłówek zgodne z tabelą
  const tableSpent = selName === ALL ? named.reduce((s, r) => s + (Number(String(r.spent).replace(',', '.')) || 0), 0) : Number(String(row?.spent ?? 0).replace(',', '.')) || 0;
  const burn = useMemo(() => burnup(events, month, planned, pace, new Date(), tableSpent), [events, month, planned, pace, tableSpent]);
  const weeks = useMemo(() => weeklyMix(events, month), [events, month]);
  const history = useMemo(() => monthsHistory(events, month, 6), [events, month]);
  const hasImpulse = events.some((e) => e.impulse > 0);
  const hasList = events.some((e) => e.list !== null);
  const itemMatch = useMemo(() => (selName === ALL ? () => true : (it) => (row && it.rowId === row.id) || norm(it.rowName) === norm(selName)), [selName, row]);
  // Grupy od AI (raz na nazwę, w tle) – pierwszeństwo przed słownikiem słów
  const [aiGroups, setAiGroups] = useState(readFoodGroups);
  useEffect(() => {
    const todo = foodNamesToClassify(events, readReceipts(), month, itemMatch, aiGroups);
    if (!todo.length) return undefined;
    let alive = true;
    const t = setTimeout(() => learnFoodGroups(settings, todo).then((next) => alive && next && setAiGroups(next)), 1500);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [events, month, itemMatch, aiGroups, settings]);
  const split = useMemo(() => foodSplit(events, readReceipts(), month, itemMatch, aiGroups), [events, month, itemMatch, aiGroups]);
  const today = new Date().toLocaleDateString('sv');
  const days = useMemo(() => weekdayStats(events, today), [events, today]);

  const axis = { tick: { fill: chrome.muted, fontSize: 10 }, tickLine: false, axisLine: false };
  const mixData = range === 'weeks' ? weeks : history;
  const total = tableSpent;

  return (
    <>
      {/* insight: { label, text } – „Trener” tylko dla komentarza z raportu Trenera; tekst – dawny format (Trener) */}
      {insight && (
        <p className="mt-3 rounded-lg border-l-4 border-violet-500 bg-violet-50 px-3 py-2 text-xs text-violet-950 dark:bg-violet-500/10 dark:text-violet-100" aria-label={`Komentarz do wykresów: ${insight.label || 'Trener'}`}>
          <span className="mr-1 text-[10px] font-bold tracking-wider text-violet-600 uppercase dark:text-violet-300">{insight.label || 'Trener'}</span>
          {insight.text ?? insight}
        </p>
      )}
      <Card collapsible defaultOpen={false} storageKey="fintrack-budget-charts" title="Wykresy wydatków" icon={BarChart3} className="mt-3" summary={`${selName === ALL ? 'Cały budżet' : selName} · ${zl(total)}${pace?.projected ? ` · prognoza ${zl(pace.projected)}` : ''}`}>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <select value={selName} onChange={(e) => setPick(e.target.value)} aria-label="Kategoria wykresów" className="h-8 min-w-0 rounded-md border border-stone-200 bg-white px-2 text-xs dark:border-white/10 dark:bg-neutral-800">
            {named.map((r) => (
              <option key={r.id} value={r.name}>
                {r.name}
              </option>
            ))}
            <option value={ALL}>Cały budżet</option>
          </select>
          <Segmented
            size="sm"
            value={tab}
            onChange={setTab}
            ariaLabel="Wykres"
            options={[
              { value: 'pace', label: 'Tempo' },
              { value: 'mix', label: hasImpulse ? 'Zachcianki' : 'Tygodnie' },
              { value: 'food', label: 'Podział' },
              { value: 'days', label: 'Dni' },
            ]}
          />
        </div>

        {tab === 'pace' && (
          <div>
            <div className="h-48" aria-label="Tempo wydatków">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={burn} margin={{ top: 6, right: 6, left: 0, bottom: 0 }}>
                  <CartesianGrid stroke={chrome.grid} vertical={false} />
                  <XAxis dataKey="day" {...axis} interval={4} />
                  <YAxis {...axis} width={44} tickFormatter={(v) => (v >= 1000 ? `${Math.round(v / 100) / 10}k` : v)} />
                  <Tooltip content={<ChartTooltip formatter={(v) => formatPLN(v)} labelFormatter={(d) => `Dzień ${d}`} />} />
                  <Line dataKey="ideal" name="Plan (równo)" stroke={chrome.muted} strokeDasharray="4 4" dot={false} isAnimationActive={false} />
                  <Line dataKey="actual" name="Wydane" stroke={c(0)} strokeWidth={2} dot={false} isAnimationActive={false} />
                  <Line dataKey="projected" name="Prognoza" stroke={c(3)} strokeDasharray="2 3" strokeWidth={2} dot={false} isAnimationActive={false} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
            <p className="mt-1 text-[11px] text-stone-500 dark:text-stone-400">
              Plan {formatPLN(planned)}
              {pace?.projected ? ` · przy obecnym tempie wydasz ok. ${formatPLN(pace.projected)}${pace.over ? ` (+${formatPLN(pace.diff)} ponad plan)` : ''}` : ' · prognoza od 3. dnia miesiąca'}
            </p>
            {burn.adjusted ? (
              <p className="mt-0.5 text-[11px] text-stone-400 dark:text-stone-500">
                Linia dopasowana do tabeli ({burn.adjusted > 0 ? '+' : '−'}
                {formatPLN(Math.abs(burn.adjusted))} bez wpisu w dzienniku – ręczna zmiana „Wydano” lub wcześniejsza edycja paragonu)
              </p>
            ) : null}
          </div>
        )}

        {tab === 'mix' && (
          <div>
            <div className="mb-1 flex justify-end">
              <Segmented size="sm" value={range} onChange={setRange} ariaLabel="Zakres" options={[{ value: 'weeks', label: 'Tygodnie' }, { value: 'months', label: '6 mies.' }]} />
            </div>
            <div className="h-44" aria-label="Potrzeby i zachcianki">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={mixData} margin={{ top: 6, right: 6, left: 0, bottom: 0 }}>
                  <CartesianGrid stroke={chrome.grid} vertical={false} />
                  <XAxis dataKey="label" {...axis} />
                  <YAxis {...axis} width={44} />
                  <Tooltip content={<ChartTooltip formatter={(v) => formatPLN(v)} />} />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  <Bar dataKey="needs" name="Potrzeby" stackId="a" fill={c(0)} isAnimationActive={false} />
                  {hasImpulse && <Bar dataKey="impulse" name="Zachcianki" stackId="a" fill={c(3)} radius={[3, 3, 0, 0]} isAnimationActive={false} />}
                </BarChart>
              </ResponsiveContainer>
            </div>
            {hasList && (
              <div className="mt-2 h-32" aria-label="Z listy i poza listą">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={mixData} margin={{ top: 6, right: 6, left: 0, bottom: 0 }}>
                    <XAxis dataKey="label" {...axis} />
                    <YAxis {...axis} width={44} />
                    <Tooltip content={<ChartTooltip formatter={(v) => formatPLN(v)} />} />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                    <Bar dataKey="list" name="Z listy" stackId="b" fill={c(2)} isAnimationActive={false} />
                    <Bar dataKey="offList" name="Poza listą" stackId="b" fill={c(4)} radius={[3, 3, 0, 0]} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
            {!hasImpulse && <p className="mt-1 text-[11px] text-stone-500 dark:text-stone-400">Wydatki w kolejnych tygodniach miesiąca.</p>}
          </div>
        )}

        {tab === 'food' && (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="h-40" aria-label="Podział wewnętrzny">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={split.groups} layout="vertical" margin={{ top: 0, right: 8, left: 0, bottom: 0 }}>
                  <XAxis type="number" hide />
                  <YAxis type="category" dataKey="group" width={118} {...axis} />
                  <Tooltip content={<ChartTooltip formatter={(v) => formatPLN(v)} />} />
                  <Bar dataKey="amount" name="Kwota" radius={[0, 4, 4, 0]} isAnimationActive={false}>
                    {split.groups.map((g, i) => (
                      <Cell key={g.group} fill={c(i)} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
            <div>
              <div className="mb-1 text-[11px] font-semibold tracking-wide text-stone-500 uppercase dark:text-stone-400">Top sklepy</div>
              {split.topShops.length || split.otherShops ? (
                <ul className="space-y-1 text-xs">
                  {split.topShops.map((s) => (
                    <li key={s.shop} className="flex justify-between gap-2">
                      <span className="min-w-0 truncate">{s.shop}</span>
                      <span className="shrink-0 tabular">{formatPLN(s.amount)}</span>
                    </li>
                  ))}
                  {split.otherShops > 0 && (
                    <li className="flex justify-between gap-2 border-t border-stone-100 pt-1 text-stone-500 dark:border-white/5 dark:text-stone-400" title="Paragony, na których nie rozpoznano sklepu">
                      <span>Inne</span>
                      <span className="shrink-0 tabular">{formatPLN(split.otherShops)}</span>
                    </li>
                  )}
                </ul>
              ) : (
                <p className="text-[11px] text-stone-500">Pojawią się z paragonów i notatek.</p>
              )}
            </div>
          </div>
        )}

        {tab === 'days' && (
          <div>
            <div className="h-40" aria-label="Wydatki wg dni tygodnia">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={days.days} margin={{ top: 6, right: 6, left: 0, bottom: 0 }}>
                  <CartesianGrid stroke={chrome.grid} vertical={false} />
                  <XAxis dataKey="label" {...axis} />
                  <YAxis {...axis} width={40} />
                  <Tooltip content={<ChartTooltip formatter={(v) => `${formatPLN(v)} / dzień`} />} />
                  <Bar dataKey="avg" name="Średnio" radius={[3, 3, 0, 0]} isAnimationActive={false}>
                    {days.days.map((d) => (
                      <Cell key={d.label} fill={d.weekend ? c(4) : c(0)} fillOpacity={d.weekend ? 0.55 : 1} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
            <div className="mt-1 grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-lg bg-stone-50 px-2.5 py-1.5 dark:bg-white/[0.04]">
                <div className="text-[11px] text-stone-500">Pn–Cz (dni robocze)</div>
                <div className="font-semibold tabular">{formatPLN(days.monThu)} / dzień</div>
              </div>
              <div className="rounded-lg bg-stone-50 px-2.5 py-1.5 dark:bg-white/[0.04]">
                <div className="text-[11px] text-stone-500">Pt–Nd (spotkania, wyjścia)</div>
                <div className="font-semibold tabular">{formatPLN(days.friSun)} / dzień</div>
              </div>
            </div>
            <p className="mt-1 text-[10px] text-stone-400">Średnia z ostatnich {Math.round(days.sampleDays / 7)} tyg.; weekend osobno, żeby nie zaburzał obrazu tygodnia roboczego.</p>
          </div>
        )}
      </Card>
    </>
  );
}
