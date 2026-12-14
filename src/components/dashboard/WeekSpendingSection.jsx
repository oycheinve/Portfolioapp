import { useEffect, useMemo, useState } from 'react';
import { PREFS_CHANGED_EVENT, BUDGET_LOG_KEY } from '../../lib/budget.js';
import { weekSpending } from '../../lib/weekSpending.js';
import { formatPLN, formatPercent, signClass } from '../../lib/format.js';

const pct0 = (v) => formatPercent(v, { digits: 0 });
const day = (iso) => {
  const [, m, d] = iso.split('-').map(Number);
  return `${d}.${String(m).padStart(2, '0')}`;
};
const Label = ({ children }) => <div className="text-[11px] font-semibold tracking-wide text-stone-500 uppercase dark:text-stone-400">{children}</div>;
const Stat = ({ label, value, sub, tone = '' }) => (
  <div className="min-w-0 rounded-lg bg-stone-50 px-2 py-1.5 dark:bg-white/[0.04]">
    <div className="truncate text-[10px] text-stone-500 dark:text-stone-400">{label}</div>
    <div className={`truncate text-sm font-semibold tabular ${tone}`}>{value}</div>
    {sub && <div className="truncate text-[10px] text-stone-500 tabular dark:text-stone-400">{sub}</div>}
  </div>
);

// Przegląd tygodnia → „Wydatki tygodnia” (tylko właściciel): dokładne liczby z Budżetu i paragonów, bez AI
export default function WeekSpendingSection({ from, to }) {
  const [ver, setVer] = useState(0);
  useEffect(() => {
    const on = (e) => (!e.detail?.key || e.detail.key === BUDGET_LOG_KEY || String(e.detail.key).includes('receipts')) && setVer((v) => v + 1);
    window.addEventListener(PREFS_CHANGED_EVENT, on);
    return () => window.removeEventListener(PREFS_CHANGED_EVENT, on);
  }, []);
  const s = useMemo(() => weekSpending({ from, to }), [from, to, ver]);
  const maxBar = Math.max(1, ...s.days7.map((d) => d.amount));
  if (!s.count && !s.total) {
    return (
      <div className="border-t border-stone-100 pt-2 dark:border-white/5">
        <Label>Wydatki tygodnia</Label>
        <p className="mt-0.5 text-xs text-stone-500 dark:text-stone-400">Brak wydatków w Budżecie w dniach {day(from)}–{day(to)}.</p>
      </div>
    );
  }
  return (
    <section className="space-y-2.5 border-t border-stone-100 pt-2.5 dark:border-white/5" aria-label="Wydatki tygodnia">
      <div className="flex items-baseline justify-between gap-2">
        <Label>Wydatki tygodnia · {day(from)}–{day(to)}</Label>
        <span className="text-[10px] text-stone-400">bez AI</span>
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        <Stat label="Wydano" value={formatPLN(s.total)} sub={s.changePct === null ? 'brak poprz. tyg.' : `${formatPLN(s.change, { sign: true })} (${formatPercent(s.changePct, { digits: 0, sign: true })})`} />
        <Stat label="Średnio / dzień" value={formatPLN(s.avgDay)} sub={`${s.count} wydatków · śr. ${formatPLN(s.avgExpense)}`} />
        <Stat label="Zachcianki" value={formatPLN(s.impulse)} sub={`${pct0(s.impulsePct)} wydatków · poprz. ${formatPLN(s.prevImpulse)}`} tone={s.impulse > s.prevImpulse ? 'text-amber-600 dark:text-amber-400' : ''} />
        <Stat label="Z listy" value={s.list?.pct == null ? '—' : pct0(s.list.pct)} sub={s.list ? `poza listą ${formatPLN(s.list.off)}` : 'brak danych listy'} />
        <Stat label="Pn–Cz / Pt–Nd" value={formatPLN(s.monThu)} sub={`weekend ${formatPLN(s.friSun)}`} />
        <Stat label="Dni bez wydatków" value={`${s.noSpendDays} z ${s.days}`} sub={s.maxDay ? `najwięcej ${s.maxDay.dow} ${formatPLN(s.maxDay.amount)}` : ''} />
      </div>

      {/* Dzień po dniu */}
      <div className="grid grid-cols-7 items-end gap-1" aria-label="Wydatki dzień po dniu">
        {s.days7.map((d) => (
          <div key={d.date} className="flex min-w-0 flex-col items-center gap-0.5" title={`${d.date}: ${formatPLN(d.amount)}`}>
            <span className="text-[9px] text-stone-500 tabular dark:text-stone-400">{d.amount > 0 ? Math.round(d.amount) : '–'}</span>
            <div className="flex h-10 w-full items-end">
              <div className={`w-full rounded-t ${d.dow === 'Pt' || d.dow === 'Sb' || d.dow === 'Nd' ? 'bg-violet-400' : 'bg-sky-500'}`} style={{ height: `${Math.max(d.amount > 0 ? 6 : 2, (d.amount / maxBar) * 100)}%`, opacity: d.amount > 0 ? 1 : 0.25 }} />
            </div>
            <span className="text-[9px] text-stone-500 dark:text-stone-400">{d.dow}</span>
          </div>
        ))}
      </div>

      {/* Kategorie */}
      <div>
        <Label>Kategorie</Label>
        <ul className="mt-0.5 space-y-0.5 text-xs">
          {s.categories.slice(0, 6).map((c) => (
            <li key={c.name} className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate">{c.name}</span>
              <span className="shrink-0 text-[10px] text-stone-500 tabular dark:text-stone-400">
                {c.count}× · {pct0(c.pct)}
                {c.impulse > 0 ? ` · zach. ${formatPLN(c.impulse)}` : ''}
              </span>
              <span className="w-20 shrink-0 text-right font-medium tabular">{formatPLN(c.amount)}</span>
            </li>
          ))}
        </ul>
      </div>

      {s.topShops.length > 0 && (
        <div>
          <Label>Sklepy</Label>
          <p className="mt-0.5 text-xs text-stone-600 tabular dark:text-stone-300">{s.topShops.map((x) => `${x.shop} ${formatPLN(x.amount)}`).join(' · ')}</p>
        </div>
      )}

      {s.biggest.length > 0 && (
        <div>
          <Label>Największe wydatki</Label>
          <ul className="mt-0.5 space-y-0.5 text-xs">
            {s.biggest.map((b, i) => (
              <li key={`${b.date}${i}`} className="flex gap-2">
                <span className="shrink-0 text-stone-500 tabular dark:text-stone-400">{day(b.date)}</span>
                <span className="min-w-0 flex-1 truncate">{b.note || b.name}</span>
                <span className="shrink-0 font-medium tabular">{formatPLN(b.amount)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <p className="text-[11px] text-stone-500 dark:text-stone-400">
        Udokumentowanie: paragony {s.receipts.count} ({formatPLN(s.receipts.amount)}) · wpisy ręczne {s.manual.count}
        {s.manual.count ? `, z komentarzem ${s.manual.withNote}` : ''}
        {s.manual.count > s.manual.withNote ? <span className="text-amber-600 dark:text-amber-400"> · bez opisu {s.manual.count - s.manual.withNote}</span> : ''}
        {s.refunds < 0 ? ` · zwroty kaucji ${formatPLN(s.refunds)}` : ''}
        {s.corrections < 0 ? ` · korekty ${formatPLN(s.corrections)}` : ''}
        {s.changePct !== null && <span className={signClass(-s.change)}>{s.change <= 0 ? ' · mniej niż tydzień wcześniej' : ' · więcej niż tydzień wcześniej'}</span>}
      </p>
    </section>
  );
}
