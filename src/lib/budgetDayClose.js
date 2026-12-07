// Zamknięcie dnia w Budżecie: gdy dzienne zadanie o spisaniu wydatków (tytuł z „wydatk…”, np. „Spisać wydatki”,
// „Zapisanie wydatków”) jest dziś odhaczone w Zadaniach, dzisiejszy dzień uznajemy za rozliczony – średnia na dzień
// w kafelku „Na co dzień” liczona jest od jutra (pozostałe dni bez dzisiejszego), a prognozy (tempo, wykres
// „Tempo”) liczą dzisiejszy dzień jako pełny. Dzień otwarty (zadanie jest, nieodhaczone) – tempo z dni zamkniętych.
import { useEffect, useSyncExternalStore } from 'react';
import { loadAllTasks } from './taskStats.js';
import { tasksForDay } from './dailyTasks.js';

const fold = (t) =>
  String(t || '')
    .toLowerCase()
    .replace(/ł/g, 'l')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
export const isExpenseTask = (title) => /wydat(k|e)/.test(fold(title));
const today = (d = new Date()) => d.toLocaleDateString('sv');

// { closed, title } – czy dzisiejsze zadanie o wydatkach jest odhaczone (null – brak takiego zadania na dziś)
export async function expensesClosedToday(userId, now = new Date()) {
  const { daily } = await loadAllTasks(userId);
  const day = today(now);
  const tasks = tasksForDay(daily?.tasks || [], day).filter((t) => isExpenseTask(t.title));
  if (!tasks.length) return null;
  const done = new Set((daily?.logs || []).filter((l) => l.day === day).map((l) => l.taskId));
  const hit = tasks.find((t) => done.has(t.id));
  return { closed: !!hit, title: (hit || tasks[0]).title };
}

// Wspólny stan zamknięcia dnia (kafelek „Na co dzień”, wykresy wydatków) – jedno sprawdzenie dla wszystkich widoków
let snap = null; // { closed, title } | null (brak zadania o wydatkach)
let inflight = null;
const subs = new Set();
function refresh(userId) {
  if (inflight) return inflight;
  inflight = expensesClosedToday(userId)
    .then((r) => {
      if (JSON.stringify(r) !== JSON.stringify(snap)) {
        snap = r;
        subs.forEach((f) => f());
      }
    })
    .catch(() => {})
    .finally(() => {
      inflight = null;
    });
  return inflight;
}
// closedToday dla obliczeń: true – zamknięty, false – zadanie jest, ale dziś nieodhaczone, undefined – brak zadania
export const dayCloseFlag = (r) => (r ? !!r.closed : undefined);
export function useDayClose(userId, active = true) {
  const value = useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => snap,
    () => snap,
  );
  useEffect(() => {
    if (!active) return undefined;
    refresh(userId);
    const onVis = () => document.visibilityState === 'visible' && refresh(userId);
    const onPrefs = (e) => String(e.detail?.key || '').includes('daily') && refresh(userId);
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('wealth-app-prefs-changed', onPrefs);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('wealth-app-prefs-changed', onPrefs);
    };
  }, [userId, active]);
  return active ? value : null;
}
