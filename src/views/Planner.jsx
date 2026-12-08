import { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarRange, Check, ChevronLeft, ChevronRight, Clock, Loader2, Pin, PinOff, Plus, X } from 'lucide-react';
import { useApp } from '../state/AppContext.jsx';
import { useOwner } from '../lib/owner.js';
import { DOW, EMPTY_PLANNER, PARTS, PIN_MODES, REPEATS, addDays, blocksForDay, dowOf, isPinDone, loadPlanner, mondayOf, newId, periodFor, pinsForDay, savePlanner, weekLetter } from '../lib/planner.js';
import { loadAllTasks } from '../lib/taskStats.js';
import { dailyCloudStore, dailyLocalStore, dayId, tasksForDay } from '../lib/dailyTasks.js';
import { MissingTablesError, cloudStore, hasSubtasks, localStore, mainEffect, subDoneSet, subKey, subProgress, tasksForWeek, weekId } from '../lib/weeklyTasks.js';
import { ProgressBox, SubtaskBadge, SubtaskList } from '../components/tasks/Subtasks.jsx';
import { withPeriodSubs } from '../lib/subtasks.js';
import { FreePeriodsCard, useFree } from '../components/tasks/FreePeriods.jsx';
import { freeLabel, freeOnDay } from '../lib/freePeriods.js';
import { monthId, monthlyCloudStore, monthlyLocalStore, tasksForMonth } from '../lib/monthlyTasks.js';
import { Card, Field, Input, Modal, Segmented, Select } from '../components/ui.jsx';

const MONTHS = ['sty', 'lut', 'mar', 'kwi', 'maj', 'cze', 'lip', 'sie', 'wrz', 'paź', 'lis', 'gru'];
const dayTitle = (id) => `${DOW[dowOf(id)]} ${Number(id.slice(8))} ${MONTHS[Number(id.slice(5, 7)) - 1]}`;
const VIEW_KEY = 'fintrack-planner-view';
const KIND_LABEL = { daily: 'dzienne', weekly: 'tygodniowe', monthly: 'miesięczne' };
const btn = 'inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-xs font-semibold';

// Magazyn zadań jak w Zadaniach (chmura, a bez tabel – urządzenie) – odhaczenie z Planera trafia do tych samych tabel
const storeFor = (kind, userId, local = false) => {
  if (kind === 'daily') return userId && !local ? dailyCloudStore(userId) : dailyLocalStore;
  if (kind === 'weekly') return userId && !local ? cloudStore(userId) : localStore;
  return userId && !local ? monthlyCloudStore(userId) : monthlyLocalStore;
};

