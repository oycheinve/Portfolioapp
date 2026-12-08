import { useEffect, useState } from 'react';
import { Palmtree, Plus, Trash2 } from 'lucide-react';
import { FREE_KEY, freeLabel, freeOnDay, freeRange, periodDays, readFree, writeFree } from '../../lib/freePeriods.js';
import { dayId } from '../../lib/dailyTasks.js';

// Ustawienia trybu „Wolne” (zapis w ustawieniach konta – urządzenie + chmura); odświeżanie po zmianie z innego miejsca
export function useFree() {
  const [free, setFree] = useState(readFree);
  useEffect(() => {
    const on = (e) => (!e.detail?.key || e.detail.key === FREE_KEY) && setFree(readFree());
    const onStorage = (e) => (!e.key || e.key === FREE_KEY) && setFree(readFree());
    window.addEventListener('wealth-app-prefs-changed', on);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('wealth-app-prefs-changed', on);
      window.removeEventListener('storage', onStorage);
    };
  }, []);
  return free;
}

// Zadanie dodane w okresie wolnym należy do tego okresu (widoczne tylko w nim)
export function tagFreeTask(taskId, period) {
  if (!period) return;
  const free = readFree();
  writeFree({ ...free, tasks: { ...free.tasks, [taskId]: period.id } });
}

// Krótki baner w panelu zadań, gdy oglądany okres przypada na wolne
export function FreeBanner({ period, what }) {
  if (!period) return null;
  return (
    <div className="flex items-start gap-2 rounded-xl bg-sky-50 px-3 py-2 text-xs text-sky-800 dark:bg-sky-500/10 dark:text-sky-200">
      <Palmtree size={14} className="mt-px shrink-0" aria-hidden="true" />
      <span className="min-w-0">
        <b>{freeLabel(period)}</b> · {freeRange(period)} – {what}
      </span>
    </div>
  );
}

const newPeriodId = () => `fp${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

// Karta „Wolne” (ferie, wyjazd): lista okresów i dodawanie nowego. Zwinięta, gdy nic nie trwa.
export function FreePeriodsCard() {
  const free = useFree();
  const today = dayId(new Date());
  const active = freeOnDay(today, free);
  const list = free.periods.filter((p) => p.to >= today).sort((a, b) => a.from.localeCompare(b.from));
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ from: today, to: today, label: '', daily: 'pause' });
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));

  const add = (e) => {
    e.preventDefault();
    if (!form.from || !form.to || form.to < form.from) return;
    writeFree({ ...free, periods: [...free.periods, { id: newPeriodId(), from: form.from, to: form.to, label: form.label.trim(), daily: form.daily }] });
    setForm({ from: today, to: today, label: '', daily: 'pause' });
    setOpen(false);
  };
  const remove = (p) => {
    if (!window.confirm(`Usunąć okres „${freeLabel(p)}” (${freeRange(p)})? Zadania dodane na ten czas staną się zwykłymi zadaniami.`)) return;
    const tasks = Object.fromEntries(Object.entries(free.tasks).filter(([, id]) => id !== p.id));
    writeFree({ periods: free.periods.filter((x) => x.id !== p.id), tasks });
  };

  const long = form.from && form.to && form.to >= form.from && periodDays(form) >= 28;
  return (
    <section className="min-w-0 rounded-2xl border border-stone-200 bg-white px-3 py-2 dark:border-white/[0.07] dark:bg-neutral-900" aria-label="Tryb Wolne">
      <div className="flex items-center gap-2">
        <Palmtree size={15} className={active ? 'shrink-0 text-sky-500' : 'shrink-0 text-stone-400'} aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-sm">
          {active ? (
            <>
              <b>{freeLabel(active)}</b> do {freeRange(active).split('–')[1]} · <span className="text-stone-500 dark:text-stone-400">zwykły rytm wstrzymany</span>
            </>
          ) : (
            <span className="font-semibold">Wolne</span>
          )}
          {!active && <span className="text-stone-500 dark:text-stone-400"> · ferie, wyjazd{list.length ? ` · ${list.length} zaplan.` : ''}</span>}
        </span>
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="shrink-0 rounded-lg px-2 py-1 text-xs font-semibold text-sky-600 hover:bg-sky-50 dark:text-sky-300 dark:hover:bg-sky-500/10">
          {open ? 'Zamknij' : list.length ? 'Zarządzaj' : 'Ustaw'}
        </button>
      </div>
      {open && (
        <div className="mt-2 space-y-2 border-t border-stone-100 pt-2 dark:border-white/[0.06]">
          <p className="text-[11px] leading-snug text-stone-500 dark:text-stone-400">
            W czasie wolnym plan zajęć nie obowiązuje, a zwykłe zadania tygodniowe znikają (miesięczne – gdy wolne trwa ≥ 4 tygodnie). Zadania dodane w tym czasie są tylko na ten okres. Trener nie ocenia tych dni.
          </p>
          {list.map((p) => (
            <div key={p.id} className="flex items-center gap-2 rounded-lg bg-stone-50 px-2 py-1.5 text-xs dark:bg-white/[0.04]">
              <span className="min-w-0 flex-1 truncate">
                <b>{freeLabel(p)}</b> · {freeRange(p)} · {p.daily === 'pause' ? 'dzienne wstrzymane' : 'dzienne bez zmian'}
              </span>
              <button type="button" onClick={() => remove(p)} className="shrink-0 rounded p-1 text-stone-400 hover:text-rose-500" aria-label={`Usuń ${freeLabel(p)}`}>
                <Trash2 size={14} />
              </button>
            </div>
          ))}
          <form onSubmit={add} className="space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <DateField label="Od" value={form.from} onChange={set('from')} />
              <DateField label="Do" value={form.to} min={form.from} onChange={set('to')} />
            </div>
            <input
              value={form.label}
              onChange={(e) => set('label')(e.target.value)}
              maxLength={60}
              placeholder="Nazwa (np. Ferie świąteczne)"
              className="w-full rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-sm dark:border-white/10 dark:bg-neutral-950"
            />
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={form.daily === 'pause'} onChange={(e) => set('daily')(e.target.checked ? 'pause' : 'keep')} />
              Wstrzymaj też zadania dzienne (seria się nie przerwie)
            </label>
            {long && <p className="text-[11px] text-sky-700 dark:text-sky-300">≥ 4 tygodnie – zwykłe zadania miesięczne też znikną w miesiącach wolnych.</p>}
            <button type="submit" className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-sky-600 py-1.5 text-sm font-semibold text-white hover:bg-sky-700">
              <Plus size={14} /> Dodaj okres wolnego
            </button>
          </form>
        </div>
      )}
    </section>
  );
}

function DateField({ label, value, min, onChange }) {
  return (
    <label className="flex min-w-0 items-center gap-1.5 text-[11px] text-stone-500 dark:text-stone-400">
      <span className="shrink-0">{label}</span>
      <input
        type="date"
        value={value}
        min={min}
        onChange={(e) => e.target.value && onChange(e.target.value)}
        className="h-8 min-w-0 flex-1 rounded-lg border border-stone-200 bg-white px-1.5 text-xs text-stone-700 outline-none focus:border-sky-500 dark:border-white/10 dark:bg-neutral-800 dark:text-stone-200 dark:[color-scheme:dark]"
      />
    </label>
  );
}
