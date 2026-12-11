// Podsumowania AI w Newsach: zapytanie do /api/news-summary (z tokenem sesji Supabase, gdy użytkownik jest
// zalogowany) i pamięć ostatnich podsumowań w przeglądarce. Klucz bez prefiksu „wealth-app-” – pamięć podręczna
// nie trafia do kopii zapasowej ani synchronizacji ustawień.
import { recordAiUsage } from './aiUsage.js';
import { getClient } from './cloud.js';
import { notifyTask, trackTask } from './bgTasks.js';

const CACHE_KEY = 'fintrack-news-ai-v1';
const CACHE_LIMIT = 80;

function readCache() {
  try {
    const v = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}
function writeCache(key, value) {
  try {
    const all = { ...readCache(), [key]: { ...value, at: Date.now() } };
    const keys = Object.keys(all).sort((a, b) => (all[b].at || 0) - (all[a].at || 0));
    localStorage.setItem(CACHE_KEY, JSON.stringify(Object.fromEntries(keys.slice(0, CACHE_LIMIT).map((k) => [k, all[k]]))));
  } catch {
    // brak localStorage – podsumowanie tylko do końca sesji
  }
}

// Ostatnie podsumowania dnia (skrót) dla Trenera AI – klucz wealth-app-* (synchronizacja z kontem → Trener na serwerze
// widzi je w ui_prefs); najwyżej 7 dni, kilkaset znaków na dzień
export const NEWS_DIGESTS_KEY = 'wealth-app-news-digests-v1';
function rememberDigest(value) {
  const s = value?.summary;
  if (!s?.event) return;
  try {
    const day = new Date().toLocaleDateString('sv');
    const list = JSON.parse(localStorage.getItem(NEWS_DIGESTS_KEY) || '[]');
    const entry = { day, event: String(s.event).slice(0, 500), impact: (Array.isArray(s.impact) ? s.impact : []).slice(0, 3).map((x) => String(x).slice(0, 200)), sentiment: s.sentiment || '' };
    const next = [entry, ...(Array.isArray(list) ? list : []).filter((x) => x?.day !== day)].slice(0, 7);
    localStorage.setItem(NEWS_DIGESTS_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent('wealth-app-prefs-changed', { detail: { key: NEWS_DIGESTS_KEY } }));
  } catch {
    // bez zapamiętania – Trener i tak działa
  }
}

export const articleKey = (link) => `a2|${link}`; // a2 – bez wtrącania stopy dywidendy (nowe instrukcje)
// Podsumowanie dnia – klucz z dnia i zestawu artykułów (nowy artykuł = nowe podsumowanie)
const hash = (text) => {
  let h = 5381;
  for (let i = 0; i < text.length; i += 1) h = (h * 33 + text.charCodeAt(i)) >>> 0;
  return h.toString(36);
};
export const digestKey = (day, items) => `d4|${day}|${hash(items.map((it) => it.link).sort().join(' '))}`;
// Skrót z samego tytułu (portal blokował treść) – ważny 30 min, potem ponowna próba pobrania pełnej treści
const TITLE_ONLY_TTL = 30 * 60 * 1000;
export const cachedSummary = (key) => {
  const hit = readCache()[key] || null;
  if (hit?.basis === 'title' && Date.now() - (hit.at || 0) > TITLE_ONLY_TTL) return null;
  return hit;
};

async function sessionToken() {
  try {
    const sb = await getClient();
    const { data } = await sb.auth.getSession();
    return data?.session?.access_token || '';
  } catch {
    return ''; // tryb lokalny bez Supabase
  }
}

// payload: { mode: 'article', link, title, source, pubDate, topic } | { mode: 'digest', label, items }
// To samo podsumowanie zamówione kilka razy naraz (np. podwójne zamontowanie komponentu) – jedno zapytanie
const inflight = new Map();
export function requestSummary(key, payload, { force = false } = {}) {
  if (!force) {
    const hit = cachedSummary(key);
    if (hit) return Promise.resolve(hit);
  }
  if (inflight.has(key)) return inflight.get(key);
  // Działa niezależnie od ekranu: wynik trafia do pamięci podsumowań (po powrocie do Newsów jest od razu), w nagłówku
  // wskaźnik „AI”; podsumowanie dnia – także zadanie na serwerze (zamknięcie aplikacji) i komunikat, gdy nikt nie patrzy
  const digest = payload?.mode === 'digest';
  const done = trackTask('summary', digest ? 'Podsumowanie newsów' : 'Podsumowanie artykułu');
  const p = (digest ? digestJob(key, payload) : fetchSummary(key, payload))
    .then((v) => {
      if (digest && !watchers.get(key)) notifyTask('📰 Podsumowanie newsów gotowe – Newsy', 'success');
      return v;
    })
    .finally(() => {
      inflight.delete(key);
      done();
    });
  inflight.set(key, p);
  return p;
}
// Trwające zapytanie (komponent zamontowany ponownie po zmianie zakładki dołącza do niego)
export const pendingSummary = (key) => inflight.get(key) || null;
// Ekrany wyświetlające dane podsumowanie
const watchers = new Map();
export function watchSummary(key) {
  watchers.set(key, (watchers.get(key) || 0) + 1);
  return () => watchers.set(key, Math.max(0, (watchers.get(key) || 1) - 1));
}
async function digestJob(key, payload) {
  const jobs = await import('./aiJobs.js');
  const jobId = jobs.beginJob('digest', { key });
  try {
    const v = await fetchSummary(key, { ...payload, jobId });
    jobs.endJob(jobId);
    return v;
  } catch (e) {
    jobs.endJob(jobId, { keep: jobs.isNetworkDrop(e) });
    throw e;
  }
}
// Wynik podsumowania dokończonego przez serwer po zamknięciu aplikacji (aiJobs → resumeAiJobs)
export function storeSummary(key, body) {
  if (!key || !body?.summary) return false;
  writeCache(key, { summary: body.summary, basis: body.basis, ...(body.period ? { period: body.period } : {}), ...(body.note ? { note: body.note } : {}), ...(body.via ? { via: body.via } : {}) });
  rememberDigest(body);
  return true;
}

// Kolejka: najwyżej 2 zapytania naraz (kilka rozwiniętych artykułów nie przeciąża limitu Gemini na minutę)
const MAX_PARALLEL = 2;
let running = 0;
const waiting = [];
async function slot(fn) {
  if (running >= MAX_PARALLEL) await new Promise((r) => waiting.push(r));
  running += 1;
  try {
    return await fn();
  } finally {
    running -= 1;
    waiting.shift()?.();
  }
}
const busyAnswer = (res, body) => res.status === 504 || (res.status === 503 && /przeciąż|nie zdążył/i.test(body?.error || ''));

async function post(payload, token) {
  const res = await fetch('/api/news-summary', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(payload),
  });
  return { res, body: await res.json().catch(() => ({})) };
}

