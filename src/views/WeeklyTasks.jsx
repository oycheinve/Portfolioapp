import { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarCheck2, CalendarClock, Check, ChevronDown, ChevronLeft, ChevronRight, Flame, Gauge, ListChecks, Plus, RefreshCw, Repeat, Target, Trash2 } from 'lucide-react';
import { useApp } from '../state/AppContext.jsx';
import { MissingTablesError, hasSubtasks, mainEffect, subDoneSet, subKey, subProgress, archiveWeeks, cloudStore, localStore, logKey, makeTask, shiftWeek, tasksForWeek, weekId, weekLabel, weekNumber, weekProgress, weekStart } from '../lib/weeklyTasks.js';
import TaskAccordion from '../components/tasks/TaskAccordion.jsx';
import { ProgressBox, SubtaskBadge, SubtaskDraft, SubtaskList } from '../components/tasks/Subtasks.jsx';
import { mergeSubtasks, withPeriodSubs } from '../lib/subtasks.js';
import { GroupedTaskList, TaskGroupBar, useTaskCategories } from '../components/tasks/TaskGroups.jsx';
import ScheduledCard, { PlanInput } from '../components/tasks/ScheduledCard.jsx';
import { dayId, dayKey, streakRecords } from '../lib/dailyTasks.js';
import { Card, Segmented } from '../components/ui.jsx';
import DailyTasksPanel from '../components/tasks/DailyTasksPanel.jsx';
import MonthlyTasksPanel from '../components/tasks/MonthlyTasksPanel.jsx';
import { consistencyScore, loadAllTasks, moveTasks } from '../lib/taskStats.js';
import { CARRY, markCarry, overdueTasks } from '../lib/taskCarry.js';
import { FreeBanner, FreePeriodsCard, tagFreeTask, useFree } from '../components/tasks/FreePeriods.jsx';
import { PLANNER_PAUSED } from '../lib/features.js';
import { useOwner } from '../lib/owner.js';
import { freeForWeek, mondayOfWeekId } from '../lib/freePeriods.js';
import { TASKS_RELOAD_EVENT } from '../lib/owner.js';

const pct = (v) => `${Math.round(v * 100)}%`;

const TAB_KEY = 'wealth-app-tasks-tab';
const TABS = ['DAILY', 'WEEKLY', 'MONTHLY'];

