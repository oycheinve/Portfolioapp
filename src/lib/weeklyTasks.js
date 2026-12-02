// Zadania tygodniowe / nawyki: tygodnie ISO ('RRRR-Www'), widoczność zadań w tygodniu, postęp i archiwum oraz zapis –
// w Supabase (tabele weekly_tasks / weekly_task_logs, supabase/weekly_tasks.sql) po zalogowaniu, a w trybie lokalnym
// (albo gdy tabel jeszcze nie utworzono) w localStorage `wealth-app-weekly-tasks-v1` (także w kopii zapasowej JSON).
// Moduł nie zmienia stanu portfela ani tabeli `portfolios`.
import { getClient } from './cloud.js';

export const LOCAL_KEY = 'wealth-app-weekly-tasks-v1';

// ── Tygodnie ISO 8601 (poniedziałek–niedziela) ──
export function weekId(date = new Date()) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day); // czwartek tego tygodnia wyznacza rok ISO
  const year = d.getUTCFullYear();
  const week = Math.ceil(((d - Date.UTC(year, 0, 1)) / 86400000 + 1) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

// Poniedziałek tygodnia (data lokalna)
export function weekStart(id) {
  const [y, w] = id.split('-W').map(Number);
  const jan4 = new Date(y, 0, 4);
  const monday = new Date(y, 0, 4 - ((jan4.getDay() || 7) - 1));
  monday.setDate(monday.getDate() + (w - 1) * 7);
  return monday;
}

export function shiftWeek(id, delta) {
  const d = weekStart(id);
  d.setDate(d.getDate() + delta * 7);
  return weekId(d);
}

const DM = (d) => `${d.getDate()}.${String(d.getMonth() + 1).padStart(2, '0')}`;
export function weekLabel(id) {
  const a = weekStart(id);
  const b = new Date(a);
  b.setDate(b.getDate() + 6);
  return `${DM(a)} – ${DM(b)}.${b.getFullYear()}`;
}
export const weekNumber = (id) => Number(id.split('-W')[1]);

// ── Widoczność i postęp ──
// Cykliczne: od tygodnia utworzenia do tygodnia archiwizacji (wyłącznie); jednorazowe: tylko w swoim tygodniu
export function tasksForWeek(tasks, week) {
  return tasks
    .filter((t) => (t.isRecurring ? t.weekId <= week && (!t.archivedWeek || week < t.archivedWeek) : t.weekId === week))
    .sort((a, b) => Number(b.isRecurring) - Number(a.isRecurring) || a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt));
}

export const logKey = (taskId, week) => `${taskId}|${week}`;

export function weekProgress(tasks, doneSet, week) {
  const list = tasksForWeek(tasks, week);
  const done = list.filter((t) => doneSet.has(logKey(t.id, week))).length;
  return { total: list.length, done, pct: list.length ? done / list.length : 0 };
}

// Archiwum: minione tygodnie od pierwszego zadania (najnowsze najpierw, najwyżej `limit`)
export function archiveWeeks(tasks, doneSet, current, limit = 12) {
  if (!tasks.length) return [];
  const first = tasks.reduce((m, t) => (t.weekId < m ? t.weekId : m), current);
  const out = [];
  for (let w = shiftWeek(current, -1); w >= first && out.length < limit; w = shiftWeek(w, -1)) {
    const p = weekProgress(tasks, doneSet, w);
    if (p.total) out.push({ week: w, ...p });
  }
  return out;
}

