// Nowa wersja aplikacji na serwerze (Vercel) przy otwartej starej karcie / PWA: pliki doładowywane w trakcie pracy
// (osobne fragmenty kodu, np. `Coach-<hash>.js`) mają w nowym wdrożeniu inne nazwy, a starych już nie ma → „Failed to fetch
// dynamically imported module”. Wtedy jednorazowe przeładowanie strony wczytuje aktualną wersję. Ochrona przed pętlą:
// najwyżej jedno automatyczne przeładowanie na 60 s (sessionStorage).
const GUARD_KEY = 'fintrack-chunk-reload';

export const isStaleChunkError = (e) => /dynamically imported module|Importing a module script failed|error loading dynamically imported|Failed to fetch dynamically|Unable to preload CSS|ChunkLoadError/i.test(String(e?.message || e || ''));

// true – przeładowanie uruchomione
export function reloadForUpdate() {
  try {
    const last = Number(sessionStorage.getItem(GUARD_KEY)) || 0;
    if (Date.now() - last < 60000) return false;
    sessionStorage.setItem(GUARD_KEY, String(Date.now()));
  } catch {
    // bez sessionStorage – przeładowanie i tak (jednorazowe w tej karcie)
  }
  window.location.reload();
  return true;
}

// Dynamiczny import odporny na nowe wdrożenie: przy brakującym pliku – przeładowanie i czytelny komunikat
export async function importChunk(loader) {
  try {
    return await loader();
  } catch (e) {
    if (!isStaleChunkError(e)) throw e;
    const reloading = reloadForUpdate();
    throw new Error(reloading ? 'Aplikacja została zaktualizowana – odświeżam stronę, potem dodaj plik ponownie' : 'Aplikacja została zaktualizowana – odśwież stronę (zamknij i otwórz ponownie), potem dodaj plik jeszcze raz');
  }
}

// ── Nowsza wersja na serwerze przy otwartej aplikacji ──
// Wersja tej kopii aplikacji (z budowania) vs /version.json z serwera – przy starcie, co 5 min, po powrocie do aplikacji
// (z tła / innej karty) i po odzyskaniu sieci. Świeżo uruchomiona aktualna wersja – ta sama wartość, bez okienka.
export const APP_BUILD = import.meta.env.VITE_APP_BUILD || '';
const CHECK_MS = 5 * 60 * 1000;
export function watchNewVersion(onNew) {
  if (!import.meta.env.PROD || !APP_BUILD || typeof window === 'undefined') return () => {};
  let stopped = false;
  let last = 0;
  const check = async () => {
    if (stopped || document.visibilityState === 'hidden' || Date.now() - last < 15000) return;
    last = Date.now();
    try {
      const res = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return;
      const { build } = await res.json();
      if (!stopped && build && build !== APP_BUILD) onNew(build);
    } catch {
      // bez sieci – sprawdzenie przy kolejnej okazji
    }
  };
  const onVisible = () => document.visibilityState === 'visible' && check();
  check();
  const timer = setInterval(check, CHECK_MS);
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('online', check);
  window.addEventListener('focus', check);
  return () => {
    stopped = true;
    clearInterval(timer);
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('online', check);
    window.removeEventListener('focus', check);
  };
}
// „Odśwież”: najpierw nowy service worker (gdy jest), potem przeładowanie strony
export async function applyUpdate() {
  try {
    const reg = await navigator.serviceWorker?.getRegistration?.();
    await Promise.race([reg?.update(), new Promise((r) => setTimeout(r, 1500))]);
  } catch {
    // bez service workera – samo przeładowanie
  }
  window.location.reload();
}
