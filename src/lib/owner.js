// Właściciel aplikacji – po stronie przeglądarki wyłącznie flaga { isOwner } od serwera (/api/owner?op=check).
// Adres właściciela nie występuje w kodzie aplikacji: porównanie robi serwer (OWNER_EMAIL). Dla innych kont
// i w trybie lokalnym isOwner = false, a funkcje właściciela są ukryte (i zablokowane na serwerze – 403).
// Profil „Mój Profil i Strategia” – /api/owner?op=profile; kopia w pamięci urządzenia (klucz z prefiksem fintrack-,
// tylko dla tego konta – bez synchronizacji ustawień i bez kopii uiPrefs), zapis z opóźnieniem 0,8 s.
import { useSyncExternalStore } from 'react';
import { getClient } from './cloud.js';

const CACHE_KEY = 'fintrack-owner-v1';
// Zadania zmienione po stronie serwera (np. import z kalendarza iCal) – panele zadań wczytują dane ponownie
export const TASKS_RELOAD_EVENT = 'fintrack-tasks-reload';
const EMPTY = { userId: null, isOwner: false, profile: null, status: 'idle', error: '' };
let snap = EMPTY;
const subs = new Set();
const emit = () => subs.forEach((f) => f());
const set = (patch) => {
  snap = { ...snap, ...patch };
  emit();
};

function readCache(userId) {
  try {
    const v = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    return v && v.userId === userId && v.isOwner === true ? v : null;
  } catch {
    return null;
  }
}
function writeCache() {
  try {
    if (snap.userId && snap.isOwner) localStorage.setItem(CACHE_KEY, JSON.stringify({ userId: snap.userId, isOwner: true, profile: snap.profile }));
    else localStorage.removeItem(CACHE_KEY);
  } catch {
    // brak localStorage
  }
}

async function token() {
  try {
    const sb = await getClient();
    const { data } = await sb.auth.getSession();
    return data?.session?.access_token || '';
  } catch {
    return '';
  }
}
// Wywołanie /api/owner (operacje właściciela – serwer odrzuca inne konta kodem 403)
export async function ownerApi(op, { method = 'GET', body, query = '' } = {}) {
  const t = await token();
  if (!t) return { status: 401, body: {} };
  const res = await fetch(`/api/owner?op=${op}${query}`, {
    method,
    headers: { Authorization: `Bearer ${t}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

// Zmiana zalogowanego użytkownika (null – wylogowany / tryb lokalny): sprawdzenie na serwerze
let checking = null;
export async function refreshOwner(userId) {
  if (!userId) {
    snap = EMPTY;
    writeCache();
    emit();
    return false;
  }
  if (snap.userId !== userId) {
    const cached = readCache(userId);
    snap = { ...EMPTY, userId, ...(cached ? { isOwner: true, profile: cached.profile } : {}) };
    emit();
  }
  if (checking?.userId === userId) return checking.p;
  const p = (async () => {
    try {
      const r = await ownerApi('check');
      if (snap.userId !== userId) return false;
      // Odpowiedź inna niż 200 (np. brak serwera w trybie deweloperskim) – bez uprawnień
      const isOwner = r.status === 200 && r.body?.isOwner === true;
      set({ isOwner, ...(isOwner ? {} : { profile: null }) });
      writeCache();
      if (isOwner) await loadProfile();
      return isOwner;
    } catch {
      return snap.isOwner;
    } finally {
      checking = null;
    }
  })();
  checking = { userId, p };
  return p;
}

export async function loadProfile() {
  if (!snap.isOwner) return null;
  set({ status: 'loading', error: '' });
  try {
    const r = await ownerApi('profile');
    if (r.status === 403 || r.status === 401) {
      set({ isOwner: false, profile: null, status: 'idle' });
      writeCache();
      return null;
    }
    if (r.status !== 200) throw new Error(r.body?.error || `HTTP ${r.status}`);
    set({ profile: r.body.profile, status: 'ready' });
    writeCache();
    return r.body.profile;
  } catch (e) {
    set({ status: 'error', error: e.message });
    return null;
  }
}

// Zapis pól profilu: od razu w aplikacji (przeliczenie PPK / Poduszki / FIRE), na serwerze po 0,8 s bez zmian
let timer = null;
let pending = {};
export function saveProfile(patch, { immediate = false } = {}) {
  if (!snap.isOwner) return Promise.resolve(null);
  set({ profile: { ...(snap.profile || {}), ...patch } });
  pending = { ...pending, ...patch };
  clearTimeout(timer);
  const flush = async () => {
    const body = pending;
    pending = {};
    set({ status: 'saving', error: '' });
    try {
      const r = await ownerApi('profile', { method: 'PUT', body });
      if (r.status !== 200) throw new Error(r.body?.error || `HTTP ${r.status}`);
      // Pola zmienione w trakcie zapisu zostają w aplikacji (wyślą się następnym razem)
      set({ profile: { ...r.body.profile, ...pending }, status: 'saved' });
      writeCache();
      return r.body.profile;
    } catch (e) {
      set({ status: 'error', error: e.message });
      return null;
    }
  };
  if (immediate) return flush();
  return new Promise((resolve) => {
    timer = setTimeout(() => flush().then(resolve), 800);
  });
}

// Odtworzenie z kopii zapasowej (także daty rozruchu Trenera)
export async function restoreProfile(profile) {
  if (!snap.isOwner || !profile || typeof profile !== 'object') return false;
  const r = await ownerApi('profile', { method: 'PUT', body: { ...profile, restore: true } });
  if (r.status === 200) {
    set({ profile: r.body.profile });
    writeCache();
    return true;
  }
  return false;
}

export const ownerSnapshot = () => snap;
const subscribe = (f) => {
  subs.add(f);
  return () => subs.delete(f);
};
export function useOwner() {
  return useSyncExternalStore(subscribe, ownerSnapshot, ownerSnapshot);
}

// Jedno źródło prawdy: zarobki netto i koszty życia z profilu właściciela (null – brak / nie właściciel)
const pos = (v) => (Number(v) > 0 ? Number(v) : null);
export function ownerFinance(s = snap) {
  if (!s.isOwner || !s.profile) return { monthlyNetIncome: null, monthlyLivingCosts: null };
  return { monthlyNetIncome: pos(s.profile.monthlyNetIncome), monthlyLivingCosts: pos(s.profile.monthlyLivingCosts) };
}
export function useOwnerFinance() {
  return ownerFinance(useOwner());
}
