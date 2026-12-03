// Zadania AI w toku w tej sesji aplikacji – niezależnie od otwartej zakładki: wskaźnik w nagłówku i stan przycisków
// po powrocie na ekran (paragon, podsumowania newsów, Trener). Bez Reacta – czytane przez useSyncExternalStore.
let running = [];
const listeners = new Set();
const emit = () => listeners.forEach((l) => l());
export const subscribeTasks = (l) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export const runningTasks = () => running;
// Komunikat z zadania kończącego się poza swoim ekranem (Layout podłącza actions.notify)
let notifier = null;
export const setTaskNotifier = (fn) => {
  notifier = fn;
};
export const notifyTask = (message, type = 'success') => notifier?.(message, type);
// Rejestracja zadania: zwraca funkcję kończącą
export function trackTask(kind, label) {
  const t = { id: `${kind}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, kind, label, at: Date.now() };
  running = [...running, t];
  emit();
  return () => {
    running = running.filter((x) => x.id !== t.id);
    emit();
  };
}