// Zadania: wskaźnik konsekwencji na górze i przełącznik „Dzienne” / „Tygodniowe” / „Miesięczne” (wybór zapamiętany)
export default function TasksView() {
  const { cloud, actions } = useApp();
  const { isOwner } = useOwner();
  const userId = cloud?.enabled ? cloud.user?.id : null;
  const [tab, setTabState] = useState(() => {
    try {
      const v = localStorage.getItem(TAB_KEY);
      return TABS.includes(v) ? v : 'DAILY';
    } catch {
      return 'DAILY';
    }
  });
  const setTab = (v) => {
    setTabState(v);
    try {
      localStorage.setItem(TAB_KEY, v);
    } catch {
      // brak localStorage – wybór tylko do końca sesji
    }
  };
  // Dane wszystkich kategorii do wskaźnika; otwarty panel zgłasza swoje zmiany na bieżąco
  const [all, setAll] = useState(null);
  useEffect(() => {
    let alive = true;
    loadAllTasks(userId).then((d) => alive && setAll((prev) => ({ ...d, ...(prev || {}) })));
    return () => {
      alive = false;
    };
  }, [userId]);
  const report = useCallback((kind) => (data) => setAll((prev) => ({ ...(prev || {}), [kind]: data })), []);
  const onDaily = useMemo(() => report('daily'), [report]);
  const onWeekly = useMemo(() => report('weekly'), [report]);
  const onMonthly = useMemo(() => report('monthly'), [report]);

  // Zaległe zadania jednorazowe (dzienne, tygodniowe, miesięczne): po minięciu terminu – przerzucić na bieżący okres
  // albo zostawić; pytanie raz na okres (taskCarry.js)
  const [carryVer, setCarryVer] = useState(0);
  const [panelKey, setPanelKey] = useState(0); // ponowne wczytanie paneli po przeniesieniu
  const [moving, setMoving] = useState('');
  const overdue = useMemo(() => Object.fromEntries(CARRY_KINDS.map((k) => [k, all?.[k] ? overdueTasks(k, all[k]) : []])), [all, carryVer]);
  const closeCarry = (kind) => {
    markCarry(kind, CARRY[kind].current());
    setCarryVer((v) => v + 1);
  };
  const carryOver = async (kind) => {
    const items = overdue[kind];
    const to = CARRY[kind].current();
    const field = CARRY[kind].field;
    setMoving(kind);
    try {
      await moveTasks(kind, userId, items.map((t) => ({ id: t.id, from: t.from })), to); // z odhaczonymi podpunktami
      const ids = new Set(items.map((t) => t.id));
      setAll((prev) => ({ ...prev, [kind]: { ...prev[kind], tasks: prev[kind].tasks.map((t) => (ids.has(t.id) ? { ...t, [field]: to } : t)) } }));
      closeCarry(kind);
      setPanelKey((k) => k + 1);
      actions.notify(`Przeniesiono ${CARRY_TEXT[kind].to}: ${items.length} ${items.length === 1 ? 'zadanie' : items.length % 10 >= 2 && items.length % 10 <= 4 && (items.length % 100 < 12 || items.length % 100 > 14) ? 'zadania' : 'zadań'}`, 'success');
    } catch (e) {
      actions.notify(`Nie udało się przenieść zadań: ${e.message}`, 'error');
    } finally {
      setMoving('');
    }
  };

  return (
    <div className="space-y-3 sm:space-y-4">
      <ConsistencyCard data={all} />
      {CARRY_KINDS.map((k) => overdue[k].length > 0 && <CarryOverBanner key={k} kind={k} tasks={overdue[k]} busy={moving === k} onMove={() => carryOver(k)} onIgnore={() => closeCarry(k)} />)}
      <div className="flex justify-center">
        <Segmented
          value={tab}
          onChange={setTab}
          ariaLabel="Rodzaj zadań"
          options={[
            { value: 'DAILY', label: 'Dzienne' },
            { value: 'WEEKLY', label: 'Tygodniowe' },
            { value: 'MONTHLY', label: 'Miesięczne' },
          ]}
        />
      </div>
      {tab === 'DAILY' && <DailyTasksPanel key={`d${panelKey}`} onDataChange={onDaily} />}
      {tab === 'WEEKLY' && <WeeklyTasksPanel key={`w${panelKey}`} onDataChange={onWeekly} />}
      {tab === 'MONTHLY' && <MonthlyTasksPanel key={`m${panelKey}`} onDataChange={onMonthly} />}
      {/* Planer wstrzymany – ustawienie „Wolne” (dotąd w Planerze) tymczasowo tutaj, tylko właściciel */}
      {PLANNER_PAUSED && isOwner && <FreePeriodsCard />}
    </div>
  );
}

const CARRY_KINDS = ['daily', 'weekly', 'monthly'];
const CARRY_TEXT = {
  daily: { q: 'Masz niewykonane zadania jednorazowe z poprzednich dni. Czy chcesz przerzucić je na dziś?', btn: 'na dziś', to: 'na dziś' },
  weekly: { q: 'Masz niewykonane zadania jednorazowe z poprzedniego tygodnia. Czy chcesz przerzucić je do bieżącego tygodnia?', btn: 'zaległe', to: 'do bieżącego tygodnia' },
  monthly: { q: 'Masz niewykonane zadania jednorazowe z poprzedniego miesiąca. Czy chcesz przerzucić je do bieżącego miesiąca?', btn: 'zaległe', to: 'do bieżącego miesiąca' },
};

// Baner po minięciu terminu: zaległe zadania jednorazowe (dzień / tydzień / miesiąc) – przenieść albo zostawić
function CarryOverBanner({ kind = 'weekly', tasks, busy, onMove, onIgnore }) {
  const names = tasks.slice(0, 3).map((t) => t.title);
  return (
    <section role="alert" aria-label={`Zaległe zadania jednorazowe (${kind})`} className="min-w-0 rounded-2xl border border-amber-200 bg-amber-50/80 p-4 dark:border-amber-500/25 dark:bg-amber-500/[0.08]">
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">
          <CalendarClock size={18} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-amber-950 dark:text-amber-100">{CARRY_TEXT[kind].q}</p>
          <p className="mt-1 text-xs text-amber-800 dark:text-amber-200/80">
            {names.join(' · ')}
            {tasks.length > 3 ? ` · i ${tasks.length - 3} więcej` : ''}
          </p>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onIgnore} disabled={busy} className="inline-flex h-9 items-center rounded-lg px-3 text-sm font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50 dark:text-amber-200 dark:hover:bg-amber-500/10">
          Ignoruj / Zostaw
        </button>
        <button type="button" onClick={onMove} disabled={busy} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 text-sm font-semibold text-neutral-950 hover:bg-amber-400 disabled:opacity-60">
          {busy ? <RefreshCw size={15} className="animate-spin" /> : <ChevronRight size={15} />} Przerzuć {CARRY_TEXT[kind].btn} ({tasks.length})
        </button>
      </div>
    </section>
  );
}

