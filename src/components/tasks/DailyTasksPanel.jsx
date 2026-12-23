import { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarCheck2, Check, ChevronLeft, ChevronRight, Flame, ListChecks, Plus, Repeat, Sun, Trash2 } from 'lucide-react';
import { useApp } from '../../state/AppContext.jsx';
import { MissingTablesError } from '../../lib/weeklyTasks.js';
import { RULES_KEY, describeRule, nextDates, parseRule, readRules, writeRule } from '../../lib/taskRules.js';
import { dailyCloudStore, dailyLocalStore, dayId, dayKey, dayLabel, dayProgress, dayShort, habitStreakInfo, historyDays, makeDailyTask, shiftDay, tasksForDay } from '../../lib/dailyTasks.js';
import { Card, Segmented } from '../ui.jsx';
import TaskAccordion from './TaskAccordion.jsx';
import { GroupedTaskList, TaskGroupBar, useTaskCategories } from './TaskGroups.jsx';
import ScheduledCard, { PlanInput } from './ScheduledCard.jsx';
import { ProgressBox, SubtaskBadge, SubtaskDraft, SubtaskList, useSubtasks } from './Subtasks.jsx';
import { hasSubtasks, withPeriodSubs } from '../../lib/subtasks.js';
import { FreeBanner, tagFreeTask, useFree } from './FreePeriods.jsx';
import { freeOnDay } from '../../lib/freePeriods.js';
import { TASKS_RELOAD_EVENT } from '../../lib/owner.js';

const pct = (v) => `${Math.round(v * 100)}%`;
const plDays = (n) => (n === 1 ? 'dzień' : 'dni');

