// Etap 1B – ciche zbieranie danych właściciela (0 zapytań AI): zdarzenia wydatków / paragonów, codzienne migawki
// limitów budżetu i Lista zakupów jako kontekst skanera. Wszystko wyłącznie, gdy serwer potwierdził właściciela
// (ownerSnapshot().isOwner) – dla innych kont funkcje nic nie robią. Zapis przez /api/owner (serwer: 403 dla innych);
// nieudane wysyłki czekają w kolejce na urządzeniu (fintrack-owner-queue) i idą przy kolejnej okazji.
import { ownerApi, ownerSnapshot } from './owner.js';
import { expenseStatsOn } from './expenseStats.js';
import { monthKey, readBudget, readBudgetLog } from './budget.js';
import { getSession, isLocalMode } from './cloud.js';
import { cloudStore, localStore } from './shopping.js';
import { buildPriceIndex, estimatePrice, readAiPrices, readPriceOverrides } from './shoppingPrices.js';

export const isOwnerNow = () => ownerSnapshot().isOwner === true;
// Zbieranie statystyk: właściciel albo konto z włączonymi „Statystykami wydatków” (serwer zapisuje tylko własne wiersze)
const trackingOn = () => expenseStatsOn();
const QUEUE_KEY = 'fintrack-owner-queue';
const SENT_KEY = 'fintrack-owner-plan-sent';
const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const readJson = (k, def) => {
  try {
    return JSON.parse(localStorage.getItem(k) || 'null') ?? def;
  } catch {
    return def;
  }
};
const writeJson = (k, v) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    // brak localStorage
  }
};

// ── Kolejka wysyłek (offline / chwilowy błąd) ──
async function send(job) {
  const r = await ownerApi(job.op, { method: job.method, body: job.body, query: job.query || '' });
  if (r.status === 403 || r.status === 401) return 'drop'; // nie właściciel / wylogowany – bez ponawiania
  if (r.status >= 200 && r.status < 300) return 'ok';
  if (r.status === 400) return 'drop';
  return 'retry';
}
let flushing = false;
async function flush() {
  if (flushing || !trackingOn()) return;
  flushing = true;
  try {
    let q = readJson(QUEUE_KEY, []);
    while (q.length) {
      let res;
      try {
        res = await send(q[0]);
      } catch {
        res = 'retry';
      }
      if (res === 'retry') break;
      q = q.slice(1);
      writeJson(QUEUE_KEY, q);
    }
  } finally {
    flushing = false;
  }
}
function enqueue(job) {
  if (!trackingOn()) return;
  const q = readJson(QUEUE_KEY, []).filter((j) => !(job.key && j.key === job.key));
  writeJson(QUEUE_KEY, [...q, job].slice(-300));
  flush();
}
export const flushOwnerQueue = flush;

// ── Wydatki ──
const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
export function recordExpense(ev) {
  if (!trackingOn() || !ev?.id) return;
  enqueue({ key: `e:${ev.id}`, op: 'expense', method: 'POST', body: { day: localDay(), month: monthKey(), occurredAt: new Date().toISOString(), ...ev } });
}
export function deleteExpenseEvent(id) {
  if (!trackingOn() || !id) return;
  enqueue({ key: `e:${id}`, op: 'expense', method: 'DELETE', query: `&id=${encodeURIComponent(id)}` });
}

// Ostatnie notatki w kategorii (dziennik Budżetu, wszystkie miesiące, najnowsze najpierw) – pigułki pod polem notatki
export function recentNotes(rowId, rowName, limit = 5, log = readBudgetLog()) {
  const all = Object.values(log).flat().filter((e) => e && String(e.note || '').trim() && (e.rowId === rowId || (rowName && e.name === rowName)));
  all.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
  const out = [];
  for (const e of all) {
    const n = String(e.note).trim();
    if (/^Paragon/i.test(n)) continue;
    if (!out.some((x) => x.toLowerCase() === n.toLowerCase())) out.push(n);
    if (out.length >= limit) break;
  }
  return out;
}

// ── Codzienna migawka limitów budżetu (bieżący miesiąc): po zmianie planu albo raz dziennie ──
export function currentPlan(month = monthKey()) {
  return (readBudget()[month] || [])
    .filter((r) => String(r?.name || '').trim())
    .map((r) => ({ id: r.id, name: String(r.name).trim(), planned: round2(String(r.planned ?? '').replace(',', '.')), ...(r.variable ? { variable: true } : {}) }));
}
let snapTimer = null;
export function scheduleBudgetSnapshot(delay = 2500) {
  if (!trackingOn()) return;
  clearTimeout(snapTimer);
  snapTimer = setTimeout(() => {
    const month = monthKey();
    const plan = currentPlan(month);
    if (!plan.length) return;
    const day = localDay();
    const sig = `${day}|${JSON.stringify(plan)}`;
    if (readJson(SENT_KEY, '') === sig) return;
    writeJson(SENT_KEY, sig);
    enqueue({ key: `s:${day}`, op: 'budget-snapshot', method: 'POST', body: { month, day, plan } });
  }, delay);
}

// ── Lista zakupów: niezaznaczone pozycje (wszystkie listy) z szacunkiem ceny – kontekst skanera paragonów ──
async function shoppingStore() {
  try {
    const user = isLocalMode() ? null : (await getSession())?.user;
    if (user) return cloudStore(user.id);
  } catch {
    // tryb lokalny
  }
  return localStore;
}
const RECENT_DONE_MS = 48 * 3600 * 1000;
export async function openShoppingItems() {
  if (!trackingOn()) return { items: [], store: null };
  let store = await shoppingStore();
  let data;
  try {
    data = await store.load();
  } catch {
    store = localStore; // brak tabel w chmurze – lista lokalna
    data = await store.load();
  }
  const index = buildPriceIndex();
  const overrides = readPriceOverrides();
  const ai = readAiPrices();
  // Także pozycje odhaczone w ciągu ostatnich 48 h (skreślone w sklepie, paragon skanowany później) – liczą się jako
  // „z listy”, ale nie są odhaczane ponownie (done: true)
  const since = Date.now() - RECENT_DONE_MS;
  const recent = (i) => i.done && Date.parse(i.doneAt || '') >= since;
  const items = (data.items || [])
    .filter((i) => (!i.done || recent(i)) && String(i.title || '').trim())
    .sort((a, b) => Number(!!a.done) - Number(!!b.done)) // najpierw nieodhaczone (limit 60)
    .slice(0, 60)
    .map((i) => ({ id: i.id, title: String(i.title).trim(), quantity: i.quantity || '', done: !!i.done, estimate: estimatePrice(i.title, i.quantity, index, overrides, ai)?.total ?? null }));
  return { items, store };
}
export async function markShoppingDone(store, ids) {
  if (!store || !ids.length) return 0;
  const at = new Date().toISOString();
  let n = 0;
  for (const id of ids) {
    try {
      await store.setDone(id, true, at);
      n += 1;
    } catch {
      // pozycja usunięta w międzyczasie
    }
  }
  return n;
}