const scoreTone = (p) => (p === null ? 'text-stone-400' : p >= 0.8 ? 'text-emerald-600 dark:text-emerald-400' : p >= 0.5 ? 'text-amber-600 dark:text-amber-400' : 'text-red-600 dark:text-red-400');
const ringTone = (p) => (p === null ? '#a8a29e' : p >= 0.8 ? '#10b981' : p >= 0.5 ? '#f59e0b' : '#ef4444');
const fmtPct = (p) => (p === null ? '—' : pct(p));
// Akcenty okresów: dzień – błękit, tydzień – fiolet, miesiąc – bursztyn
const KINDS = [
  { key: 'daily', label: 'Dziś', dot: 'bg-sky-400', bar: 'from-sky-500 to-sky-300', text: 'text-sky-600 dark:text-sky-300' },
  { key: 'weekly', label: 'Ten tydzień', dot: 'bg-violet-400', bar: 'from-violet-500 to-violet-300', text: 'text-violet-600 dark:text-violet-300' },
  { key: 'monthly', label: 'Ten miesiąc', dot: 'bg-amber-400', bar: 'from-amber-500 to-amber-300', text: 'text-amber-600 dark:text-amber-300' },
];

// Pierścień postępu (SVG) z wynikiem w środku; kolor wg skuteczności (≥80% zielony, ≥50% bursztyn, niżej czerwony)
function ScoreRing({ value, loading }) {
  const r = 34;
  const c = 2 * Math.PI * r;
  return (
    <div className="relative h-12 w-12 shrink-0">
      <svg viewBox="0 0 80 80" className="h-full w-full -rotate-90" aria-hidden="true">
        <circle cx="40" cy="40" r={r} fill="none" strokeWidth="8" className="stroke-stone-100 dark:stroke-white/[0.07]" />
        {value !== null && <circle cx="40" cy="40" r={r} fill="none" strokeWidth="8" strokeLinecap="round" stroke={ringTone(value)} strokeDasharray={c} strokeDashoffset={c * (1 - Math.min(1, value))} className="transition-[stroke-dashoffset] duration-700 ease-out" />}
      </svg>
      <span className={`absolute inset-0 flex items-center justify-center text-[11px] font-bold tabular ${scoreTone(value)}`}>{loading ? '…' : fmtPct(value)}</span>
    </div>
  );
}