async function fetchSummary(key, payload) {
  const token = await sessionToken();
  let { res, body } = await slot(() => post(payload, token));
  // Chwilowe przeciążenie / przekroczony czas po stronie Google – jedna cicha ponowna próba po chwili
  if (busyAnswer(res, body)) {
    await new Promise((r) => setTimeout(r, 3000));
    ({ res, body } = await slot(() => post(payload, token)));
  }
  recordAiUsage(payload.mode === 'digest' ? 'digest' : 'article', body, res.ok && !!body.summary); // licznik zużycia AI
  if (!res.ok || !body.summary) throw new Error(body.error ? `${body.error}${body.detail ? ` – Google: ${body.detail}` : ''}` : (res.status === 404 ? 'Podsumowania AI są dostępne po wdrożeniu na serwerze (Vercel)' : res.status === 504 ? 'Serwer AI nie odpowiedział na czas – spróbuj ponownie za chwilę' : `HTTP ${res.status}`));
  const value = { summary: body.summary, basis: body.basis, ...(body.period ? { period: body.period } : {}), ...(body.note ? { note: body.note } : {}), ...(body.via ? { via: body.via } : {}) };
  writeCache(key, value);
  if (payload.mode === 'digest') rememberDigest(value);
  return value;
}

// Lista zakupów: kategorie produktów przez ten sam punkt AI (tryb „shopping”), w tej samej kolejce zapytań
// i z jedną cichą ponowną próbą przy przeciążeniu. Zwraca { 'nazwa produktu': 'Kategoria' }.
export async function requestShoppingCategories(titles) {
  const items = [...new Set(titles.map((t) => String(t || '').trim()).filter(Boolean))].slice(0, 80);
  if (!items.length) return {};
  const token = await sessionToken();
  // background – automatyczne zadanie w tle (serwer: krótki budżet, wstrzymane po przekroczeniu progu dziennego limitu)
  let { res, body } = await slot(() => post({ mode: 'shopping', items, background: true }, token));
  if (busyAnswer(res, body)) {
    await new Promise((r) => setTimeout(r, 3000));
    ({ res, body } = await slot(() => post({ mode: 'shopping', items, background: true }, token)));
  }
  if (!res.ok || !body.categories) throw new Error(body.error || (res.status === 404 ? 'AI dostępne po wdrożeniu na serwerze (Vercel)' : `HTTP ${res.status}`));
  return body.categories;
}

// Ceny listy zakupów: dopasowanie semantyczne do nazw z paragonów (known) + szacunek ceny rynkowej (AI)
export const requestShoppingPrices = (items, known = []) => callAi({ mode: 'shopping-prices', items, known, background: true });

