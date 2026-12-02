import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Check, ChevronDown, Plus, X } from 'lucide-react';
import { hasSubtasks, mainEffect, mergeSubtasks, newSubId, subDoneSet, subKey, subProgress } from '../../lib/subtasks.js';

// Główny checkbox zadania z podpunktami: stan częściowy jako delikatne wypełnienie (pierścień postępu), bez „ptaszka”
export function ProgressBox({ done, total, complete, size = 24 }) {
  const pct = total ? done / total : 0;
  if (complete) {
    return (
      <span className="flex shrink-0 items-center justify-center rounded-md border-2 border-emerald-500 bg-emerald-500 text-white" style={{ width: size, height: size }}>
        <Check size={size * 0.62} strokeWidth={3} />
      </span>
    );
  }
  return (
    <span
      className="flex shrink-0 items-center justify-center rounded-md border-2 border-blue-400/70 dark:border-blue-400/50"
      style={{ width: size, height: size, background: pct > 0 ? `conic-gradient(rgb(59 130 246 / 0.35) ${pct * 360}deg, transparent 0)` : undefined }}
      aria-hidden="true"
    />
  );
}

// Plakietka postępu „2/4” z przyciskiem rozwijania
export function SubtaskBadge({ done, total, open, onClick }) {
  return (
    <button type="button" onClick={onClick} aria-expanded={open} aria-label={`Podpunkty ${done} z ${total}`} className="inline-flex h-6 shrink-0 items-center gap-0.5 rounded-full bg-stone-100 px-1.5 text-[11px] font-semibold text-stone-600 tabular hover:bg-stone-200 dark:bg-white/10 dark:text-stone-300">
      {done}/{total}
      <ChevronDown size={12} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
    </button>
  );
}

// Lista podpunktów zadania w tygodniu: odhaczanie (canToggle) i edycja (canEdit: dopisywanie Enterem, kolejność, usuwanie)
export function SubtaskList({ task, week, subSet, canToggle, canEdit, onToggle, onChange, compact = false }) {
  const [draft, setDraft] = useState('');
  const list = task.subtasks || [];
  const move = (i, d) => {
    const next = [...list];
    const [x] = next.splice(i, 1);
    next.splice(i + d, 0, x);
    onChange(next);
  };
  const add = () => {
    const title = draft.trim().slice(0, 120);
    if (!title) return;
    onChange([...list, { id: newSubId(), title }]);
    setDraft('');
  };
  const box = compact ? 'h-4 w-4' : 'h-5 w-5';
  return (
    <div className={compact ? 'mt-1 space-y-0.5 pl-6' : 'mt-1 space-y-1 border-l-2 border-stone-100 pb-1 pl-3 ml-3 dark:border-white/10'} aria-label={`Podpunkty: ${task.title}`}>
      {list.map((x, i) => {
        const done = subSet.has(subKey(task.id, week, x.id));
        return (
          <div key={x.id} className="group/sub flex items-center gap-1.5">
            <button type="button" role="checkbox" aria-checked={done} disabled={!canToggle} onClick={() => onToggle(x.id)} aria-label={`${done ? 'Odznacz' : 'Odhacz'} podpunkt: ${x.title}`} className="flex min-w-0 flex-1 items-center gap-2 rounded py-0.5 text-left disabled:cursor-default">
              <span className={`flex ${box} shrink-0 items-center justify-center rounded border ${done ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-stone-300 dark:border-white/25'}`}>{done && <Check size={compact ? 10 : 12} strokeWidth={3} />}</span>
              <span className={`min-w-0 flex-1 break-words ${compact ? 'text-[11px]' : 'text-[13px]'} ${done ? 'text-stone-400 line-through dark:text-stone-500' : ''}`}>{x.title}</span>
            </button>
            {canEdit && (
              <span className="flex shrink-0 items-center text-stone-300 sm:opacity-0 sm:group-hover/sub:opacity-100 dark:text-stone-600">
                <button type="button" onClick={() => move(i, -1)} disabled={i === 0} className="inline-flex h-6 w-6 items-center justify-center rounded hover:text-stone-600 disabled:opacity-30" aria-label={`Wyżej: ${x.title}`}>
                  <ArrowUp size={12} />
                </button>
                <button type="button" onClick={() => move(i, 1)} disabled={i === list.length - 1} className="inline-flex h-6 w-6 items-center justify-center rounded hover:text-stone-600 disabled:opacity-30" aria-label={`Niżej: ${x.title}`}>
                  <ArrowDown size={12} />
                </button>
                <button type="button" onClick={() => onChange(list.filter((y) => y.id !== x.id))} className="inline-flex h-6 w-6 items-center justify-center rounded hover:text-red-600" aria-label={`Usuń podpunkt: ${x.title}`}>
                  <X size={12} />
                </button>
              </span>
            )}
          </div>
        );
      })}
      {canEdit && (
        <div className="flex items-center gap-1.5 pt-0.5">
          <Plus size={13} className="shrink-0 text-stone-400" />
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                add();
              }
            }}
            onBlur={add}
            maxLength={120}
            placeholder="Dodaj podpunkt (Enter)"
            aria-label={`Nowy podpunkt: ${task.title}`}
            className="h-7 min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-1 text-[13px] outline-none focus:border-stone-200 dark:focus:border-white/10"
          />
        </div>
      )}
    </div>
  );
}

