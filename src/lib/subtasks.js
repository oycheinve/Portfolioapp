// Podpunkty (checklista w zadaniu) – wspólne dla zadań dziennych, tygodniowych i miesięcznych.
// task.subtasks: [{ id, title }] (puste – zadanie jak dotąd). Odhaczenia podpunktów: subLogs [{ taskId, <okres>,
// subtaskId, doneAt }], gdzie okres to weekId / day / month – osobno od logs (wiersz w logs = całe zadanie wykonane,
// semantyka bez zmian). Zasada: zadanie z podpunktami jest wykonane wtedy i tylko wtedy, gdy w danym okresie
// odhaczono wszystkie jego podpunkty. SQL: supabase/weekly_subtasks.sql, supabase/daily_monthly_subtasks.sql.
export const newSubId = () => `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
// p – okres, do którego należy podpunkt (tydzień / dzień / miesiąc): w zadaniach cyklicznych podpunkty są tylko
// w swoim okresie – w nowym tygodniu (dniu, miesiącu) zostaje samo zadanie główne, archiwum pokazuje dawne podpunkty
export const normSubtasks = (list) =>
  (Array.isArray(list) ? list : [])
    .map((x) => ({ id: String(x?.id || newSubId()).slice(0, 64), title: String(x?.title || '').trim().slice(0, 120), ...(x?.p ? { p: String(x.p).slice(0, 10) } : {}) }))
    .filter((x) => x.title)
    .slice(-50);

// Okres podpunktu bez pola p (zapisanego przed tą zmianą) – z chwili utworzenia zakodowanej w id (s + czas base36)
const pad = (n) => String(n).padStart(2, '0');
function isoWeek(date) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const y = d.getUTCFullYear();
  return `${y}-W${pad(Math.ceil(((d - Date.UTC(y, 0, 1)) / 86400000 + 1) / 7))}`;
}
function periodLike(period, date) {
  if (/^\d{4}-W\d{2}$/.test(period)) return isoWeek(date);
  if (/^\d{4}-\d{2}-\d{2}$/.test(period)) return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}`;
}
const createdAt = (x) => {
  const n = parseInt(String(x?.id || '').slice(1, 9), 36);
  return Number.isFinite(n) && n > 1.5e12 && n < 4e12 ? new Date(n) : null;
};
const subPeriod = (x, period) => x.p || (createdAt(x) ? periodLike(period, createdAt(x)) : null);
// Podpunkty widoczne w okresie: cykliczne – tylko z tego okresu; jednorazowe – wszystkie (zadanie żyje w jednym okresie)
export function subtasksFor(task, period) {
  const list = Array.isArray(task?.subtasks) ? task.subtasks : [];
  if (!task?.isRecurring || period === undefined) return list;
  return list.filter((x) => {
    const p = subPeriod(x, period);
    return !p || p === period;
  });
}
export const hasSubtasks = (task, period) => subtasksFor(task, period).length > 0;
// Zapis listy podpunktów okresu: podpunkty innych okresów zostają (archiwum), nowe dostają okres
export function mergeSubtasks(task, period, visible) {
  const others = task?.isRecurring ? (task.subtasks || []).filter((x) => subPeriod(x, period) && subPeriod(x, period) !== period) : [];
  return normSubtasks([...others, ...visible.map((x) => ({ ...x, p: x.p || period }))]);
}
export const withPeriodSubs = (task, period) => ({ ...task, subtasks: subtasksFor(task, period) });
export const periodOf = (l) => l.weekId ?? l.day ?? l.month ?? l.period;
export const subKey = (taskId, period, subId) => `${taskId}|${period}|${subId}`;
export const subDoneSet = (subLogs = []) => new Set(subLogs.map((l) => subKey(l.taskId, periodOf(l), l.subtaskId)));
export function subProgress(task, subSet, period) {
  const list = subtasksFor(task, period);
  const done = list.filter((x) => subSet.has(subKey(task.id, period, x.id))).length;
  return { done, total: list.length, complete: list.length > 0 && done === list.length };
}
// Skutek dla zadania głównego po zmianie podpunktów: 'done' (zapisz wykonanie), 'undone' (cofnij), null (bez zmian)
export function mainEffect(task, subSet, period, mainDone) {
  if (!hasSubtasks(task, period)) return null;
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
