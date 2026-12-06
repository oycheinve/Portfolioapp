// Rozszerzone statystyki wydatków: zachcianki (Nie / Częściowo / Całość), kategorie „zmienna / z góry”, paragony
// z notatką, zachcianką per pozycja i dopasowaniem do Listy zakupów, wykresy potrzeby vs zachcianki i z listy vs poza
// listą oraz komentarz AI do nawyków w miesięcznym podsumowaniu budżetu.
// Właściciel – zawsze włączone (jak dotąd). Inne konta – Ustawienia → Budżet i zakupy → „Statystyki wydatków”
// (settings.expenseStats: { on, requireNote }), domyślnie wyłączone. Trener i Planer zostają wyłącznie dla właściciela.
import { useSyncExternalStore } from 'react';
import { ownerSnapshot, useOwner } from './owner.js';
import { STORAGE_KEY } from '../state/schema.js';

const readSaved = () => {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null')?.settings?.expenseStats || null;
  } catch {
    return null;
  }
};
let pref = readSaved();
const subs = new Set();
export function setExpenseStatsPref(next) {
  const v = next && typeof next === 'object' ? next : null;
  if (JSON.stringify(v) === JSON.stringify(pref)) return;
  pref = v;
  subs.forEach((f) => f());
}
const subscribe = (f) => {
  subs.add(f);
  return () => subs.delete(f);
};

// Poza Reactem (kolejka wysyłek, skaner paragonów)
export const expenseStatsOn = () => ownerSnapshot().isOwner === true || pref?.on === true;
// Obowiązkowa notatka przy „Dodaj zakup”: właściciel – zawsze; inni – opcja (domyślnie włączona razem ze statystykami)
export const noteRequired = () => ownerSnapshot().isOwner === true || (pref?.on === true && pref?.requireNote !== false);

export function useExpenseStats() {
  const { isOwner } = useOwner();
  const p = useSyncExternalStore(subscribe, () => pref, () => pref);
  const on = isOwner || p?.on === true;
  return { on, isOwner, requireNote: isOwner || (on && p?.requireNote !== false) };
}