// Formularz nowego zadania: rozwijane „+ Podpunkty” – lista robocza (Enter dodaje kolejną pozycję)
export function SubtaskDraft({ value, onChange }) {
  const [open, setOpen] = useState(value.length > 0);
  const [draft, setDraft] = useState('');
  const add = () => {
    const title = draft.trim().slice(0, 120);
    if (!title) return;
    onChange([...value, { id: newSubId(), title }]);
    setDraft('');
  };
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="inline-flex h-7 items-center gap-1 rounded-full px-2 text-xs font-semibold text-stone-500 hover:bg-stone-100 dark:text-stone-400 dark:hover:bg-white/5">
        <Plus size={13} /> Podpunkty
      </button>
    );
  }
  return (
    <div className="w-full space-y-1 rounded-lg border border-dashed border-stone-200 p-2 dark:border-white/10" aria-label="Podpunkty nowego zadania">
      {value.map((x, i) => (
        <div key={x.id} className="flex items-center gap-1.5 text-[13px]">
          <span className="w-4 shrink-0 text-right text-[11px] text-stone-400 tabular">{i + 1}.</span>
          <span className="min-w-0 flex-1 truncate">{x.title}</span>
          <button type="button" onClick={() => { const n = [...value]; const [y] = n.splice(i, 1); n.splice(Math.max(0, i - 1), 0, y); onChange(n); }} disabled={i === 0} className="inline-flex h-6 w-6 items-center justify-center rounded text-stone-400 disabled:opacity-30" aria-label={`Wyżej: ${x.title}`}>
            <ArrowUp size={12} />
          </button>
          <button type="button" onClick={() => onChange(value.filter((y) => y.id !== x.id))} className="inline-flex h-6 w-6 items-center justify-center rounded text-stone-400 hover:text-red-600" aria-label={`Usuń podpunkt: ${x.title}`}>
            <X size={12} />
          </button>
        </div>
      ))}
      <input
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            add();
          }
        }}
        onBlur={add}
        maxLength={120}
        placeholder="Podpunkt + Enter, np. Zrobić przelew"
        aria-label="Nowy podpunkt"
        className="h-8 w-full min-w-0 rounded-md border border-stone-200 bg-white px-2 text-[13px] outline-none dark:border-white/10 dark:bg-neutral-800"
      />
    </div>
  );
}

// Logika podpunktów dla panelu zadań (dzienne / miesięczne): okres (dzień / miesiąc), pole okresu w logach ('day' /
// 'month'), zapis optymistyczny przez run(apply, persist). Twarda zasada: całość wykonana ⇔ wszystkie podpunkty.
export function useSubtasks({ data, run, store, period, field, doneSet, isPast, isFuture, notify }) {
  const subSet = useMemo(() => subDoneSet(data.subLogs || []), [data.subLogs]);
  const [open, setOpen] = useState({});
  const ready = data.subtasksReady !== false;
  const isMainDone = (t) => doneSet.has(`${t.id}|${period}`);
  const mainPatch = (d, task, effect) => {
    const rest = d.logs.filter((l) => !(l.taskId === task.id && l[field] === period));
    return effect === 'done' ? [...rest, { taskId: task.id, [field]: period, doneAt: new Date().toISOString() }] : effect === 'undone' ? rest : d.logs;
  };
  const toggleSub = (task, subId) => {
    const done = !subSet.has(subKey(task.id, period, subId));
    const subLogs = done ? [...(data.subLogs || []), { taskId: task.id, [field]: period, subtaskId: subId, doneAt: new Date().toISOString() }] : (data.subLogs || []).filter((l) => !(l.taskId === task.id && l[field] === period && l.subtaskId === subId));
    const effect = mainEffect(task, subDoneSet(subLogs), period, isMainDone(task));
    run(
      (d) => ({ ...d, subLogs, logs: mainPatch(d, task, effect) }),
      async () => {
        await store.setSubDone(task.id, period, subId, done);
        if (effect) await store.setDone(task.id, period, effect === 'done');
      },
    );
    if (effect === 'done') notify?.(`Zadanie „${task.title}” wykonane – wszystkie podpunkty odhaczone`, 'success');
  };
  // Nowy podpunkt w ukończonym zadaniu cofa wykonanie; usunięcie ostatniego brakującego – zalicza
  const changeSubs = (task, list) => {
    // list – podpunkty tego okresu; podpunkty innych okresów (archiwum) zostają w zadaniu
    const next = { ...task, subtasks: mergeSubtasks(task, period, list) };
    const effect = list.length && !isPast && !isFuture ? mainEffect(next, subSet, period, isMainDone(task)) : null;
    run(
      (d) => ({ ...d, tasks: d.tasks.map((t) => (t.id === task.id ? next : t)), logs: mainPatch(d, task, effect) }),
      async () => {
        await store.setSubtasks(task.id, next.subtasks);
        if (effect) await store.setDone(task.id, period, effect === 'done');
      },
    );
  };
  // Klik w główny checkbox: z podpunktami – rozwija listę (bez zaliczania na skróty); true = obsłużone
  const clickMain = (task) => {
    if (!hasSubtasks(task, period)) return false;
    const pr = subProgress(task, subSet, period);
    if (pr.complete && !isMainDone(task) && !isFuture) {
      run((d) => ({ ...d, logs: mainPatch(d, task, 'done') }), () => store.setDone(task.id, period, true));
      return true;
    }
    setOpen((o) => ({ ...o, [task.id]: !o[task.id] }));
    return true;
  };
  const toggleOpen = (id) => setOpen((o) => ({ ...o, [id]: !o[id] }));
  return { subSet, ready, open, toggleOpen, toggleSub, changeSubs, clickMain, progress: (t) => subProgress(t, subSet, period) };
}
