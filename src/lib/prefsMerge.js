// Klucze wycofanych modułów (usunięte z aplikacji: IKE Julka, Analityk wyników spółek, Profile spółek) – nie są
// przywracane z kopii / chmury, nie trafiają do synchronizacji ani do nowej kopii i są kasowane z urządzenia przy starcie
export const isRetiredPref = (k) => /^wealth-app-(ike-|earnings-|company-profiles-)/.test(String(k || ''));
export function purgeRetiredPrefs() {
  try {
    const keys = [];
    for (let i = 0; i < localStorage.length; i += 1) if (isRetiredPref(localStorage.key(i))) keys.push(localStorage.key(i));
    for (const k of keys) localStorage.removeItem(k);
    if (keys.length) window.dispatchEvent(new CustomEvent('wealth-app-prefs-changed', { detail: { key: keys[0] } }));
  } catch {
    // brak localStorage
  }
}
// Wartość do zapisania na urządzeniu dla klucza z chmury (remoteStr); localStr – obecna wartość na urządzeniu.
// Dawne scalanie list (analizy wyników) zniknęło razem z modułem – „ostatni zapis wygrywa” dla wszystkich kluczy;
// sygnatura zostaje dla wywołań przy synchronizacji i imporcie kopii.
// eslint-disable-next-line no-unused-vars
export function mergePref(key, localStr, remoteStr, allRemote = {}) {
  return remoteStr;
}
