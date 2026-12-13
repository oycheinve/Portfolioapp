// Zaległe zadania jednorazowe (bez cyklicznych): po minięciu dnia / tygodnia / miesiąca niewykonane zadanie można
// przerzucić na bieżący okres. Pytanie raz na okres – znacznik okresu, w którym odpowiedziano (urządzenie + chmura);
// następnym razem pytanie obejmuje zadania od tamtego okresu (bez znacznika – tylko poprzedni okres).
// Zadania należące do okresu „Wolne” (freePeriods.js) nie są przenoszone.
import { dayId, dayKey, shiftDay } from './dailyTasks.js';
import { CARRY_KEY, logKey, shiftWeek, weekId } from './weeklyTasks.js';
import { monthDoneSet, monthId, monthKey, shiftMonthId } from './monthlyTasks.js';
import { readFree } from './freePeriods.js';

export const CARRY = {
  daily: { key: 'wealth-app-daily-carry-v1', field: 'day', archived: 'archivedDay', current: () => dayId(), prev: (p) => shiftDay(p, -1), done: (data) => new Set((data.logs || []).map((l) => dayKey(l.taskId, l.day))), doneKey: dayKey },
  weekly: { key: CARRY_KEY, field: 'weekId', archived: 'archivedWeek', current: () => weekId(), prev: (p) => shiftWeek(p, -1), done: (data) => new Set((data.logs || []).map((l) => logKey(l.taskId, l.weekId))), doneKey: logKey },
  monthly: { key: 'wealth-app-monthly-carry-v1', field: 'month', archived: 'archivedMonth', current: () => monthId(), prev: (p) => shiftMonthId(p, -1), done: (data) => monthDoneSet(data.logs || []), doneKey: monthKey },
};

export function readCarry(kind) {
  try {
    return localStorage.getItem(CARRY[kind].key) || '';
  } catch {
    return '';
  }
}
export function markCarry(kind, period) {
  try {
    localStorage.setItem(CARRY[kind].key, period);
    window.dispatchEvent(new CustomEvent('wealth-app-prefs-changed', { detail: { key: CARRY[kind].key } }));
  } catch {
    // brak localStorage – pytanie może wrócić po odświeżeniu
  }
}

// Niewykonane zadania jednorazowe z minionych okresów (od ostatniej odpowiedzi): [{ ...zadanie, from: okres }]
export function overdueTasks(kind, data, current = CARRY[kind].current(), marker = readCarry(kind), free = readFree()) {
  const c = CARRY[kind];
  if (!data?.tasks?.length || marker === current) return [];
  const since = marker && marker < current ? marker : c.prev(current);
  const done = c.done(data);
  return data.tasks
    .filter((t) => !t.isRecurring && !t[c.archived] && !free.tasks?.[t.id])
    .filter((t) => t[c.field] >= since && t[c.field] < current && !done.has(c.doneKey(t.id, t[c.field])))
    .map((t) => ({ ...t, from: t[c.field] }));
}