// Rodzaj produktu dla starszych pozycji paragonów (bez pola product): nazwy → { products: { nazwa: 'Kabanosy' } }
export const requestProductNames = (items) => callAi({ mode: 'products', items, background: true });
// Notatki wydatków: { products: { notatka: 'Hot dog' } } – tylko notatki o jednym produkcie
export const requestNoteProducts = (items) => callAi({ mode: 'products', kind: 'notes', items, background: true });
// Podział Jedzenia: { products: { 'Burger wołowy (sklep: Żabka)': 'Gotowce' } } – grupy z FOOD_GROUPS (spendingStats.js)
export const requestFoodGroups = (items) => callAi({ mode: 'products', kind: 'food', items, background: true });

// Tygodniowy przegląd portfela: dane tygodnia z aplikacji → { review: { headline, drivers, watch, milestone } }
// background – automatyczny przegląd (niedziela / poniedziałek); wygenerowany przyciskiem – akcja użytkownika
export const requestWeeklyReview = (data, { background = false } = {}) => callAi({ mode: 'weekly-review', data, ...(background ? { background: true } : {}) });

// Wspólne wywołanie trybów pomocniczych (paragon, podsumowanie budżetu): kolejka, cicha ponowna próba przy przeciążeniu
async function callAi(payload) {
  const token = await sessionToken();
  // Paragon (akcja użytkownika) bez kolejki – czekając za zadaniami w tle, mógł nie wyjść przed zamknięciem aplikacji
  const run = payload.mode === 'receipt' ? (fn) => fn() : slot;
  let { res, body } = await run(() => post(payload, token));
  if (busyAnswer(res, body)) {
    await new Promise((r) => setTimeout(r, 3000));
    ({ res, body } = await run(() => post(payload, token)));
  }
  // Licznik zużycia AI (Ustawienia); zadania w tle (background) bez komunikatów o limitach – ostrzeżenie dopiero przy Twojej akcji
  if (payload.mode !== 'job-ack') recordAiUsage(payload.mode, body, res.ok, new Date(), { quiet: !!payload.background });
  if (!res.ok) throw new Error(body.error || (res.status === 404 ? 'AI dostępne po wdrożeniu na serwerze (Vercel)' : `HTTP ${res.status}`));
  return body;
}
// jobId – zadanie w tle (wynik zapisany na serwerze, gdy aplikację zamknięto przed odpowiedzią; zob. aiJobs.js)
// extras – tylko właściciel: { ownerExtras: true, shoppingList: [nazwy] } (serwer i tak weryfikuje właściciela)
export const requestReceipt = (image, mime = 'image/jpeg', budgetCategories = [], jobId = '', extras = null) => callAi({ mode: 'receipt', image, mime, ...(budgetCategories.length ? { budgetCategories } : {}), ...(jobId ? { jobId } : {}), ...(extras || {}) });
// Zadania w tle: stan / wynik (GET) i potwierdzenie odbioru (usunięcie z serwera)
export async function fetchAiJob(id) {
  const token = await sessionToken();
  const res = await fetch(`/api/news-summary?job=${encodeURIComponent(id)}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  const body = await res.json().catch(() => ({}));
  // 404 – serwer nie zna zadania; inne błędy (500, 504, 429…) – chwilowe, sprawdzimy ponownie (zadanie zostaje)
  return res.ok ? body : { status: res.status === 401 ? 'auth' : res.status === 404 ? 'unknown' : 'retry', ...(body?.reason ? { reason: body.reason } : {}) };
}
export async function ackAiJob(id) {
  try {
    const token = await sessionToken();
    await fetch('/api/news-summary', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ mode: 'job-ack', jobId: id }) });
  } catch {
    // nieodebrane potwierdzenie – serwer usunie zadanie po 7 dniach
  }
}
export const requestBudgetSummary = (data, { background = false } = {}) => callAi({ mode: 'budget', ...data, ...(background ? { background: true } : {}) });
export async function requestTaskCategories(titles) {
  const items = [...new Set(titles.map((t) => String(t || '').trim()).filter(Boolean))].slice(0, 80);
  if (!items.length) return {};
  const body = await callAi({ mode: 'tasks', items, background: true });
  return body.categories || {};
}

// Statystyka zużycia AI z serwera (Supabase, wszystkie urządzenia): miesiąc per moduł i dzisiejsze wykorzystanie limitu.
// null – brak serwera / logowania (tryb lokalny)
export async function fetchServerAiUsage() {
  try {
    const token = await sessionToken();
    const res = await fetch('/api/news-summary?usage=1', { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (!res.ok) return null;
    const body = await res.json().catch(() => null);
    return body && typeof body === 'object' && 'configured' in body ? body : null;
  } catch {
    return null;
  }
}
