// Uczenie bazy cen w tle (AI tylko klasyfikuje, ceny i średnie liczone lokalnie – shoppingPrices.js):
// • nazwy z paragonów bez rodzaju i wieloczłonowe nazwy z pamięci listy → rodzaj produktu (AI kategorii listy zakupów);
// • notatki wpisów „Dodaj zakup” o jednym produkcie („hot dog”) → cała kwota = cena tego produktu (AI cen zakupów).
import { aiOn } from './aiFeatures.js';
import { requestNoteProducts, requestProductNames } from './newsAi.js';
import { unclassifiedNames, unclassifiedNotes, writeNoteProducts, writeProductNames } from './shoppingPrices.js';

// Po nieudanym zapytaniu (np. wyczerpany limit modelu) przerwa 6 h – bez ponawiania przy każdym otwarciu Budżetu / Zakupów
const BACKOFF_KEY = 'fintrack-learn-products-fail';
const BACKOFF_MS = 6 * 3600 * 1000;
const backoff = () => {
  try {
    return Date.now() - Number(localStorage.getItem(BACKOFF_KEY) || 0) < BACKOFF_MS;
  } catch {
    return false;
  }
};
const failed = () => {
  try {
    localStorage.setItem(BACKOFF_KEY, String(Date.now()));
  } catch {
    // brak localStorage
  }
};

let running = false;
export async function learnProducts(settings, listNames = []) {
  if (running || backoff()) return false;
  running = true;
  let changed = false;
  try {
    if (aiOn(settings, 'shoppingAi')) {
      const names = unclassifiedNames(undefined, 60, listNames);
      if (names.length) {
        const res = await requestProductNames(names).catch(() => null);
        if (!res) failed();
        if (res) {
          writeProductNames(names, res.products || {});
          changed = true;
        }
      }
    }
    if (aiOn(settings, 'shoppingPrices')) {
      const notes = unclassifiedNotes();
      if (notes.length) {
        const res = backoff() ? null : await requestNoteProducts(notes).catch(() => (failed(), null));
        if (res) {
          writeNoteProducts(notes, res.products || {});
          changed = true;
        }
      }
    }
  } finally {
    running = false;
  }
  return changed;
}