const newId = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`);

export function makeTask({ title, isRecurring, week, subtasks = [] }) {
  const now = new Date().toISOString();
  return { id: newId(), title: String(title).trim().slice(0, 120), isRecurring: !!isRecurring, weekId: week, archivedWeek: null, sortOrder: Date.now() % 2147483647, createdAt: now, subtasks: normSubtasks(subtasks) };
}

// ── Podpunkty (checklista w zadaniu) ──
// task.subtasks: [{ id, title }] (puste – zadanie jak dotąd). Odhaczenia podpunktów: subLogs [{ taskId, weekId,
// subtaskId, doneAt }] – osobno od logs (wiersz w logs = całe zadanie wykonane, semantyka bez zmian).
// Zasada: zadanie z podpunktami jest wykonane wtedy i tylko wtedy, gdy odhaczono wszystkie jego podpunkty w tygodniu.
export const newSubId = () => `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
export const normSubtasks = (list) =>
  (Array.isArray(list) ? list : [])
    .map((x) => ({ id: String(x?.id || newSubId()).slice(0, 64), title: String(x?.title || '').trim().slice(0, 120) }))
    .filter((x) => x.title)
    .slice(0, 50);
export const hasSubtasks = (task) => Array.isArray(task?.subtasks) && task.subtasks.length > 0;
export const subKey = (taskId, week, subId) => `${taskId}|${week}|${subId}`;
export const subDoneSet = (subLogs = []) => new Set(subLogs.map((l) => subKey(l.taskId, l.weekId, l.subtaskId)));
export function subProgress(task, subSet, week) {
  const list = hasSubtasks(task) ? task.subtasks : [];
  const done = list.filter((x) => subSet.has(subKey(task.id, week, x.id))).length;
  return { done, total: list.length, complete: list.length > 0 && done === list.length };
}
// Skutek dla zadania głównego po zmianie stanu podpunktów: 'done' (zapisz wykonanie), 'undone' (cofnij), null (bez zmian)
export function mainEffect(task, subSet, week, mainDone) {
  if (!hasSubtasks(task)) return null;
  const { complete } = subProgress(task, subSet, week);
  if (complete && !mainDone) return 'done';
  if (!complete && mainDone) return 'undone';
  return null;
}

// ── Zapis lokalny ──
function readLocal() {
  try {
    const v = JSON.parse(localStorage.getItem(LOCAL_KEY) || 'null');
    return { tasks: Array.isArray(v?.tasks) ? v.tasks : [], logs: Array.isArray(v?.logs) ? v.logs : [], subLogs: Array.isArray(v?.subLogs) ? v.subLogs : [], subtasksReady: true };
  } catch {
    return { tasks: [], logs: [], subLogs: [], subtasksReady: true };
  }
}
function writeLocal({ tasks = [], logs = [], subLogs = [] }) {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(subLogs.length ? { tasks, logs, subLogs } : { tasks, logs }));
    window.dispatchEvent(new CustomEvent('wealth-app-prefs-changed', { detail: { key: LOCAL_KEY } }));
  } catch {
    // brak localStorage
  }
}

export const localStore = {
  kind: 'local',
  async load() {
    return readLocal();
  },
  async addTask(task) {
    const d = readLocal();
    writeLocal({ ...d, tasks: [...d.tasks, task] });
  },
  async archiveTask(id, week) {
    const d = readLocal();
    writeLocal({ ...d, tasks: d.tasks.map((t) => (t.id === id ? { ...t, archivedWeek: week } : t)) });
  },
  // from – tydzień, z którego zadanie przechodzi: odhaczone podpunkty idą razem z nim (zaległe jednorazowe)
  async moveTask(id, week, from = null) {
    const d = readLocal();
    writeLocal({ ...d, tasks: d.tasks.map((t) => (t.id === id ? { ...t, weekId: week } : t)), subLogs: from ? d.subLogs.map((l) => (l.taskId === id && l.weekId === from ? { ...l, weekId: week } : l)) : d.subLogs });
  },
  async deleteTask(id) {
    const d = readLocal();
    writeLocal({ tasks: d.tasks.filter((t) => t.id !== id), logs: d.logs.filter((l) => l.taskId !== id), subLogs: d.subLogs.filter((l) => l.taskId !== id) });
  },
  async setSubtasks(id, subtasks) {
    const d = readLocal();
    writeLocal({ ...d, tasks: d.tasks.map((t) => (t.id === id ? { ...t, subtasks: normSubtasks(subtasks) } : t)) });
  },
  async setSubDone(taskId, week, subtaskId, done) {
    const d = readLocal();
    const subLogs = d.subLogs.filter((l) => !(l.taskId === taskId && l.weekId === week && l.subtaskId === subtaskId));
    if (done) subLogs.push({ taskId, weekId: week, subtaskId, doneAt: new Date().toISOString() });
    writeLocal({ ...d, subLogs });
  },
  async setDone(taskId, week, done) {
    const d = readLocal();
    const logs = d.logs.filter((l) => !(l.taskId === taskId && l.weekId === week));
    if (done) logs.push({ taskId, weekId: week, doneAt: new Date().toISOString() });
    writeLocal({ ...d, logs });
  },
};