// Planer Tygodnia – tylko właściciel (dla innych kont widok nie istnieje: brak w menu, pod adresem nic)
export default function PlannerView({ onNavigate }) {
  const { isOwner } = useOwner();
  const { cloud, actions } = useApp();
  const userId = cloud?.enabled ? cloud.user?.id : null;
  const [planner, setPlanner] = useState(null);
  const [error, setError] = useState('');
  const [tasks, setTasks] = useState(null);
  const [view, setViewState] = useState(() => {
    try {
      return localStorage.getItem(VIEW_KEY) || 'DAY3';
    } catch {
      return 'DAY3';
    }
  });
  const setView = (v) => {
    setViewState(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      // bez zapamiętania
    }
  };
  const today = dayId();
  const [anchor, setAnchor] = useState(today);
  const [editor, setEditor] = useState(null); // { type: 'block' | 'pin', day, pin? (edycja wpięcia) }
  const free = useFree(); // tryb „Wolne”: plan zajęć i wpięcia w tych dniach nie obowiązują

  const reloadTasks = useCallback(() => loadAllTasks(userId).then(setTasks).catch(() => setTasks({})), [userId]);
  useEffect(() => {
    if (!isOwner) return;
    loadPlanner()
      .then(setPlanner)
      .catch((e) => {
        setError(e.message);
        setPlanner({ ...EMPTY_PLANNER });
      });
    reloadTasks();
  }, [isOwner, reloadTasks]);
  // Zmiany w Zadaniach (inny widok / urządzenie) – odświeżenie przy powrocie do aplikacji
  useEffect(() => {
    const on = () => document.visibilityState === 'visible' && reloadTasks();
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, [reloadTasks]);

  const days = useMemo(() => {
    const start = view === 'WEEK' ? mondayOf(anchor) : anchor;
    const n = view === 'DAY' ? 1 : view === 'DAY3' ? 3 : 7;
    return Array.from({ length: n }, (_, i) => addDays(start, i));
  }, [view, anchor]);

  if (!isOwner) return null;

  const persist = async (next) => {
    setPlanner(next);
    try {
      await savePlanner(next);
      setError('');
    } catch (e) {
      setError(e.message);
    }
  };
  // Odpięcie usuwa tylko wpięcie z Planera – zadanie i jego odhaczenia w Zadaniach zostają
  const removePin = (id) => persist({ ...planner, pins: planner.pins.filter((p) => p.id !== id) });
  const editPin = (pin, day) => setEditor({ type: 'pin', day, pin });
  const step = view === 'DAY' ? 1 : view === 'DAY3' ? 3 : 7;
  // subId – odhaczenie podpunktu zadania tygodniowego (całość zalicza się po ostatnim podpunkcie, cofa po odznaczeniu)
  const toggle = async (pin, day, subId = null) => {
    const done = isPinDone(pin, day, tasks);
    const period = periodFor(pin.kind, day);
    const withStore = async (fn) => {
      try {
        await fn(storeFor(pin.kind, userId));
      } catch (e) {
        if (!(e instanceof MissingTablesError)) throw e;
        await fn(storeFor(pin.kind, userId, true));
      }
    };
    try {
      if (subId) {
        const w = tasks?.[pin.kind] || {};
        const field = { daily: 'day', weekly: 'weekId', monthly: 'month' }[pin.kind];
        const task = (w.tasks || []).find((t) => t.id === pin.taskId);
        if (!task) return;
        const subNow = !subDoneSet(w.subLogs || []).has(subKey(task.id, period, subId));
        const nextLogs = subNow ? [...(w.subLogs || []), { taskId: task.id, [field]: period, subtaskId: subId }] : (w.subLogs || []).filter((l) => !(l.taskId === task.id && l[field] === period && l.subtaskId === subId));
        const effect = mainEffect(task, subDoneSet(nextLogs), period, done);
        await withStore((st) => st.setSubDone(task.id, period, subId, subNow));
        if (effect) await withStore((st) => st.setDone(task.id, period, effect === 'done'));
      } else {
        await withStore((st) => st.setDone(pin.taskId, period, !done));
      }
      await reloadTasks();
    } catch (e) {
      actions.notify(`Planer: ${e.message}`, 'warn');
    }
  };

  if (!planner) {
    return (
      <p className="flex items-center gap-2 p-4 text-sm text-stone-500">
        <Loader2 size={16} className="animate-spin" /> Wczytywanie planera…
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <FreePeriodsCard />
      <section className="rounded-2xl border border-stone-200 bg-white p-3 shadow-sm dark:border-white/10 dark:bg-neutral-900">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1">
            <button type="button" onClick={() => setAnchor(addDays(anchor, -step))} className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-stone-500 hover:bg-stone-100 dark:hover:bg-white/5" aria-label="Wcześniej">
              <ChevronLeft size={18} />
            </button>
            <button type="button" onClick={() => setAnchor(today)} className={`${btn} text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-white/5`}>
              Dziś
            </button>
            <button type="button" onClick={() => setAnchor(addDays(anchor, step))} className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-stone-500 hover:bg-stone-100 dark:hover:bg-white/5" aria-label="Później">
              <ChevronRight size={18} />
            </button>
            <span className="ml-1 rounded-full bg-stone-100 px-2 py-0.5 text-[11px] font-semibold text-stone-600 dark:bg-white/10 dark:text-stone-300" title="Tydzień A / B planu co 2 tygodnie">
              Tydz. {weekLetter(planner, days[0])}
            </span>
          </div>
          <Segmented
            size="sm"
            value={view}
            onChange={setView}
            ariaLabel="Widok planera"
            options={[
              { value: 'DAY', label: 'Dzień' },
              { value: 'DAY3', label: '3 dni' },
              { value: 'WEEK', label: 'Tydzień' },
            ]}
          />
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" onClick={() => setEditor({ type: 'block', day: days[0] })} className={`${btn} bg-blue-600 text-white hover:bg-blue-700 dark:bg-blue-500 dark:text-neutral-950`}>
            <Clock size={14} /> Blok godzinowy
          </button>
          <button type="button" onClick={() => setEditor({ type: 'pin', day: days[0] })} className={`${btn} border border-stone-200 text-stone-700 hover:bg-stone-50 dark:border-white/10 dark:text-stone-200 dark:hover:bg-white/5`}>
            <Pin size={14} /> Wepnij zadanie
          </button>
        </div>
        <p className="mt-2 text-[11px] text-stone-500 dark:text-stone-400">Dni wpiętych zadań są orientacyjne – zadanie tygodniowe możesz zrobić w dowolny dzień, Trener tego nie rozlicza.</p>
        {error && <p className="mt-2 text-xs text-red-600 dark:text-red-400">{error}</p>}
      </section>

      {view === 'WEEK' ? (
        <div className="space-y-1.5" aria-label="Cały tydzień">
          {days.map((d) => (
            <WeekRow key={d} day={d} today={today} planner={planner} free={free} tasks={tasks} onToggle={toggle} onRemovePin={removePin} onEditPin={editPin} onOpen={() => (setAnchor(d), setView('DAY'))} />
          ))}
        </div>
      ) : (
        <div className={`grid gap-2 ${view === 'DAY3' ? 'grid-cols-3' : 'grid-cols-1'}`}>
          {days.map((d) => (
            <DayColumn
              key={d}
              day={d}
              today={today}
              compact={view === 'DAY3'}
              planner={planner}
              free={free}
              tasks={tasks}
              onToggle={toggle}
              onRemoveBlock={(id) => persist({ ...planner, blocks: planner.blocks.filter((b) => b.id !== id) })}
              onRemovePin={removePin}
              onEditPin={editPin}
            />
          ))}
        </div>
      )}

      <Card collapsible defaultOpen={false} storageKey="fintrack-planner-settings" title="Ustawienia planera" icon={CalendarRange} summary={planner.weekAStart ? `Tydzień A od ${planner.weekAStart}` : 'Tydzień A = bieżący'}>
        <Field label="Start Tygodnia A (poniedziałek)" hint="dla bloków co 2 tygodnie">
          <Input type="date" value={planner.weekAStart || ''} onChange={(e) => persist({ ...planner, weekAStart: e.target.value ? mondayOf(e.target.value) : '' })} aria-label="Start Tygodnia A" />
        </Field>
        <button type="button" onClick={() => onNavigate?.('tasks')} className="mt-3 text-xs font-semibold text-blue-700 hover:underline dark:text-blue-400">
          Przejdź do Zadań →
        </button>
      </Card>

      {editor?.type === 'block' && <BlockEditor day={editor.day} onClose={() => setEditor(null)} onSave={(b) => (persist({ ...planner, blocks: [...planner.blocks, b] }), setEditor(null))} />}
      {editor?.type === 'pin' && (
        <PinEditor
          key={editor.pin?.id || 'new'}
          day={editor.day}
          tasks={tasks}
          initial={editor.pin}
          onClose={() => setEditor(null)}
          onRemove={editor.pin ? () => (removePin(editor.pin.id), setEditor(null)) : null}
          onSave={(p) => (persist({ ...planner, pins: editor.pin ? planner.pins.map((x) => (x.id === p.id ? p : x)) : [...planner.pins, p] }), setEditor(null))}
        />
      )}
    </div>
  );
}

function PinRow({ pin, day, tasks, onToggle, onRemove, onEdit, compact }) {
  const done = isPinDone(pin, day, tasks);
  const [open, setOpen] = useState(false);
  // Zadanie z podpunktami (dzienne / tygodniowe / miesięczne): postęp „2/4”, kliknięcie rozwija podpunkty (bez zaliczania na skróty)
  const task = (tasks?.[pin.kind]?.tasks || []).find((t) => t.id === pin.taskId) || null;
  const period = periodFor(pin.kind, day);
  const subs = task && hasSubtasks(task, period); // cykliczne: tylko podpunkty tego okresu
  const subSet = subs ? subDoneSet(tasks[pin.kind].subLogs || []) : null;
  const pr = subs ? subProgress(task, subSet, period) : null;
  const main = () => (subs && !(pr.complete && !done) ? setOpen((v) => !v) : onToggle(pin, day));
  return (
    <li>
    <div className="flex items-start gap-1.5">
      <button type="button" onClick={main} aria-pressed={done} aria-label={`${subs ? 'Podpunkty' : done ? 'Cofnij' : 'Odhacz'}: ${pin.title}`} className={subs ? 'mt-0.5 shrink-0' : `mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border ${done ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-stone-300 dark:border-white/20'}`}>
        {subs ? <ProgressBox done={pr.done} total={pr.total} complete={done} size={20} /> : done && <Check size={12} />}
      </button>
      {/* Klik w nazwę – edycja wpięcia (dzień, rodzaj, pora) lub odpięcie */}
      <button type="button" onClick={onEdit ? () => onEdit(pin, day) : undefined} disabled={!onEdit} aria-label={`Edytuj wpięcie: ${pin.title}`} className={`min-w-0 flex-1 break-words text-left disabled:cursor-default ${compact ? 'text-[11px]' : 'text-sm'} ${done ? 'text-stone-400 line-through' : ''}`}>
        {pin.title}
        {!compact && <span className="ml-1 text-[10px] text-stone-400">{PIN_MODES.find((m) => m.id === pin.mode)?.label.toLowerCase()}{pin.mode === 'variable' && pin.dows?.length > 1 ? ` (${pin.dows.map((d) => DOW[d]).join('/')}${pin.repeat === 'weekA' ? ', tydz. A' : pin.repeat === 'weekB' ? ', tydz. B' : ''})` : ''} · {KIND_LABEL[pin.kind]}</span>}
      </button>
      {subs && <SubtaskBadge done={pr.done} total={pr.total} open={open} onClick={() => setOpen((v) => !v)} />}
      {onRemove && (
        <button type="button" onClick={() => onRemove(pin.id)} className="-my-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-stone-400 hover:text-red-600 dark:text-stone-500" aria-label={`Odepnij: ${pin.title}`} title="Odepnij">
          <X size={13} />
        </button>
      )}
    </div>
    {subs && open && <SubtaskList task={withPeriodSubs(task, period)} week={period} subSet={subSet} canToggle canEdit={false} compact onToggle={(id) => onToggle(pin, day, id)} onChange={() => {}} />}
    </li>
  );
}

function DayColumn({ day, today, compact, planner, free, tasks, onToggle, onRemoveBlock, onRemovePin, onEditPin }) {
  const off = free?.periods.length ? freeOnDay(day, free) : null;
  const blocks = off ? [] : blocksForDay(planner, day);
  const pins = off ? [] : pinsForDay(planner, day);
  const groups = [...PARTS, { id: '', label: 'W ciągu dnia' }].map((p) => ({ ...p, pins: pins.filter((x) => (x.part || '') === p.id) })).filter((g) => g.pins.length);
  return (
    <section className={`min-w-0 rounded-2xl border bg-white p-2 shadow-sm dark:bg-neutral-900 ${day === today ? 'border-blue-300 dark:border-blue-400/40' : 'border-stone-200 dark:border-white/10'}`} aria-label={dayTitle(day)}>
      <div className={`mb-1.5 font-semibold ${compact ? 'text-xs' : 'text-sm'} ${day === today ? 'text-blue-700 dark:text-blue-300' : ''}`}>{dayTitle(day)}</div>
      {blocks.length > 0 && (
        <ul className="space-y-1">
          {blocks.map((b) => (
            <li key={b.id} className="rounded-lg border-l-4 border-blue-500 bg-blue-50 px-1.5 py-1 dark:bg-blue-500/10">
              <div className="flex items-start justify-between gap-1">
                <span className={`min-w-0 font-medium ${compact ? 'text-[11px]' : 'text-sm'}`}>{b.title}</span>
                <button type="button" onClick={() => onRemoveBlock(b.id)} className="shrink-0 text-stone-300 hover:text-red-600" aria-label={`Usuń blok: ${b.title}`}>
                  <X size={12} />
                </button>
              </div>
              <div className="text-[10px] text-stone-500 tabular dark:text-stone-400">
                {b.start}–{b.end}
                {!compact && b.repeat !== 'weekly' ? ` · ${REPEATS.find((r) => r.id === b.repeat)?.label}` : ''}
              </div>
            </li>
          ))}
        </ul>
      )}
      {groups.map((g) => (
        <div key={g.id || 'any'} className="mt-1.5">
          <div className="text-[10px] font-semibold tracking-wide text-stone-400 uppercase">{g.label}</div>
          <ul className="mt-0.5 space-y-1">
            {g.pins.map((p) => (
              <PinRow key={p.id} pin={p} day={day} tasks={tasks} onToggle={onToggle} onRemove={onRemovePin} onEdit={onEditPin} compact={compact} />
            ))}
          </ul>
        </div>
      ))}
      {!blocks.length && !pins.length && <p className={`text-[11px] ${off ? 'text-sky-600 dark:text-sky-300' : 'text-stone-400'}`}>{off ? `🌴 ${freeLabel(off)}` : 'Wolne'}</p>}
    </section>
  );
}

function WeekRow({ day, today, planner, free, tasks, onToggle, onRemovePin, onEditPin, onOpen }) {
  const off = free?.periods.length ? freeOnDay(day, free) : null;
  const blocks = off ? [] : blocksForDay(planner, day);
  const pins = off ? [] : pinsForDay(planner, day);
  const done = pins.filter((p) => isPinDone(p, day, tasks)).length;
  return (
    <section className={`flex min-w-0 items-start gap-2 rounded-xl border bg-white px-2.5 py-2 dark:bg-neutral-900 ${day === today ? 'border-blue-300 dark:border-blue-400/40' : 'border-stone-200 dark:border-white/10'}`} aria-label={dayTitle(day)}>
      <button type="button" onClick={onOpen} className="w-14 shrink-0 text-left text-xs font-semibold" aria-label={`Otwórz dzień ${dayTitle(day)}`}>
        {dayTitle(day)}
      </button>
      <div className="min-w-0 flex-1 space-y-1">
        {blocks.length > 0 && <div className="truncate text-[11px] text-blue-700 tabular dark:text-blue-300">{blocks.map((b) => `${b.start} ${b.title}`).join(' · ')}</div>}
        {pins.length > 0 && (
          <ul className="space-y-0.5">
            {pins.map((p) => (
              <PinRow key={p.id} pin={p} day={day} tasks={tasks} onToggle={onToggle} onRemove={onRemovePin} onEdit={onEditPin} compact />
            ))}
          </ul>
        )}
        {!blocks.length && !pins.length && <span className={`text-[11px] ${off ? 'text-sky-600 dark:text-sky-300' : 'text-stone-400'}`}>{off ? `🌴 ${freeLabel(off)}` : 'wolne'}</span>}
      </div>
      {pins.length > 0 && <span className="shrink-0 text-[10px] text-stone-400 tabular">{done}/{pins.length}</span>}
    </section>
  );
}

function BlockEditor({ day, onClose, onSave }) {
  const [f, setF] = useState({ title: '', dow: dowOf(day), date: day, start: '10:00', end: '12:00', repeat: 'weekly' });
  const ok = f.title.trim() && f.start < f.end;
  return (
    <Modal
      open
      onClose={onClose}
      title="Blok godzinowy (stały harmonogram)"
      footer={
        <button type="button" disabled={!ok} onClick={() => onSave({ id: newId('b'), title: f.title.trim().slice(0, 80), start: f.start, end: f.end, repeat: f.repeat, ...(f.repeat === 'once' ? { date: f.date, dow: dowOf(f.date) } : { dow: Number(f.dow) }) })} className="h-10 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white disabled:opacity-50 dark:bg-blue-500 dark:text-neutral-950">
          Dodaj blok
        </button>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Nazwa" className="sm:col-span-2">
          <Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="np. Zajęcia – statystyka" aria-label="Nazwa bloku" />
        </Field>
        <Field label="Powtarzalność">
          <Select value={f.repeat} onChange={(e) => setF({ ...f, repeat: e.target.value })} aria-label="Powtarzalność">
            {REPEATS.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
          </Select>
        </Field>
        {f.repeat === 'once' ? (
          <Field label="Data">
            <Input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} aria-label="Data bloku" />
          </Field>
        ) : (
          <Field label="Dzień tygodnia">
            <Select value={f.dow} onChange={(e) => setF({ ...f, dow: e.target.value })} aria-label="Dzień tygodnia bloku">
              {DOW.map((d, i) => (
                <option key={d} value={i}>
                  {d}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Od">
          <Input type="time" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} aria-label="Godzina od" />
        </Field>
        <Field label="Do">
          <Input type="time" value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} aria-label="Godzina do" />
        </Field>
      </div>
    </Modal>
  );
}

// initial – edycja istniejącego wpięcia (ten sam id; „Odepnij” w stopce)
function PinEditor({ day, tasks, initial = null, onClose, onSave, onRemove = null }) {
  // Zadania aktywne w bieżącym okresie (dzienne – nawyki i dzisiejsze, tygodniowe – ten tydzień, miesięczne – ten miesiąc)
  const options = useMemo(() => {
    const out = [];
    const d = tasks?.daily?.tasks ? tasksForDay(tasks.daily.tasks, dayId()) : [];
    for (const t of d) out.push({ kind: 'daily', id: t.id, title: t.title });
    for (const t of tasks?.weekly?.tasks ? tasksForWeek(tasks.weekly.tasks, weekId()) : []) out.push({ kind: 'weekly', id: t.id, title: t.title });
    for (const t of tasks?.monthly?.tasks ? tasksForMonth(tasks.monthly.tasks, monthId()) : []) out.push({ kind: 'monthly', id: t.id, title: t.title });
    // Edycja: zadanie spoza bieżącego okresu nadal do wyboru
    if (initial && !out.some((o) => o.kind === initial.kind && o.id === initial.taskId)) out.push({ kind: initial.kind, id: initial.taskId, title: initial.title });
    return out;
  }, [tasks, initial]);
  const [f, setF] = useState(() =>
    initial
      ? { key: `${initial.kind}|${initial.taskId}`, dow: initial.dow ?? dowOf(day), dows: initial.dows?.length ? initial.dows : [initial.dow ?? dowOf(day)], repeat: initial.repeat || 'weekly', part: initial.part || '', mode: initial.mode || 'fixed' }
      : { key: '', dow: dowOf(day), dows: [dowOf(day)], repeat: 'weekly', part: '', mode: 'fixed' },
  );
  const sel = options.find((o) => `${o.kind}|${o.id}` === f.key);
  const variable = f.mode === 'variable';
  const toggleDow = (i) => setF((x) => ({ ...x, dows: x.dows.includes(i) ? x.dows.filter((d) => d !== i) : [...x.dows, i].sort() }));
  const ok = sel && (!variable || f.dows.length > 0);
  const pin = () => ({
    id: initial?.id || newId('p'),
    kind: sel.kind,
    taskId: sel.id,
    title: sel.title,
    part: f.part,
    mode: f.mode,
    ...(variable ? { dow: f.dows[0], dows: f.dows, repeat: f.repeat } : { dow: Number(f.dow) }),
    ...(f.mode === 'once' ? { week: initial?.mode === 'once' && initial.week ? initial.week : mondayOf(day) } : {}),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={initial ? 'Edytuj wpięcie' : 'Wepnij zadanie w dzień'}
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          {onRemove ? (
            <button type="button" onClick={onRemove} className="inline-flex h-10 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-500/10">
              <PinOff size={15} /> Odepnij
            </button>
          ) : (
            <span />
          )}
          <button type="button" disabled={!ok} onClick={() => onSave(pin())} className="h-10 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white disabled:opacity-50 dark:bg-blue-500 dark:text-neutral-950">
            {initial ? 'Zapisz' : 'Wepnij'}
          </button>
        </div>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Zadanie" className="sm:col-span-2">
          <Select value={f.key} onChange={(e) => setF({ ...f, key: e.target.value })} aria-label="Zadanie do wpięcia">
            <option value="">{options.length ? '– wybierz zadanie –' : 'Brak aktywnych zadań'}</option>
            {['daily', 'weekly', 'monthly'].map((k) => (
              <optgroup key={k} label={`Zadania ${KIND_LABEL[k]}`}>
                {options
                  .filter((o) => o.kind === k)
                  .map((o) => (
                    <option key={`${k}|${o.id}`} value={`${k}|${o.id}`}>
                      {o.title}
                    </option>
                  ))}
              </optgroup>
            ))}
          </Select>
        </Field>
        <Field label="Rodzaj" className="sm:col-span-2">
          <Segmented value={f.mode} onChange={(v) => setF({ ...f, mode: v })} ariaLabel="Rodzaj wpięcia" options={PIN_MODES.map((m) => ({ value: m.id, label: m.label }))} />
        </Field>
        {variable ? (
          <>
            {/* Zmienne: możliwe dni (zadanie widać w każdym z nich, aż je odhaczysz) i powtarzalność */}
            <Field label="Możliwe dni" hint="zaznacz jeden lub kilka" className="sm:col-span-2">
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Możliwe dni zadania">
                {DOW.map((d, i) => (
                  <button key={d} type="button" onClick={() => toggleDow(i)} aria-pressed={f.dows.includes(i)} className={`h-9 min-w-[2.6rem] rounded-lg border px-2 text-sm font-semibold ${f.dows.includes(i) ? 'border-blue-600 bg-blue-600 text-white dark:border-blue-400 dark:bg-blue-500 dark:text-neutral-950' : 'border-stone-200 text-stone-600 dark:border-white/10 dark:text-stone-300'}`}>
                    {d}
                  </button>
                ))}
              </div>
            </Field>
            <Field label="Powtarzalność" className="sm:col-span-2">
              <Segmented value={f.repeat} onChange={(v) => setF({ ...f, repeat: v })} ariaLabel="Powtarzalność zadania zmiennego" options={[{ value: 'weekly', label: 'Co tydzień' }, { value: 'weekA', label: 'Tydzień A' }, { value: 'weekB', label: 'Tydzień B' }]} />
            </Field>
          </>
        ) : (
          <Field label="Dzień tygodnia">
            <Select value={f.dow} onChange={(e) => setF({ ...f, dow: e.target.value })} aria-label="Dzień tygodnia zadania">
              {DOW.map((d, i) => (
                <option key={d} value={i}>
                  {d}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Pora dnia" hint="opcjonalnie – bez minut">
          <Select value={f.part} onChange={(e) => setF({ ...f, part: e.target.value })} aria-label="Pora dnia">
            <option value="">Dowolna</option>
            {PARTS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <p className="mt-3 flex items-center gap-1 text-[11px] text-stone-500">
        <Plus size={12} /> Odhaczenie w Planerze odhacza zadanie w Zadaniach (i odwrotnie). Zmienne – widać je w każdym z wybranych dni, aż je odhaczysz. Jednorazowe – tylko w tym tygodniu.
      </p>
    </Modal>
  );
}
