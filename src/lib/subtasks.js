// Podpunkty (checklista w zadaniu) – wspólne dla zadań dziennych, tygodniowych i miesięcznych.
// task.subtasks: [{ id, title }] (puste – zadanie jak dotąd). Odhaczenia podpunktów: subLogs [{ taskId, <okres>,
// subtaskId, doneAt }], gdzie okres to weekId / day / month – osobno od logs (wiersz w logs = całe zadanie wykonane,
// semantyka bez zmian). Zasada: zadanie z podpunktami jest wykonane wtedy i tylko wtedy, gdy w danym okresie
// odhaczono wszystkie jego podpunkty. SQL: supabase/weekly_subtasks.sql, supabase/daily_monthly_subtasks.sql.
export const newSubId = () => `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
export const normSubtasks = (list) =>
  (Array.isArray(list) ? list : [])
    .map((x) => ({ id: String(x?.id || newSubId()).slice(0, 64), title: String(x?.title || '').trim().slice(0, 120) }))
    .filter((x) => x.title)
    .slice(0, 50);
export const hasSubtasks = (task) => Array.isArray(task?.subtasks) && task.subtasks.length > 0;
export const periodOf = (l) => l.weekId ?? l.day ?? l.month ?? l.period;
export const subKey = (taskId, period, subId) => `${taskId}|${period}|${subId}`;
export const subDoneSet = (subLogs = []) => new Set(subLogs.map((l) => subKey(l.taskId, periodOf(l), l.subtaskId)));
export function subProgress(task, subSet, period) {
  const list = hasSubtasks(task) ? task.subtasks : [];
  const done = list.filter((x) => subSet.has(subKey(task.id, period, x.id))).length;
  return { done, total: list.length, complete: list.length > 0 && done === list.length };
}
// Skutek dla zadania głównego po zmianie podpunktów: 'done' (zapisz wykonanie), 'undone' (cofnij), null (bez zmian)
export function mainEffect(task, subSet, period, mainDone) {
  if (!hasSubtasks(task)) return null;
  const { complete } = subProgress(task, subSet, period);
  if (complete && !mainDone) return 'done';
  if (!complete && mainDone) return 'undone';
  return null;
}
// Brak kolumny / tabeli podpunktów (SQL nieuruchomiony) – zadania działają jak dotąd
export const subtasksMissing = (e) => !!e && (e.code === '42703' || e.code === '42P01' || e.code === 'PGRST205' || e.code === 'PGRST204' || /subtask/i.test(e.message || ''));

// Lokalnie (localStorage): odhaczenie / odznaczenie podpunktu w okresie (field: 'weekId' | 'day' | 'month')
export function toggleSubLog(subLogs, field, taskId, period, subtaskId, done) {
  const rest = (subLogs || []).filter((l) => !(l.taskId === taskId && l[field] === period && l.subtaskId === subtaskId));
  return done ? [...rest, { taskId, [field]: period, subtaskId, doneAt: new Date().toISOString() }] : rest;
}

// Supabase: definicje podpunktów (kolumna subtasks) i odhaczenia – osobnym, lekkim zapytaniem; bez SQL – ready: false
export async function cloudSubtaskExtras(sb, userId, { table, logTable, periodCol, field }) {
  const [t, s] = await Promise.all([sb.from(table).select('id, subtasks').eq('user_id', userId), sb.from(logTable).select(`task_id, ${periodCol}, subtask_id, completed_at`).eq('user_id', userId)]);
  const ready = !subtasksMissing(t.error) && !subtasksMissing(s.error) && !t.error && !s.error;
  return {
    ready,
    byId: new Map(ready ? (t.data || []).map((r) => [r.id, normSubtasks(r.subtasks)]) : []),
    subLogs: ready ? (s.data || []).map((r) => ({ taskId: r.task_id, [field]: r[periodCol], subtaskId: r.subtask_id, doneAt: r.completed_at })) : [],
  };
}
export async function cloudSetSubtasks(sb, userId, table, id, list, sqlFile) {
  const { error } = await sb.from(table).update({ subtasks: normSubtasks(list), updated_at: new Date().toISOString() }).eq('id', id).eq('user_id', userId);
  if (subtasksMissing(error)) throw new Error(`Podpunkty wymagają uruchomienia supabase/${sqlFile} w Supabase`);
  return error;
}
export async function cloudSetSubDone(sb, userId, { logTable, periodCol }, taskId, period, subtaskId, done, sqlFile) {
  const { error } = done
    ? await sb.from(logTable).upsert({ task_id: taskId, [periodCol]: period, subtask_id: subtaskId, user_id: userId, completed_at: new Date().toISOString() }, { onConflict: `task_id,${periodCol},subtask_id` })
    : await sb.from(logTable).delete().eq('task_id', taskId).eq(periodCol, period).eq('subtask_id', subtaskId).eq('user_id', userId);
  if (subtasksMissing(error)) throw new Error(`Podpunkty wymagają uruchomienia supabase/${sqlFile} w Supabase`);
  return error;
}