// Wskaźnik konsekwencji (kompaktowy pasek): wykonane / wymagane do tej pory w bieżących okresach (dziś, ten tydzień,
// ten miesiąc) oraz skuteczność w okresach zakończonych w ostatnich 30 dniach
// Rekordy serii zadań dziennych: najdłuższa seria (zadanie) w jednej linii, po rozwinięciu – lista zadań
// (rekord, bieżąca seria) i najdłuższa seria dni ze wszystkimi zadaniami odhaczonymi
const plDni = (n) => (n === 1 ? 'dzień' : 'dni');
function StreakRecords({ daily }) {
  const [open, setOpen] = useState(false);
  const rec = useMemo(() => {
    if (!daily?.tasks?.length) return null;
    const done = new Set((daily.logs || []).map((l) => dayKey(l.taskId, l.day)));
    return streakRecords(daily.tasks, done, dayId(new Date()));
  }, [daily]);
  if (!rec || (!rec.tasks.length && rec.perfect.best < 2)) return null;
  const top = rec.tasks[0];
  return (
    <div className="mt-1 text-[11px]">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex w-full min-w-0 items-center gap-1 text-left text-stone-600 hover:text-stone-900 dark:text-stone-300 dark:hover:text-white">
        <Flame size={12} className="shrink-0 text-orange-500" />
        <span className="min-w-0 flex-1 truncate">
          Rekord serii: {top ? <><strong className="tabular">{top.best} {plDni(top.best)}</strong> · {top.title}</> : <strong className="tabular">{rec.perfect.best} dni na 100%</strong>}
        </span>
        <ChevronDown size={14} className={`shrink-0 text-stone-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <ul className="mt-1 space-y-0.5 border-t border-stone-100 pt-1 dark:border-white/5" aria-label="Rekordy serii zadań dziennych">
          {rec.perfect.best >= 2 && (
            <li className="flex items-baseline gap-2">
              <span className="min-w-0 flex-1 truncate font-medium" title="Dni ze wszystkimi zadaniami dziennymi odhaczonymi">Dni na 100%</span>
              <span className="shrink-0 tabular text-stone-500 dark:text-stone-400">teraz {rec.perfect.current}</span>
              <span className="w-14 shrink-0 text-right font-semibold tabular">{rec.perfect.best} {plDni(rec.perfect.best)}</span>
            </li>
          )}
          {rec.tasks.slice(0, 8).map((t) => (
            <li key={t.id} className={`flex items-baseline gap-2 ${t.active ? '' : 'text-stone-400 dark:text-stone-500'}`} title={`Rekord ${t.best} ${plDni(t.best)} – zakończony ${t.bestEnd.split('-').reverse().join('.')}${t.active ? '' : ' · zadanie zarchiwizowane'}`}>
              <span className="min-w-0 flex-1 truncate">{t.title}</span>
              {t.active && <span className={`shrink-0 tabular ${t.current > 0 && t.current === t.best ? 'font-semibold text-orange-600 dark:text-orange-400' : 'text-stone-500 dark:text-stone-400'}`}>teraz {t.current}</span>}
              <span className="w-14 shrink-0 text-right font-semibold tabular">{t.best} {plDni(t.best)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ConsistencyCard({ data }) {
  const score = useMemo(() => (data ? consistencyScore(data) : null), [data]);
  const main = score?.current.pct ?? null;
  return (
    <section className="flex min-w-0 items-center gap-3 rounded-2xl border border-stone-200 bg-white px-3 py-2 shadow-sm dark:border-white/10 dark:bg-neutral-900" aria-label="Konsekwencja">
      <ScoreRing value={main} loading={!score} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2 text-xs">
          <span className="inline-flex min-w-0 items-center gap-1 truncate font-semibold text-stone-700 dark:text-stone-200">
            <Gauge size={12} className="shrink-0" /> Konsekwencja
            <span className="truncate font-normal text-stone-500 tabular dark:text-stone-400">· {score ? (score.current.total ? `${score.current.done}/${score.current.total}` : 'brak zadań') : '…'}</span>
          </span>
          {score && (
            <span className="shrink-0 text-[11px] text-stone-500 dark:text-stone-400" title="Zakończone dni, tygodnie i miesiące z ostatnich 30 dni">
              30 dni <span className={`font-semibold tabular ${scoreTone(score.rolling.pct)}`}>{fmtPct(score.rolling.pct)}</span>
            </span>
          )}
        </div>
        <StreakRecords daily={data?.daily} />
        <div className="mt-1.5 grid grid-cols-3 gap-2">
          {KINDS.map((k) => {
            const v = score?.current.byKind[k.key];
            return (
              <div key={k.key} className="min-w-0" title={v?.total ? `${k.label}: ${v.done}/${v.total}` : k.label}>
                <div className="flex items-baseline justify-between gap-1 text-[10px] leading-tight">
                  <span className="truncate text-stone-500 dark:text-stone-400">{k.label}</span>
                  <span className={`shrink-0 font-semibold tabular ${v?.total ? k.text : 'text-stone-400 dark:text-stone-500'}`}>{v?.total ? fmtPct(v.pct) : '—'}</span>
                </div>
                <div className="mt-0.5 h-1 overflow-hidden rounded-full bg-stone-100 dark:bg-white/[0.06]">
                  <div className={`h-full rounded-full bg-gradient-to-r transition-all duration-500 ${k.bar}`} style={{ width: `${(v?.pct || 0) * 100}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

// Zadania tygodniowe / nawyki: bieżący tydzień z postępem, zadania cykliczne (co tydzień) i jednorazowe,
// archiwum minionych tygodni. Po zalogowaniu – tabele Supabase, w trybie lokalnym – localStorage.
function WeeklyTasksPanel({ onDataChange }) {
  const { cloud, actions } = useApp();
  const userId = cloud?.enabled ? cloud.user?.id : null;
  const current = weekId();
  const [week, setWeek] = useState(current);
  const [missingTables, setMissingTables] = useState(false);
  const store = useMemo(() => (userId && !missingTables ? cloudStore(userId) : localStore), [userId, missingTables]);
  const [data, setData] = useState({ tasks: [], logs: [] });
  const [loading, setLoading] = useState(true);
  const [title, setTitle] = useState('');
  const [recurring, setRecurring] = useState('RECURRING');
  const [newSubs, setNewSubs] = useState([]); // podpunkty nowego zadania
  const [formKey, setFormKey] = useState(0);
  const [openSubs, setOpenSubs] = useState({}); // rozwinięte listy podpunktów

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await store.load());
    } catch (e) {
      if (e instanceof MissingTablesError) setMissingTables(true);
      else actions.notify(`Zadania: ${e.message}`, 'error');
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

  const doneSet = useMemo(() => new Set(data.logs.map((l) => logKey(l.taskId, l.weekId))), [data.logs]);
  const subSet = useMemo(() => subDoneSet(data.subLogs || []), [data.subLogs]);
  const subsReady = data.subtasksReady !== false; // bez SQL podpunktów (po zalogowaniu) – zadania jak dotąd
  const free = useFree();
  const freeWeek = useMemo(() => (free.periods.length ? freeForWeek(mondayOfWeekId(week), free) : null), [free, week]);
  const list = useMemo(() => tasksForWeek(data.tasks, week, free), [data.tasks, week, free]);
  // Kategorie (BETA): automatyczne grupowanie w sekcje (Dom, Praca, Finanse…) – pamięć, słownik, AI w tle
  const cats = useTaskCategories(list.map((t) => t.title));
  const progress = weekProgress(data.tasks, doneSet, week);
  const archive = useMemo(() => archiveWeeks(data.tasks, doneSet, current), [data.tasks, doneSet, current]);
  const isCurrent = week === current;
  const isPast = week < current;
  const isFuture = week > current; // zaplanowany tydzień: dodawanie i usuwanie, odhaczanie dopiero w tym tygodniu
  const canEdit = !isPast;
  const scheduled = useMemo(
    () =>
      data.tasks
        .filter((t) => t.weekId > current && (!t.archivedWeek || t.archivedWeek > t.weekId))
        .sort((a, b) => a.weekId.localeCompare(b.weekId) || a.title.localeCompare(b.title, 'pl'))
        .map((t) => ({ id: t.id, title: t.title, isRecurring: t.isRecurring, period: t.weekId, label: `Tydz. ${weekNumber(t.weekId)} · ${weekLabel(t.weekId).split(' – ')[0]}` })),
    [data.tasks, current],
  );

  // Wynik dla zadania głównego (twarda zasada: wykonane ⇔ wszystkie podpunkty odhaczone) – zapis wiersza wykonania
  const mainPatch = (d, task, effect) =>
    effect === 'done' ? [...d.logs.filter((l) => !(l.taskId === task.id && l.weekId === week)), { taskId: task.id, weekId: week, doneAt: new Date().toISOString() }] : effect === 'undone' ? d.logs.filter((l) => !(l.taskId === task.id && l.weekId === week)) : d.logs;
  const toggleSub = (task, subId) => {
    const done = !subSet.has(subKey(task.id, week, subId));
    const subLogs = done ? [...(data.subLogs || []), { taskId: task.id, weekId: week, subtaskId: subId, doneAt: new Date().toISOString() }] : (data.subLogs || []).filter((l) => !(l.taskId === task.id && l.weekId === week && l.subtaskId === subId));
    const effect = mainEffect(task, subDoneSet(subLogs), week, doneSet.has(logKey(task.id, week)));
    run(
      (d) => ({ ...d, subLogs, logs: mainPatch(d, task, effect) }),
      async () => {
        await store.setSubDone(task.id, week, subId, done);
        if (effect) await store.setDone(task.id, week, effect === 'done');
      },
    );
    if (effect === 'done') actions.notify(`Zadanie „${task.title}” wykonane – wszystkie podpunkty odhaczone`, 'success');
  };
  // Edycja podpunktów: nowy podpunkt w ukończonym zadaniu cofa wykonanie; usunięcie ostatniego brakującego – zalicza
  const changeSubs = (task, list) => {
    // list – podpunkty tego tygodnia; cykliczne: podpunkty innych tygodni zostają w archiwum
    const next = { ...task, subtasks: mergeSubtasks(task, week, list) };
    const effect = list.length && !isPast ? mainEffect(next, subSet, week, doneSet.has(logKey(task.id, week))) : null;
    run(
      (d) => ({ ...d, tasks: d.tasks.map((t) => (t.id === task.id ? next : t)), logs: mainPatch(d, task, effect) }),
      async () => {
        await store.setSubtasks(task.id, next.subtasks);
        if (effect && !isFuture) await store.setDone(task.id, week, effect === 'done');
      },
    );
  };
  const toggle = (task) => {
    // Zadanie z podpunktami: bez „przeskoczenia” całości – checkbox rozwija / zwija listę podpunktów
    if (hasSubtasks(task, week)) {
      const pr = subProgress(task, subSet, week);
      if (pr.complete && !doneSet.has(logKey(task.id, week)) && !isFuture) return run((d) => ({ ...d, logs: mainPatch(d, task, 'done') }), () => store.setDone(task.id, week, true));
      setOpenSubs((o) => ({ ...o, [task.id]: !o[task.id] }));
      return undefined;
    }
    const done = !doneSet.has(logKey(task.id, week));
    run(
      (d) => ({ ...d, logs: done ? [...d.logs, { taskId: task.id, weekId: week, doneAt: new Date().toISOString() }] : d.logs.filter((l) => !(l.taskId === task.id && l.weekId === week)) }),
      () => store.setDone(task.id, week, done),
    );
    return undefined;
  };
  const add = (e) => {
    e.preventDefault();
    if (!title.trim()) return;
    const task = makeTask({ title, isRecurring: recurring === 'RECURRING', week, subtasks: subsReady ? newSubs.map((x) => ({ ...x, p: week })) : [] });
    tagFreeTask(task.id, freeWeek); // tydzień wolny – zadanie tylko na ten okres
    setTitle('');
    setNewSubs([]);
    setFormKey((k) => k + 1);
    run((d) => ({ ...d, tasks: [...d.tasks, task] }), () => store.addTask(task));
  };
  // Usunięcie: zadanie cykliczne z historią w minionych tygodniach jest archiwizowane (znika od tego tygodnia,
  // zostaje w archiwum); zadanie nowe lub jednorazowe – usuwane razem z wpisami wykonania
  const remove = (task) => {
    if (task.isRecurring && task.weekId < week) {
      run((d) => ({ ...d, tasks: d.tasks.map((t) => (t.id === task.id ? { ...t, archivedWeek: week } : t)) }), () => store.archiveTask(task.id, week));
    } else {
      if (!window.confirm(`Usunąć zadanie „${task.title}”?`)) return;
      run((d) => ({ ...d, tasks: d.tasks.filter((t) => t.id !== task.id), logs: d.logs.filter((l) => l.taskId !== task.id), subLogs: (d.subLogs || []).filter((l) => l.taskId !== task.id) }), () => store.deleteTask(task.id));
    }
  };

  const groups = [
    { key: 'R', title: 'Cykliczne', hint: 'wracają co tydzień', icon: Repeat, items: list.filter((t) => t.isRecurring) },
    { key: 'O', title: 'Jednorazowe', hint: 'tylko w tym tygodniu', icon: Target, items: list.filter((t) => !t.isRecurring) },
  ];
  const navBtn = 'inline-flex h-9 w-9 items-center justify-center rounded-lg text-stone-500 hover:bg-stone-100 disabled:opacity-40 dark:text-stone-400 dark:hover:bg-white/5';

  return (
    <div className="space-y-3 sm:space-y-4">
      {missingTables && (
        <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          W bazie Supabase brakuje tabel zadań – uruchom raz skrypt <code className="font-mono text-xs">supabase/weekly_tasks.sql</code> (SQL Editor → Run). Do tego czasu zadania zapisują się tylko w tej przeglądarce.
        </p>
      )}
      <FreeBanner period={freeWeek} what="wolny tydzień: zwykłe zadania tygodniowe nie obowiązują, dodaj własne na ten czas" />

      <section className="min-w-0 rounded-2xl border border-stone-200 bg-white p-4 shadow-sm sm:p-5 dark:border-white/10 dark:bg-neutral-900">
        <div className="flex items-center gap-2">
          <button type="button" className={navBtn} onClick={() => setWeek(shiftWeek(week, -1))} aria-label="Poprzedni tydzień">
            <ChevronLeft size={18} />
          </button>
          <div className="min-w-0 flex-1 text-center">
            <h2 className="text-base font-semibold">
              Tydzień {weekNumber(week)} {isCurrent ? <span className="text-blue-600 dark:text-blue-400">· bieżący</span> : isPast ? <span className="text-stone-400">· archiwum</span> : <span className="text-violet-600 dark:text-violet-400">· zaplanowany</span>}
            </h2>
            <p className="text-xs text-stone-500 tabular dark:text-stone-400">{weekLabel(week)}</p>
          </div>
          <button type="button" className={navBtn} onClick={() => setWeek(shiftWeek(week, 1))} aria-label="Następny tydzień">
            <ChevronRight size={18} />
          </button>
        </div>
        <div className="mt-4 flex items-center gap-3">
          <div className="h-3 flex-1 overflow-hidden rounded-full bg-stone-100 dark:bg-white/[0.06]" role="progressbar" aria-label="Postęp tygodnia" aria-valuenow={Math.round(progress.pct * 100)} aria-valuemin={0} aria-valuemax={100}>
            <div className={`h-full rounded-full transition-all ${progress.pct >= 1 ? 'bg-emerald-500' : 'bg-blue-600 dark:bg-blue-500'}`} style={{ width: `${progress.pct * 100}%` }} />
          </div>
          <span className="shrink-0 text-sm font-semibold tabular">
            {progress.done} / {progress.total} · {pct(progress.pct)}
          </span>
        </div>
        {!isCurrent && (
          <div className="mt-2 flex justify-end text-[11px]">
            <button type="button" onClick={() => setWeek(current)} className="font-semibold text-blue-600 hover:underline dark:text-blue-400">
              Wróć do bieżącego tygodnia
            </button>
          </div>
        )}
      </section>

      {canEdit && (
        <form onSubmit={add} className="flex flex-col gap-2 rounded-2xl border border-stone-200 bg-white p-3 shadow-sm sm:flex-row sm:flex-wrap sm:items-center dark:border-white/10 dark:bg-neutral-900" aria-label="Nowe zadanie">
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={120}
            placeholder="Nowe zadanie, np. Przegląd budżetu, Dopłata do IKE"
            aria-label="Nazwa zadania"
            className="h-10 w-full min-w-0 shrink-0 rounded-lg border border-stone-200 bg-white px-3 text-sm outline-none sm:w-auto sm:flex-1 focus:border-blue-500 focus:ring-1 focus:ring-blue-500/30 dark:border-white/10 dark:bg-neutral-800"
          />
          <div className="flex items-center justify-between gap-2">
            <Segmented
              size="sm"
              value={recurring}
              onChange={setRecurring}
              ariaLabel="Rodzaj zadania"
              options={[
                { value: 'RECURRING', label: isCurrent ? 'Co tydzień' : 'Co tydzień od tego' },
                { value: 'ONCE', label: 'Jednorazowe' },
              ]}
            />
            <button type="submit" disabled={!title.trim()} className="inline-flex h-10 shrink-0 items-center gap-1 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50 dark:bg-blue-500 dark:text-neutral-950">
              <Plus size={16} /> {isCurrent ? 'Dodaj' : 'Zaplanuj'}
            </button>
          </div>
          {subsReady && (
            <div className="w-full sm:basis-full">
              <SubtaskDraft key={formKey} value={newSubs} onChange={setNewSubs} />
            </div>
          )}
          <div className="w-full sm:basis-full">
            <PlanInput value={dayId(weekStart(week))} min={dayId(weekStart(current))} onChange={(v) => setWeek(weekId(new Date(`${v}T12:00:00`)))} label="Tydzień zadania (dowolny dzień tygodnia)" />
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
            <Card key={g.key} title={`${g.title} (${g.items.filter((t) => doneSet.has(logKey(t.id, week))).length}/${g.items.length})`} subtitle={g.hint} icon={g.icon} bodyClassName="p-2 sm:p-3">
              {g.items.length === 0 ? (
                <p className="px-2 py-4 text-center text-sm text-stone-500 dark:text-stone-400">{isCurrent ? (g.key === 'R' ? 'Dodaj zadanie „Co tydzień” – np. nawyk lub stały przegląd.' : 'Brak zadań jednorazowych w tym tygodniu.') : isFuture ? 'Brak zadań zaplanowanych na ten tydzień.' : 'Brak zadań.'}</p>
              ) : (
                <GroupedTaskList
                  items={g.items}
                  cats={cats}
                  renderItem={(t) => {
                    const done = doneSet.has(logKey(t.id, week));
                    const subs = hasSubtasks(t, week); // cykliczne: tylko podpunkty tego tygodnia
                    const pr = subs ? subProgress(t, subSet, week) : null;
                    const open = !!openSubs[t.id];
                    return (
                      <li key={t.id} className="rounded-xl hover:bg-stone-50 dark:hover:bg-white/[0.03]">
                      <div className="group flex items-center gap-2 px-2 py-1.5">
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={done}
                          onClick={() => toggle(t)}
                          disabled={isFuture}
                          title={isFuture ? 'Odhaczysz w tym tygodniu' : subs ? 'Zadanie zaliczy się po odhaczeniu wszystkich podpunktów' : undefined}
                          className="flex min-w-0 flex-1 items-center gap-3 rounded-lg py-1 text-left disabled:cursor-default"
                        >
                          {subs ? <ProgressBox done={pr.done} total={pr.total} complete={done} /> : <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border-2 transition-colors ${done ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-stone-300 dark:border-white/25'}`}>
                            {done && <Check size={15} strokeWidth={3} />}
                          </span>}
                          <span className={`min-w-0 flex-1 text-sm break-words ${done ? 'text-stone-400 line-through dark:text-stone-500' : 'font-medium'}`}>{t.title}</span>
                          {t.isRecurring && <Repeat size={13} className="shrink-0 text-stone-300 dark:text-stone-600" aria-label="cykliczne" />}
                        </button>
                        {subs ? (
                          <SubtaskBadge done={pr.done} total={pr.total} open={open} onClick={() => setOpenSubs((o) => ({ ...o, [t.id]: !open }))} />
                        ) : (
                          canEdit && subsReady && (
                            <button type="button" onClick={() => setOpenSubs((o) => ({ ...o, [t.id]: !open }))} aria-label={`Podpunkty: ${t.title}`} title="Dodaj podpunkty" className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-stone-300 hover:bg-stone-100 hover:text-stone-600 sm:opacity-0 sm:group-hover:opacity-100 sm:focus:opacity-100 dark:text-stone-600 dark:hover:bg-white/5">
                              <ListChecks size={15} />
                            </button>
                          )
                        )}
                        {canEdit && (
                          <button
                            type="button"
                            onClick={() => remove(t)}
                            aria-label={`Usuń zadanie ${t.title}`}
                            title={t.isRecurring && t.weekId < week ? 'Zakończ zadanie (zostanie w archiwum)' : 'Usuń zadanie'}
                            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-stone-300 hover:bg-red-50 hover:text-red-600 sm:opacity-0 sm:group-hover:opacity-100 sm:focus:opacity-100 dark:text-stone-600 dark:hover:bg-red-500/10"
                          >
                            <Trash2 size={15} />
                          </button>
                        )}
                      </div>
                      {open && (subs || canEdit) && <SubtaskList task={withPeriodSubs(t, week)} week={week} subSet={subSet} canToggle={!isFuture && !isPast} canEdit={canEdit && subsReady} onToggle={(id) => toggleSub(t, id)} onChange={(list) => changeSubs(t, list)} />}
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
        setWeek(p);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }} unitLabel="tygodnie" />

      <TaskAccordion title="Archiwum tygodni" count={archive.length || null} hint="Wykonanie zadań w minionych tygodniach – kliknij, aby zobaczyć szczegóły">
        {archive.length === 0 ? (
          <p className="px-2 py-4 text-center text-sm text-stone-500 dark:text-stone-400">Archiwum pojawi się po zakończeniu pierwszego tygodnia z zadaniami.</p>
        ) : (
          <ul className="space-y-1">
            {archive.map((a) => (
              <li key={a.week}>
                <button
                  type="button"
                  onClick={() => {
                    setWeek(a.week);
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  className={`flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left hover:bg-stone-50 dark:hover:bg-white/[0.03] ${a.week === week ? 'bg-blue-50/70 dark:bg-blue-500/10' : ''}`}
                >
                  <CalendarCheck2 size={16} className={`shrink-0 ${a.pct >= 1 ? 'text-emerald-500' : 'text-stone-400'}`} />
                  <span className="w-28 shrink-0 text-sm sm:w-40">
                    <span className="font-semibold">Tydz. {weekNumber(a.week)}</span>
                    <span className="block text-[11px] text-stone-500 tabular dark:text-stone-400">{weekLabel(a.week)}</span>
                  </span>
                  <span className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-stone-100 dark:bg-white/[0.06]">
                    <span className={`block h-full rounded-full ${a.pct >= 1 ? 'bg-emerald-500' : 'bg-blue-600 dark:bg-blue-500'}`} style={{ width: `${a.pct * 100}%` }} />
                  </span>
                  <span className="w-20 shrink-0 text-right text-xs font-semibold tabular">
                    {a.done}/{a.total} · {pct(a.pct)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </TaskAccordion>
      <p className="flex items-center justify-center gap-1.5 text-[11px] text-stone-400">
        <ListChecks size={12} /> Zadania nie wpływają na wyliczenia portfela ani budżetu.
      </p>
    </div>
  );
}