// ── Zapis w Supabase ──
export class MissingTablesError extends Error {}
const fromRow = (r) => ({ id: r.id, title: r.title, isRecurring: r.is_recurring, weekId: r.week_id, archivedWeek: r.archived_week, sortOrder: r.sort_order ?? 0, createdAt: r.created_at, subtasks: normSubtasks(r.subtasks) });
const TASK_COLS = 'id, title, is_recurring, week_id, archived_week, sort_order, created_at';
// Brak kolumny / tabeli podpunktów (supabase/weekly_subtasks.sql nieuruchomiony) – zadania działają jak dotąd
const subtasksMissing = (e) => !!e && (e.code === '42703' || e.code === '42P01' || e.code === 'PGRST205' || e.code === 'PGRST204' || /subtask/i.test(e.message || ''));
function check(error) {
  if (!error) return;
  // Brak tabel (skrypt SQL nie został uruchomiony): 42P01 (Postgres) / PGRST205 (PostgREST)
  if (error.code === '42P01' || error.code === 'PGRST205' || /does not exist|could not find the table/i.test(error.message || '')) throw new MissingTablesError(error.message);
  throw new Error(error.message || 'Błąd zapisu w chmurze');
}

export function cloudStore(userId) {
  const store = {
    kind: 'cloud',
    subtasksReady: true,
    async load() {
      const sb = await getClient();
      const [t0, l, s] = await Promise.all([
        sb.from('weekly_tasks').select(`${TASK_COLS}, subtasks`).eq('user_id', userId),
        sb.from('weekly_task_logs').select('task_id, week_id, done_at').eq('user_id', userId),
        sb.from('weekly_subtask_logs').select('task_id, week_id, subtask_id, completed_at').eq('user_id', userId),
      ]);
      let t = t0;
      const columnReady = !subtasksMissing(t0.error);
      if (!columnReady) t = await sb.from('weekly_tasks').select(TASK_COLS).eq('user_id', userId);
      check(t.error);
      check(l.error);
      const subReady = columnReady && !subtasksMissing(s.error);
      if (subReady) check(s.error);
      store.subtasksReady = subReady;
      return {
        tasks: (t.data || []).map(fromRow),
        logs: (l.data || []).map((r) => ({ taskId: r.task_id, weekId: r.week_id, doneAt: r.done_at })),
        subLogs: subReady ? (s.data || []).map((r) => ({ taskId: r.task_id, weekId: r.week_id, subtaskId: r.subtask_id, doneAt: r.completed_at })) : [],
        subtasksReady: subReady,
      };
    },
    async addTask(task) {
      const sb = await getClient();
      const row = { id: task.id, user_id: userId, title: task.title, is_recurring: task.isRecurring, week_id: task.weekId, sort_order: task.sortOrder };
      const { error } = await sb.from('weekly_tasks').insert(hasSubtasks(task) && store.subtasksReady ? { ...row, subtasks: task.subtasks } : row);
      check(error);
    },
    async archiveTask(id, week) {
      const sb = await getClient();
      const { error } = await sb.from('weekly_tasks').update({ archived_week: week, updated_at: new Date().toISOString() }).eq('id', id).eq('user_id', userId);
      check(error);
    },
    async moveTask(id, week, from = null) {
      const sb = await getClient();
      const { error } = await sb.from('weekly_tasks').update({ week_id: week, updated_at: new Date().toISOString() }).eq('id', id).eq('user_id', userId);
      check(error);
      // Odhaczone podpunkty przechodzą razem z zadaniem (bez tabeli podpunktów – nic do przeniesienia)
      if (from && from !== week && store.subtasksReady) {
        const r = await sb.from('weekly_subtask_logs').update({ week_id: week }).eq('task_id', id).eq('week_id', from).eq('user_id', userId);
        if (r.error && !subtasksMissing(r.error)) check(r.error);
      }
    },
    async setSubtasks(id, subtasks) {
      const sb = await getClient();
      const { error } = await sb.from('weekly_tasks').update({ subtasks: normSubtasks(subtasks), updated_at: new Date().toISOString() }).eq('id', id).eq('user_id', userId);
      if (subtasksMissing(error)) throw new Error('Podpunkty wymagają uruchomienia supabase/weekly_subtasks.sql w Supabase');
      check(error);
    },
    async setSubDone(taskId, week, subtaskId, done) {
      const sb = await getClient();
      const { error } = done
        ? await sb.from('weekly_subtask_logs').upsert({ task_id: taskId, week_id: week, subtask_id: subtaskId, user_id: userId, completed_at: new Date().toISOString() }, { onConflict: 'task_id,week_id,subtask_id' })
        : await sb.from('weekly_subtask_logs').delete().eq('task_id', taskId).eq('week_id', week).eq('subtask_id', subtaskId).eq('user_id', userId);
      if (subtasksMissing(error)) throw new Error('Podpunkty wymagają uruchomienia supabase/weekly_subtasks.sql w Supabase');
      check(error);
    },
    async deleteTask(id) {
      const sb = await getClient();
      const { error } = await sb.from('weekly_tasks').delete().eq('id', id).eq('user_id', userId);
      check(error);
    },
    async setDone(taskId, week, done) {
      const sb = await getClient();
      const { error } = done
        ? await sb.from('weekly_task_logs').upsert({ task_id: taskId, week_id: week, user_id: userId, done_at: new Date().toISOString() }, { onConflict: 'task_id,week_id' })
        : await sb.from('weekly_task_logs').delete().eq('task_id', taskId).eq('week_id', week).eq('user_id', userId);
      check(error);
    },
  };
  return store;
}

