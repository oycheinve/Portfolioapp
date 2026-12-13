// Zadania dzienne / codzienne nawyki: dni kalendarzowe ('RRRR-MM-DD', czas lokalny), widoczność zadań w dniu, postęp,
// historia dni i seria (dni z rzędu) nawyku. Zapis – Supabase (daily_tasks / daily_task_logs, supabase/daily_tasks.sql)
// po zalogowaniu, a w trybie lokalnym (albo gdy tabel jeszcze nie utworzono) localStorage `wealth-app-daily-tasks-v1`.
// Osobne tabele i klucz – zadania tygodniowe (weeklyTasks.js) i portfel pozostają bez zmian.
import { getClient } from './cloud.js';
import { cloudSetSubDone, cloudSetSubtasks, cloudSubtaskExtras, hasSubtasks, normSubtasks, toggleSubLog } from './subtasks.js';
import { MissingTablesError } from './weeklyTasks.js';

import { isScheduled, prevScheduled, readRules } from './taskRules.js';
import { freeOnDay, readFree, visibleIn } from './freePeriods.js';

export const DAILY_LOCAL_KEY = 'wealth-app-daily-tasks-v1';

// ── Dni ──
export function dayId(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
const parseDay = (id) => {
  const [y, m, d] = id.split('-').map(Number);
  return new Date(y, m - 1, d);
};
export function shiftDay(id, delta) {
  const d = parseDay(id);
  d.setDate(d.getDate() + delta);
  return dayId(d);
}
const WEEKDAYS = ['niedziela', 'poniedziałek', 'wtorek', 'środa', 'czwartek', 'piątek', 'sobota'];
const MONTHS = ['stycznia', 'lutego', 'marca', 'kwietnia', 'maja', 'czerwca', 'lipca', 'sierpnia', 'września', 'października', 'listopada', 'grudnia'];
export function dayLabel(id) {
  const d = parseDay(id);
  return `${WEEKDAYS[d.getDay()]}, ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}
export function dayShort(id) {
  const d = parseDay(id);
  return `${WEEKDAYS[d.getDay()].slice(0, 3)}. ${d.getDate()}.${String(d.getMonth() + 1).padStart(2, '0')}`;
}

// ── Widoczność, postęp, historia ──
// Nawyki: od dnia dodania do dnia zakończenia (wyłącznie); zadania jednodniowe: tylko w swoim dniu
// rules – reguły cykliczności (taskRules.js; domyślnie z ustawień): zadanie z regułą tylko w zaplanowane dni
// Tryb „Wolne”: dzień wolny ze wstrzymanymi nawykami ('pause') – tylko zadania okresu; 'keep' – zwykłe też
export function tasksForDay(tasks, day, rules = readRules(), free = readFree()) {
  const period = free.periods.length ? freeOnDay(day, free) : null;
  return tasks
    .filter((t) => (t.isRecurring ? t.day <= day && (!t.archivedDay || day < t.archivedDay) && isScheduled(rules[t.id], t.day, day) : t.day === day))
    .filter((t) => visibleIn(t.id, period, free, { keepRegular: period?.daily === 'keep' }))
    .sort((a, b) => Number(b.isRecurring) - Number(a.isRecurring) || a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt));
}

export const dayKey = (taskId, day) => `${taskId}|${day}`;

export function dayProgress(tasks, doneSet, day, rules = readRules(), free = readFree()) {
  const list = tasksForDay(tasks, day, rules, free);
  const done = list.filter((t) => doneSet.has(dayKey(t.id, day))).length;
  return { total: list.length, done, pct: list.length ? done / list.length : 0 };
}

// Historia: minione dni z zadaniami (najnowsze najpierw, najwyżej `limit`)
export function historyDays(tasks, doneSet, today, limit = 14, rules = readRules()) {
  if (!tasks.length) return [];
  const first = tasks.reduce((m, t) => (t.day < m ? t.day : m), today);
  const out = [];
  for (let d = shiftDay(today, -1); d >= first && out.length < limit; d = shiftDay(d, -1)) {
    const p = dayProgress(tasks, doneSet, d, rules);
    if (p.total) out.push({ day: d, ...p });
  }
  return out;
}

// Seria z tolerancją jednej przerwy (dni albo miesiące): idąc wstecz od wskazanego okresu (bieżący jeszcze
// nieodhaczony nie przerywa serii), pojedynczy pominięty okres nie zeruje serii (nie jest doliczany), dwa pominięte
// z rzędu – koniec serii. atRisk – ostatni miniony okres pominięty, a bieżący jeszcze nieodhaczony (ostrzeżenie „!”);
// gaps – liczba pominiętych okresów wewnątrz serii. isDone(p), prev(p), first – pierwszy okres zadania.
export function graceStreak(isDone, start, prev, first) {
  let p = isDone(start) ? start : prev(start);
  const currentDone = isDone(start);
  let n = 0;
  let gaps = 0;
  let miss = 0;
  let firstMissed = null;
  while (p >= first) {
    if (isDone(p)) {
      n += 1;
      gaps += miss;
      miss = 0;
    } else {
      if (n === 0 && firstMissed === null) firstMissed = p;
      miss += 1;
      if (miss >= 2) break;
    }
    p = prev(p);
  }
  // Przerwa tuż przed bieżącym okresem (pominięty wczoraj / poprzedni miesiąc, dziś jeszcze nic) – seria zagrożona
  const atRisk = !currentDone && n > 0 && firstMissed !== null && firstMissed === prev(start);
  return { n, gaps, atRisk };
}

// Seria nawyku (dni): liczba wykonanych dni w serii; jeden pominięty dzień nie zeruje serii
// Zadanie z regułą (np. co 3 dni): seria liczona tylko po zaplanowanych dniach
// Dni wolne ze wstrzymanymi nawykami (tryb „Wolne”) są pomijane – ani nie przerywają serii, ani jej nie wydłużają
export function habitStreakInfo(task, doneSet, day, rules = readRules(), free = readFree()) {
  const rule = rules[task.id];
  const skip = (d) => !free.tasks?.[task.id] && freeOnDay(d, free)?.daily === 'pause';
  const step = rule ? (d) => prevScheduled(rule, task.day, d) : (d) => shiftDay(d, -1);
  const prev = (d) => {
    let p = step(d);
    for (let i = 0; i < 400 && p >= task.day && skip(p); i += 1) p = step(p);
    return p;
  };
  let start = !rule || isScheduled(rule, task.day, day) ? day : step(day);
  if (skip(start)) start = prev(start);
  return graceStreak((d) => doneSet.has(dayKey(task.id, d)), start, prev, task.day);
}
export function habitStreak(task, doneSet, day) {
  return habitStreakInfo(task, doneSet, day).n;
}

// Rekordy serii zadań dziennych (te same zasady co bieżąca seria: jeden pominięty zaplanowany dzień nie zeruje serii,
// dwa z rzędu – koniec; dzisiejszy, jeszcze nieodhaczony dzień nie przerywa). Zadania zarchiwizowane – do dnia archiwizacji.
//   tasks: [{ id, title, best, bestEnd, current, active }] (tylko cykliczne z serią ≥ 2, najdłuższe najpierw);
//   perfect: najdłuższa / bieżąca seria dni ze wszystkimi zadaniami odhaczonymi (dni bez zadań pomijane, bez tolerancji)
export function streakRecords(tasks, doneSet, today, rules = readRules(), free = readFree()) {
  const out = [];
  for (const t of tasks || []) {
    if (!t.isRecurring || !t.day) continue;
    const rule = rules[t.id];
    const end = t.archivedDay && t.archivedDay <= today ? shiftDay(t.archivedDay, -1) : today;
    let n = 0;
    let miss = 0;
    let best = 0;
    let bestEnd = '';
    for (let d = t.day; d <= end; d = shiftDay(d, 1)) {
      if (!isScheduled(rule, t.day, d)) continue;
      if (!free.tasks?.[t.id] && freeOnDay(d, free)?.daily === 'pause') continue; // dzień wolny – nawyk wstrzymany
      if (doneSet.has(dayKey(t.id, d))) {
        n += 1;
        miss = 0;
        if (n >= best) {
          best = n;
          bestEnd = d;
        }
      } else if (d !== today) {
        miss += 1;
        if (miss >= 2) {
          n = 0;
          miss = 0;
        }
      }
    }
    if (best >= 2) out.push({ id: t.id, title: t.title, best, bestEnd, current: n, active: !t.archivedDay || t.archivedDay > today });
  }
  out.sort((a, b) => b.best - a.best || b.current - a.current);
  // Dni „na 100%”
  const first = (tasks || []).reduce((m, t) => (t.day && t.day < m ? t.day : m), today);
  let run = 0;
  let bestRun = 0;
  for (let d = first; d <= today; d = shiftDay(d, 1)) {
    const p = dayProgress(tasks, doneSet, d, rules, free);
    if (!p.total) continue;
    if (p.done === p.total) bestRun = Math.max(bestRun, (run += 1));
    else if (d !== today) run = 0;
  }
  return { tasks: out, perfect: { best: bestRun, current: run } };
}

const newId = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`);

export function makeDailyTask({ title, isRecurring, day, subtasks = [] }) {
  return { id: newId(), title: String(title).trim().slice(0, 120), isRecurring: !!isRecurring, day, archivedDay: null, sortOrder: Date.now() % 2147483647, createdAt: new Date().toISOString(), subtasks: normSubtasks(subtasks) };
}
const SUB = { table: 'daily_tasks', logTable: 'daily_subtask_logs', periodCol: 'day', field: 'day' };
const SUB_SQL = 'daily_monthly_subtasks.sql';

// ── Zapis lokalny ──
function readLocal() {
  try {
    const v = JSON.parse(localStorage.getItem(DAILY_LOCAL_KEY) || 'null');
    return { tasks: Array.isArray(v?.tasks) ? v.tasks : [], logs: Array.isArray(v?.logs) ? v.logs : [], subLogs: Array.isArray(v?.subLogs) ? v.subLogs : [], subtasksReady: true };
  } catch {
    return { tasks: [], logs: [], subLogs: [], subtasksReady: true };
  }
}
function writeLocal({ tasks = [], logs = [], subLogs = [] }) {
  const data = subLogs.length ? { tasks, logs, subLogs } : { tasks, logs };
  try {
    localStorage.setItem(DAILY_LOCAL_KEY, JSON.stringify(data));
    window.dispatchEvent(new CustomEvent('wealth-app-prefs-changed', { detail: { key: DAILY_LOCAL_KEY } }));
  } catch {
    // brak localStorage
  }
}

export const dailyLocalStore = {
  kind: 'local',
  async load() {
    return readLocal();
  },
  async addTask(task) {
    const d = readLocal();
    writeLocal({ ...d, tasks: [...d.tasks, task] });
  },
  async archiveTask(id, day) {
    const d = readLocal();
    writeLocal({ ...d, tasks: d.tasks.map((t) => (t.id === id ? { ...t, archivedDay: day } : t)) });
  },
  async deleteTask(id) {
    const d = readLocal();
    writeLocal({ tasks: d.tasks.filter((t) => t.id !== id), logs: d.logs.filter((l) => l.taskId !== id), subLogs: d.subLogs.filter((l) => l.taskId !== id) });
  },
  async setSubtasks(id, subtasks) {
    const d = readLocal();
    writeLocal({ ...d, tasks: d.tasks.map((t) => (t.id === id ? { ...t, subtasks: normSubtasks(subtasks) } : t)) });
  },
  async setSubDone(taskId, period, subtaskId, done) {
    const d = readLocal();
    writeLocal({ ...d, subLogs: toggleSubLog(d.subLogs, 'day', taskId, period, subtaskId, done) });
  },
  // Przeniesienie zadania jednodniowego na inny dzień (odhaczone podpunkty razem z nim)
  async moveTask(id, day, from = null) {
    const d = readLocal();
    writeLocal({ ...d, tasks: d.tasks.map((t) => (t.id === id ? { ...t, day } : t)), subLogs: from ? d.subLogs.map((l) => (l.taskId === id && l.day === from ? { ...l, day } : l)) : d.subLogs });
  },
  async setDone(taskId, day, done) {
    const d = readLocal();
    const logs = d.logs.filter((l) => !(l.taskId === taskId && l.day === day));
    if (done) logs.push({ taskId, day, doneAt: new Date().toISOString() });
    writeLocal({ ...d, logs });
  },
};

// ── Zapis w Supabase ──
const fromRow = (r) => ({ id: r.id, title: r.title, isRecurring: r.is_recurring, day: r.day, archivedDay: r.archived_day, sortOrder: r.sort_order ?? 0, createdAt: r.created_at });
function check(error) {
  if (!error) return;
  if (error.code === '42P01' || error.code === 'PGRST205' || /does not exist|could not find the table/i.test(error.message || '')) throw new MissingTablesError(error.message);
  throw new Error(error.message || 'Błąd zapisu w chmurze');
}

export function dailyCloudStore(userId) {
  const store = {
    kind: 'cloud',
    subtasksReady: true,
    async load() {
      const sb = await getClient();
      const [t, l] = await Promise.all([
        sb.from('daily_tasks').select('id, title, is_recurring, day, archived_day, sort_order, created_at').eq('user_id', userId),
        sb.from('daily_task_logs').select('task_id, day, done_at').eq('user_id', userId),
      ]);
      check(t.error);
      check(l.error);
      // Podpunkty (supabase/daily_monthly_subtasks.sql) – osobne lekkie zapytanie; bez SQL zadania jak dotąd
      const x = await cloudSubtaskExtras(sb, userId, SUB);
      store.subtasksReady = x.ready;
      return { tasks: (t.data || []).map((r) => ({ ...fromRow(r), subtasks: x.byId.get(r.id) || [] })), logs: (l.data || []).map((r) => ({ taskId: r.task_id, day: r.day, doneAt: r.done_at })), subLogs: x.subLogs, subtasksReady: x.ready };
    },
    async addTask(task) {
      const sb = await getClient();
      const row = { id: task.id, user_id: userId, title: task.title, is_recurring: task.isRecurring, day: task.day, sort_order: task.sortOrder };
      const { error } = await sb.from('daily_tasks').insert(hasSubtasks(task) && store.subtasksReady ? { ...row, subtasks: task.subtasks } : row);
      check(error);
    },
    async archiveTask(id, day) {
      const sb = await getClient();
      const { error } = await sb.from('daily_tasks').update({ archived_day: day, updated_at: new Date().toISOString() }).eq('id', id).eq('user_id', userId);
      check(error);
    },
    async deleteTask(id) {
      const sb = await getClient();
      const { error } = await sb.from('daily_tasks').delete().eq('id', id).eq('user_id', userId);
      check(error);
    },
    async moveTask(id, day, from = null) {
      const sb = await getClient();
      const { error } = await sb.from('daily_tasks').update({ day, updated_at: new Date().toISOString() }).eq('id', id).eq('user_id', userId);
      check(error);
      if (from && from !== day && store.subtasksReady) await sb.from('daily_subtask_logs').update({ day }).eq('task_id', id).eq('day', from).eq('user_id', userId); // podpunkty – błąd bez znaczenia
    },
    async setDone(taskId, day, done) {
      const sb = await getClient();
      const { error } = done
        ? await sb.from('daily_task_logs').upsert({ task_id: taskId, day, user_id: userId, done_at: new Date().toISOString() }, { onConflict: 'task_id,day' })
        : await sb.from('daily_task_logs').delete().eq('task_id', taskId).eq('day', day).eq('user_id', userId);
      check(error);
    },
    async setSubtasks(id, subtasks) {
      check(await cloudSetSubtasks(await getClient(), userId, SUB.table, id, subtasks, SUB_SQL));
    },
    async setSubDone(taskId, day, subtaskId, done) {
      check(await cloudSetSubDone(await getClient(), userId, SUB, taskId, day, subtaskId, done, SUB_SQL));
    },
  };
  return store;
}