// Zadania dzienne: nawyki codzienne (wracają każdego dnia) i zadania na dany dzień, postęp dnia, seria nawyku,
// historia minionych dni. Po zalogowaniu – tabele Supabase daily_*, w trybie lokalnym – localStorage.
// onDataChange(data) – zgłoszenie zmian (wskaźnik konsekwencji w widoku Zadań).
export default function DailyTasksPanel({ onDataChange }) {
  const { cloud, actions } = useApp();
  const userId = cloud?.enabled ? cloud.user?.id : null;
  const today = dayId();
  const [day, setDay] = useState(today);
  const [missingTables, setMissingTables] = useState(false);
  const store = useMemo(() => (userId && !missingTables ? dailyCloudStore(userId) : dailyLocalStore), [userId, missingTables]);
  const [data, setData] = useState({ tasks: [], logs: [] });
  const [loading, setLoading] = useState(true);
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState('HABIT');
  // Cykliczność niestandardowa (kind 'RULE'): reguła tekstowa parsowana lokalnie (taskRules.js)
  const [ruleText, setRuleText] = useState('');
  const rule = kind === 'RULE' ? parseRule(ruleText) : null;
  const [rules, setRules] = useState(readRules);
  useEffect(() => {
    const on = (e) => (!e.detail?.key || e.detail.key === RULES_KEY) && setRules(readRules());
    window.addEventListener('wealth-app-prefs-changed', on);
    return () => window.removeEventListener('wealth-app-prefs-changed', on);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await store.load());
    } catch (e) {
      if (e instanceof MissingTablesError) setMissingTables(true);
      else actions.notify(`Zadania dzienne: ${e.message}`, 'error');
    } finally {
      setLoading(false);
    }
  }, [store, actions]);
  useEffect(() => {
    load();
  }, [load]);
  // Zadania dodane / zmienione na serwerze (import z kalendarza iCal właściciela) – ponowne wczytanie
  useEffect(() => {
    window.addEventListener(TASKS_RELOAD_EVENT, load);
    return () => window.removeEventListener(TASKS_RELOAD_EVENT, load);
  }, [load]);
  useEffect(() => {
    if (!loading) onDataChange?.(data);
  }, [data, loading]); // eslint-disable-line react-hooks/exhaustive-deps

  // Zmiana optymistyczna: od razu na ekranie, zapis w tle; przy błędzie – ponowne wczytanie i komunikat
  const run = async (apply, persist) => {
    setData(apply);
    try {
      await persist();
    } catch (e) {
      if (e instanceof MissingTablesError) setMissingTables(true);
      else actions.notify(`Nie udało się zapisać zadania: ${e.message}`, 'error');
      load();
    }
  };

  const doneSet = useMemo(() => new Set(data.logs.map((l) => dayKey(l.taskId, l.day))), [data.logs]);
  const free = useFree();
  const freeDay = free.periods.length ? freeOnDay(day, free) : null;
  const list = useMemo(() => tasksForDay(data.tasks, day, rules, free), [data.tasks, day, rules, free]);
  // Kategorie (BETA): automatyczne grupowanie w sekcje (Dom, Praca, Finanse…) – pamięć, słownik, AI w tle
  const cats = useTaskCategories(list.map((t) => t.title));
  const progress = dayProgress(data.tasks, doneSet, day, rules, free);
  const history = useMemo(() => historyDays(data.tasks, doneSet, today, 14, rules), [data.tasks, doneSet, today, rules, free]); // eslint-disable-line react-hooks/exhaustive-deps
  const isToday = day === today;
  const isFuture = day > today; // zaplanowany dzień: dodawanie i usuwanie tak, odhaczanie dopiero w tym dniu
  const canEdit = day >= today;
  // Zadania zaplanowane na przyszłe dni (od dnia startu nawyku / dzień zadania jednodniowego)
  const scheduled = useMemo(
    () =>
      data.tasks
        .filter((t) => t.day > today && (!t.archivedDay || t.archivedDay > t.day))
        .sort((a, b) => a.day.localeCompare(b.day) || a.title.localeCompare(b.title, 'pl'))
        .map((t) => ({ id: t.id, title: t.title, isRecurring: t.isRecurring, period: t.day, label: dayShort(t.day) })),
    [data.tasks, today],
  );

  // Podpunkty (checklista): całość zalicza się po ostatnim podpunkcie, cofa po odznaczeniu któregokolwiek
  const sub = useSubtasks({ data, run, store, period: day, field: 'day', doneSet, isPast: day < today, isFuture, notify: actions.notify });
  const [newSubs, setNewSubs] = useState([]);
  const [formKey, setFormKey] = useState(0);
  const toggle = (task) => {
    if (sub.clickMain(task)) return;
    const done = !doneSet.has(dayKey(task.id, day));
    run(
      (d) => ({ ...d, logs: done ? [...d.logs, { taskId: task.id, day, doneAt: new Date().toISOString() }] : d.logs.filter((l) => !(l.taskId === task.id && l.day === day)) }),
      () => store.setDone(task.id, day, done),
    );
  };
  const add = (e) => {
    e.preventDefault();
    if (!title.trim()) return;
    if (kind === 'RULE' && !rule) return actions.notify('Nie rozpoznano reguły – np. „co 3 dni”, „co drugi tydzień w środę”, „w dni robocze”', 'warn');
    const task = makeDailyTask({ title, isRecurring: kind !== 'TODAY', day, subtasks: sub.ready ? newSubs.map((x) => ({ ...x, p: day })) : [] });
    if (freeDay?.daily === 'pause') tagFreeTask(task.id, freeDay); // wolne ze wstrzymanymi dziennymi – zadanie na ten czas
    setNewSubs([]);
    setFormKey((k) => k + 1);
    if (kind === 'RULE') {
      writeRule(task.id, rule);
      setRules(readRules());
      setRuleText('');
    }
    setTitle('');
    run((d) => ({ ...d, tasks: [...d.tasks, task] }), () => store.addTask(task));
  };
  // Nawyk z historią z poprzednich dni – zakończony od dziś (zostaje w historii); nowy lub jednodniowy – usunięty
  const remove = (task) => {
    if (task.isRecurring && task.day < day) {
      run((d) => ({ ...d, tasks: d.tasks.map((t) => (t.id === task.id ? { ...t, archivedDay: day } : t)) }), () => store.archiveTask(task.id, day));
    } else {
      if (!window.confirm(`Usunąć zadanie „${task.title}”?`)) return;
      run((d) => ({ ...d, tasks: d.tasks.filter((t) => t.id !== task.id), logs: d.logs.filter((l) => l.taskId !== task.id), subLogs: (d.subLogs || []).filter((l) => l.taskId !== task.id) }), () => store.deleteTask(task.id));
      if (rules[task.id]) writeRule(task.id, null);
    }
  };

  const groups = [
    { key: 'H', title: 'Nawyki i zadania cykliczne', hint: 'wracają codziennie albo wg reguły', icon: Repeat, items: list.filter((t) => t.isRecurring) },
    { key: 'D', title: isToday ? 'Zadania na dziś' : 'Zadania na ten dzień', hint: 'tylko w tym dniu', icon: Sun, items: list.filter((t) => !t.isRecurring) },
  ];
  const navBtn = 'inline-flex h-9 w-9 items-center justify-center rounded-lg text-stone-500 hover:bg-stone-100 disabled:opacity-40 dark:text-stone-400 dark:hover:bg-white/5';

  return (
    <div className="space-y-3 sm:space-y-4">
      {missingTables && (
        <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          W bazie Supabase brakuje tabel zadań dziennych – uruchom raz skrypt <code className="font-mono text-xs">supabase/daily_tasks.sql</code> (SQL Editor → Run). Do tego czasu zadania dzienne zapisują się tylko w tej przeglądarce.
        </p>
      )}
      <FreeBanner period={freeDay} what={freeDay?.daily === 'pause' ? 'zwykłe zadania dzienne wstrzymane (seria się nie przerywa)' : 'zadania dzienne bez zmian'} />

      <section className="min-w-0 rounded-2xl border border-stone-200 bg-white p-4 shadow-sm sm:p-5 dark:border-white/10 dark:bg-neutral-900" aria-label="Dzień">
        <div className="flex items-center gap-2">
          <button type="button" className={navBtn} onClick={() => setDay(shiftDay(day, -1))} aria-label="Poprzedni dzień">
            <ChevronLeft size={18} />
          </button>
          <div className="min-w-0 flex-1 text-center">
            <h2 className="text-base font-semibold first-letter:uppercase">
              {isToday ? 'Dziś' : dayLabel(day).split(',')[0]}{' '}
              {isToday ? <span className="text-blue-600 dark:text-blue-400">· bieżący dzień</span> : isFuture ? <span className="text-violet-600 dark:text-violet-400">· zaplanowany</span> : <span className="text-stone-400">· historia</span>}
            </h2>
            <p className="text-xs text-stone-500 dark:text-stone-400">{dayLabel(day)}</p>
          </div>
          <button type="button" className={navBtn} onClick={() => setDay(shiftDay(day, 1))} aria-label="Następny dzień">
            <ChevronRight size={18} />
          </button>
        </div>
        <div className="mt-4 flex items-center gap-3">
          <div className="h-3 flex-1 overflow-hidden rounded-full bg-stone-100 dark:bg-white/[0.06]" role="progressbar" aria-label="Postęp dnia" aria-valuenow={Math.round(progress.pct * 100)} aria-valuemin={0} aria-valuemax={100}>
            <div className={`h-full rounded-full transition-all ${progress.pct >= 1 ? 'bg-emerald-500' : 'bg-blue-600 dark:bg-blue-500'}`} style={{ width: `${progress.pct * 100}%` }} />
          </div>
          <span className="shrink-0 text-sm font-semibold tabular">
            {progress.done} / {progress.total} · {pct(progress.pct)}
          </span>
        </div>
        {!isToday && (
          <div className="mt-2 flex justify-end text-[11px]">
            <button type="button" onClick={() => setDay(today)} className="font-semibold text-blue-600 hover:underline dark:text-blue-400">
              Wróć do dziś
            </button>
          </div>
        )}
      </section>

      {canEdit && (
        <form onSubmit={add} className="flex flex-col gap-2 rounded-2xl border border-stone-200 bg-white p-3 shadow-sm sm:flex-row sm:flex-wrap sm:items-center dark:border-white/10 dark:bg-neutral-900" aria-label="Nowe zadanie dzienne">
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={120}
            placeholder="Nowe zadanie, np. Zapisać wydatki, 10 min czytania"
            aria-label="Nazwa zadania dziennego"
            className="h-10 w-full min-w-0 shrink-0 rounded-lg border border-stone-200 bg-white px-3 text-sm outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/30 sm:w-auto sm:flex-1 dark:border-white/10 dark:bg-neutral-800"
          />
          <div className="flex items-center justify-between gap-2">
            <Segmented
              size="sm"
              value={kind}
              onChange={setKind}
              ariaLabel="Rodzaj zadania dziennego"
              options={[
                { value: 'HABIT', label: isToday ? 'Codziennie' : 'Codziennie od tego dnia' },
                { value: 'RULE', label: 'Inaczej…' },
                { value: 'TODAY', label: isToday ? 'Tylko dziś' : 'Tylko ten dzień' },
              ]}
            />
            <button type="submit" disabled={!title.trim()} className="inline-flex h-10 shrink-0 items-center gap-1 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50 dark:bg-blue-500 dark:text-neutral-950">
              <Plus size={16} /> {isToday ? 'Dodaj' : 'Zaplanuj'}
            </button>
          </div>
          {kind === 'RULE' && (
            <div className="w-full sm:basis-full">
              <input
                value={ruleText}
                onChange={(e) => setRuleText(e.target.value)}
                maxLength={80}
                placeholder="Jak często? np. co 3 dni, co drugi tydzień w środę, w dni robocze"
                aria-label="Reguła powtarzania"
                className={`h-10 w-full min-w-0 rounded-lg border bg-white px-3 text-sm outline-none focus:ring-1 dark:bg-neutral-800 ${ruleText && !rule ? 'border-amber-400 focus:ring-amber-400/30' : 'border-stone-200 focus:border-blue-500 focus:ring-blue-500/30 dark:border-white/10'}`}
              />
              <p className="mt-1 text-[11px] text-stone-500 dark:text-stone-400" aria-live="polite">
                {rule
                  ? `${describeRule(rule)} · najbliżej: ${nextDates(rule, day, day, 3).map((d) => dayShort(d)).join(', ')}`
                  : ruleText
                    ? 'Nie rozpoznano – spróbuj: „co 3 dni”, „co tydzień w poniedziałek”, „co 2 tygodnie we wtorek i piątek”, „w weekendy”'
                    : 'Start od wybranego dnia; zadanie pojawi się samo w kolejnych terminach'}
              </p>
            </div>
          )}
          {sub.ready && (
            <div className="w-full sm:basis-full">
              <SubtaskDraft key={formKey} value={newSubs} onChange={setNewSubs} />
            </div>
          )}
          <div className="w-full sm:basis-full">
            <PlanInput value={day} min={today} onChange={(v) => setDay(v)} label="Dzień zadania" />
          </div>
        </form>
      )}

      {loading ? (
        <div className="h-32 animate-pulse rounded-2xl bg-stone-100 dark:bg-white/[0.04]" />
      ) : (
        <div className="space-y-2">
        {list.length > 0 && <TaskGroupBar cats={cats} />}
        <div className="grid gap-3 sm:gap-4 lg:grid-cols-2">
          {groups.map((g) => (
            <Card key={g.key} title={`${g.title} (${g.items.filter((t) => doneSet.has(dayKey(t.id, day))).length}/${g.items.length})`} subtitle={g.hint} icon={g.icon} bodyClassName="p-2 sm:p-3">
              {g.items.length === 0 ? (
                <p className="px-2 py-4 text-center text-sm text-stone-500 dark:text-stone-400">{isToday ? (g.key === 'H' ? 'Dodaj nawyk „Codziennie” – np. zapisanie wydatków.' : 'Brak zadań na dziś.') : isFuture ? 'Brak zadań zaplanowanych na ten dzień.' : 'Brak zadań.'}</p>
              ) : (
                <GroupedTaskList
                  items={g.items}
                  cats={cats}
                  renderItem={(t) => {
                    const done = doneSet.has(dayKey(t.id, day));
                    const info = t.isRecurring ? habitStreakInfo(t, doneSet, day, rules, free) : { n: 0, gaps: 0, atRisk: false };
                    const streak = info.n;
                    const subs = hasSubtasks(t, day); // cykliczne: tylko podpunkty tego dnia
                    const pr = subs ? sub.progress(t) : null;
                    const open = !!sub.open[t.id];
                    return (
                      <li key={t.id} className="rounded-xl hover:bg-stone-50 dark:hover:bg-white/[0.03]">
                      <div className="group flex items-center gap-2 px-2 py-1.5">
                        <button type="button" role="checkbox" aria-checked={done} onClick={() => toggle(t)} disabled={isFuture} title={isFuture ? 'Odhaczysz w dniu zadania' : subs ? 'Zadanie zaliczy się po odhaczeniu wszystkich podpunktów' : undefined} className="flex min-w-0 flex-1 items-center gap-3 rounded-lg py-1 text-left disabled:cursor-default">
                          {subs ? <ProgressBox done={pr.done} total={pr.total} complete={done} /> : (<span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border-2 transition-colors ${done ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-stone-300 dark:border-white/25'}`}>
                            {done && <Check size={15} strokeWidth={3} />}
                          </span>)}
                          <span className={`min-w-0 flex-1 text-sm break-words ${done ? 'text-stone-400 line-through dark:text-stone-500' : 'font-medium'}`}>
                            {t.title}
                            {rules[t.id] && <span className="ml-1.5 text-[11px] font-normal text-blue-600 no-underline dark:text-blue-400">· {describeRule(rules[t.id])}</span>}
                          </span>
                          {streak > 1 && (
                            <span
                              className={`inline-flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[11px] font-semibold ${info.atRisk ? 'bg-amber-50 text-amber-700 dark:bg-amber-500/10 dark:text-amber-300' : 'bg-orange-50 text-orange-600 dark:bg-orange-500/10 dark:text-orange-400'}`}
                              title={info.atRisk ? `Seria ${streak} ${plDays(streak)} – wczoraj przerwa. Odhacz dziś, a seria trwa dalej (dwa dni przerwy z rzędu ją zerują).` : `Seria: ${streak} ${plDays(streak)}${info.gaps ? ` (z ${info.gaps} ${info.gaps === 1 ? 'dniem' : 'dniami'} przerwy)` : ' z rzędu'}`}
                              aria-label={info.atRisk ? `Seria ${streak}, zagrożona` : `Seria ${streak}`}
                            >
                              <Flame size={12} /> {streak}
                              {info.atRisk && <span className="ml-0.5 font-bold">!</span>}
                            </span>
                          )}
                        </button>
                        {subs ? (
                          <SubtaskBadge done={pr.done} total={pr.total} open={open} onClick={() => sub.toggleOpen(t.id)} />
                        ) : (
                          canEdit && sub.ready && (
                            <button type="button" onClick={() => sub.toggleOpen(t.id)} aria-label={`Podpunkty: ${t.title}`} title="Dodaj podpunkty" className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-stone-300 hover:bg-stone-100 hover:text-stone-600 sm:opacity-0 sm:group-hover:opacity-100 sm:focus:opacity-100 dark:text-stone-600 dark:hover:bg-white/5">
                              <ListChecks size={15} />
                            </button>
                          )
                        )}
                        {canEdit && (
                          <button
                            type="button"
                            onClick={() => remove(t)}
                            aria-label={`Usuń zadanie ${t.title}`}
                            title={t.isRecurring && t.day < day ? 'Zakończ nawyk (zostanie w historii)' : 'Usuń zadanie'}
                            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-stone-300 hover:bg-red-50 hover:text-red-600 sm:opacity-0 sm:group-hover:opacity-100 sm:focus:opacity-100 dark:text-stone-600 dark:hover:bg-red-500/10"
                          >
                            <Trash2 size={15} />
                          </button>
                        )}
                      </div>
                      {open && (subs || canEdit) && <SubtaskList task={withPeriodSubs(t, day)} week={day} subSet={sub.subSet} canToggle={!isFuture && day >= today} canEdit={canEdit && sub.ready} onToggle={(id) => sub.toggleSub(t, id)} onChange={(list) => sub.changeSubs(t, list)} />}
                      </li>
                    );
                  }}
                />
              )}
            </Card>
          ))}
        </div>
        </div>
      )}

      <ScheduledCard items={scheduled} onOpen={(p) => {
        setDay(p);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }} unitLabel="dni" />

      <TaskAccordion title="Historia dni" hint="Wykonanie zadań w ostatnich dniach – kliknij, aby zobaczyć szczegóły">
        {history.length === 0 ? (
          <p className="px-2 py-4 text-center text-sm text-stone-500 dark:text-stone-400">Historia pojawi się od jutra – po pierwszym dniu z zadaniami.</p>
        ) : (
          <ul className="space-y-1">
            {history.map((h) => (
              <li key={h.day}>
                <button
                  type="button"
                  onClick={() => {
                    setDay(h.day);
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  className={`flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left hover:bg-stone-50 dark:hover:bg-white/[0.03] ${h.day === day ? 'bg-blue-50/70 dark:bg-blue-500/10' : ''}`}
                >
                  <CalendarCheck2 size={16} className={`shrink-0 ${h.pct >= 1 ? 'text-emerald-500' : 'text-stone-400'}`} />
                  <span className="w-24 shrink-0 text-sm font-semibold sm:w-32">{dayShort(h.day)}</span>
                  <span className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-stone-100 dark:bg-white/[0.06]">
                    <span className={`block h-full rounded-full ${h.pct >= 1 ? 'bg-emerald-500' : 'bg-blue-600 dark:bg-blue-500'}`} style={{ width: `${h.pct * 100}%` }} />
                  </span>
                  <span className="w-20 shrink-0 text-right text-xs font-semibold tabular">
                    {h.done}/{h.total} · {pct(h.pct)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </TaskAccordion>
    </div>
  );
}