// ── Zaległe zadania jednorazowe z poprzedniego tygodnia (pytanie na start nowego tygodnia) ──
// Znacznik obsłużonego tygodnia (przeniesiono albo „Zostaw”) – raz na tydzień; prefiks „wealth-app-” → kopia
// zapasowa i synchronizacja ustawień w chmurze (pytanie nie wraca na innym urządzeniu)
export const CARRY_KEY = 'wealth-app-weekly-carry-v1';
export function readCarryWeek() {
  try {
    return localStorage.getItem(CARRY_KEY) || '';
  } catch {
    return '';
  }
}
export function markCarryWeek(week) {
  try {
    localStorage.setItem(CARRY_KEY, week);
    window.dispatchEvent(new CustomEvent('wealth-app-prefs-changed', { detail: { key: CARRY_KEY } }));
  } catch {
    // brak localStorage – pytanie może wrócić po odświeżeniu
  }
}

// Niewykonane zadania jednorazowe zaplanowane na tydzień poprzedzający `current` (bez zakończonych / archiwalnych)
export function overdueOneOffs({ tasks = [], logs = [] } = {}, current = weekId()) {
  const prev = shiftWeek(current, -1);
  const done = new Set(logs.map((l) => logKey(l.taskId, l.weekId)));
  return tasks.filter((t) => !t.isRecurring && t.weekId === prev && !t.archivedWeek && !done.has(logKey(t.id, prev)));
}
