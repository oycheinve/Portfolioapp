// Wykresy wydatków (Budżet) – czyste funkcje, 0 tokenów AI. Wejście: zdarzenia wydatków w jednym kształcie
//   { date: 'RRRR-MM-DD', amount, impulse (kwota zachcianek), list / offList (kwota z listy / poza listą – null, gdy
//     wydatek nie należy do statystyki listy), note, shop, items: [{ name, category, amount, isImpulse }] }
// – w aplikacji z dziennika Budżetu (logEvents), na serwerze (Trener) – z tabeli owner_expense_events (expenseEvents).
import { impulseHint, shopFromNote } from './impulse.js';

const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const pad = (n) => String(n).padStart(2, '0');
export const localDate = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const daysIn = (month) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(y, m, 0).getDate();
};
const dow = (date) => {
  const [y, m, d] = date.split('-').map(Number);
  return (new Date(y, m - 1, d).getDay() + 6) % 7; // 0 = pn … 6 = nd
};
export const WEEKDAYS = ['Pn', 'Wt', 'Śr', 'Cz', 'Pt', 'Sb', 'Nd'];
export const isWeekendDay = (date) => dow(date) >= 4; // Pt–Nd (spotkania / wyjścia)

// Zwrot kaucji (kwota ujemna z „Dodaj zakup”, przełącznik „Zwrot kaucji”): w statystykach pomniejsza wydatki,
// a w podziale „Jedzenia” – grupę „Słodycze i napoje” (kaucja doliczana jest do napojów z paragonów)
export const isDepositRefund = (e) => Number(e?.amount) < 0 && (e.deposit === true || /^zwrot kaucji/i.test(String(e.note || '').trim()));

// Korekta (kwota ujemna bez „Zwrotu kaucji”, np. „Korekta paragonu” po edycji zapisanego paragonu) – pomniejsza
// wydatki tak jak w tabeli Budżetu; bez zachcianek i statystyki listy
// ── Zdarzenia z dziennika Budżetu (wszystkie miesiące) dla wybranych kategorii ──
// match(entry) → true dla wpisów kategorii (np. po nazwie – id wierszy zmieniają się między miesiącami)
export function logEvents(log, match) {
  const out = [];
  for (const list of Object.values(log || {})) {
    for (const e of Array.isArray(list) ? list : []) {
      if (!e || !e.at || !Number(e.amount) || !match(e)) continue;
      const amount = r2(e.amount);
      const deposit = isDepositRefund(e);
      const minus = amount < 0;
      out.push({
        ...(deposit ? { deposit: true } : minus ? { correction: true } : {}),
        date: localDate(e.at),
        amount,
        impulse: minus ? 0 : r2(e.impulseAmount ?? (e.impulse ? amount : 0)),
        list: !minus && e.listAmount !== undefined ? r2(e.listAmount) : null,
        offList: !minus && e.offListAmount !== undefined ? r2(e.offListAmount) : null,
        note: String(e.note || ''),
        impulseNote: String(e.impulseNote || ''),
        receipt: /^(Paragon|Korekta paragonu)/i.test(String(e.note || '')), // podział „Jedzenia” bierze paragony wprost (już po edycji)
      });
    }
  }
  return out.filter((e) => e.date).sort((a, b) => a.date.localeCompare(b.date));
}
// Na serwerze: wiersze owner_expense_events → zdarzenia (pozycje paragonów już z kwotami)
export function expenseEvents(rows) {
  return (rows || []).map((r) => {
    const amount = r2(r.amount);
    const stats = r.count_in_list_stats === true;
    return { ...(isDepositRefund({ amount, note: r.note }) ? { deposit: true } : {}), date: String(r.day), amount, impulse: r2(r.impulse_amount), impulseNote: String(r.impulse_note || ''), list: stats ? r2(r.planned_list_amount) : null, offList: stats ? r2(r.off_list_amount) : null, note: String(r.note || ''), category: String(r.category || ''), kind: r.kind, items: Array.isArray(r.items) ? r.items : [] };
  });
}

// ── Burn-up: narastające wydatki dzień po dniu vs linia planu + projekcja (spendingPace) ──
// target – kwota wydana z tabeli Budżetu: gdy dziennik się z nią nie zgadza (ręczna zmiana „Wydano” w Edytuj, edycje
// paragonów sprzed zapisu korekt w dzienniku), linia „Wydane” jest proporcjonalnie dopasowana do tabeli
export function burnup(events, month, planned, pace = null, now = new Date(), target = null) {
  const n = daysIn(month);
  const byDay = new Array(n + 1).fill(0);
  for (const e of events) if (e.date.slice(0, 7) === month) byDay[Number(e.date.slice(8))] += e.amount;
  const current = `${now.getFullYear()}-${pad(now.getMonth() + 1)}` === month;
  const lastDay = current ? now.getDate() : month < `${now.getFullYear()}-${pad(now.getMonth() + 1)}` ? n : 0;
  const rows = [];
  let sum = 0;
  for (let d = 1; d <= n; d += 1) {
    sum += byDay[d];
    const row = { day: d, ideal: r2((planned * d) / n) };
    if (d <= lastDay) row.actual = r2(sum);
    rows.push(row);
  }
  const last = rows[lastDay - 1];
  if (last && Number.isFinite(target) && Math.abs(target - last.actual) >= 0.01) {
    const end = last.actual;
    for (let d = 1; d <= lastDay; d += 1) rows[d - 1].actual = r2(end > 0 ? (rows[d - 1].actual * target) / end : d === lastDay ? target : rows[d - 1].actual);
    rows.adjusted = r2(target - end);
  }
  // Projekcja: od dzisiejszej sumy do prognozy na koniec miesiąca (istniejący algorytm tempa – spendingPace)
  if (current && pace?.projected > 0 && lastDay < n) {
    const start = rows[lastDay - 1]?.actual ?? 0;
    for (let d = lastDay; d <= n; d += 1) rows[d - 1].projected = r2(start + ((pace.projected - start) * (d - lastDay)) / Math.max(1, n - lastDay));
  }
  return rows;
}

// ── Potrzeby vs zachcianki i z listy vs poza listą – tydzień po tygodniu (dni 1–7, 8–14, …) ──
export function weeklyMix(events, month) {
  const n = daysIn(month);
  const weeks = [];
  for (let s = 1; s <= n; s += 7) weeks.push({ label: `${s}–${Math.min(n, s + 6)}`, needs: 0, impulse: 0, list: 0, offList: 0 });
  for (const e of events) {
    if (e.date.slice(0, 7) !== month) continue;
    const w = weeks[Math.floor((Number(e.date.slice(8)) - 1) / 7)];
    w.impulse = r2(w.impulse + e.impulse);
    w.needs = r2(w.needs + e.amount - e.impulse);
    if (e.list !== null) {
      w.list = r2(w.list + e.list);
      w.offList = r2(w.offList + (e.offList ?? 0));
    }
  }
  return weeks;
}
// Historia ostatnich `count` miesięcy (do `month` włącznie)
export function monthsHistory(events, month, count = 6) {
  const months = [];
  let [y, m] = month.split('-').map(Number);
  for (let i = 0; i < count; i += 1) {
    months.unshift(`${y}-${pad(m)}`);
    m -= 1;
    if (!m) {
      m = 12;
      y -= 1;
    }
  }
  return months.map((key) => {
    const own = events.filter((e) => e.date.slice(0, 7) === key);
    const impulse = r2(own.reduce((s, e) => s + e.impulse, 0));
    const total = r2(own.reduce((s, e) => s + e.amount, 0));
    const listed = own.filter((e) => e.list !== null);
    return { month: key, label: `${pad(Number(key.slice(5)))}.${key.slice(2, 4)}`, total, impulse, needs: r2(total - impulse), list: r2(listed.reduce((s, e) => s + e.list, 0)), offList: r2(listed.reduce((s, e) => s + (e.offList ?? 0), 0)) };
  });
}

// ── Podział wewnętrzny „Jedzenia” (słownik notatek i pozycji / sklepów z paragonów) ──
export const FOOD_GROUPS = ['Spożywcze', 'Na mieście / dostawy', 'Słodycze i napoje', 'Gotowce'];
const fold = (t) => ` ${String(t || '').toLowerCase().replace(/ł/g, 'l').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()} `;
const EAT_OUT = [' pizz', ' kebab', ' kebs', ' burger', ' mcdonald', ' mc donald', ' mcd ', ' kfc', ' subway', ' pyszne', ' glovo', ' uber eats', ' ubereats', ' wolt', ' bolt food', ' restaurac', ' bistro', ' bar ', ' kawiarn', ' na wynos', ' z dowozem', ' dowoz', ' dostaw', ' sushi', ' zapiekank', ' obiad na miescie', ' na miescie', ' lunch', ' stolowk', ' starbucks', ' costa', ' food truck', ' ramen', ' pho ', ' thai', ' kfc'];
const READY = [' danie gotowe', ' dania gotowe', ' gotowe danie', ' gotowiec', ' gotowce', ' gotowy obiad', ' lasagne', ' pierogi mrozon', ' zupa w kubku', ' zupka chinsk', ' hot dog', ' hotdog', ' kanapka', ' sandwich', ' wrap', ' salatka gotowa', ' pizza mrozon', ' mrozonka', ' frytki mrozon', ' zabka cafe'];
const SWEETS_SHOP_CATS = new Set(['Słodycze i przekąski']);
// Sklepy typu convenience: kanapki, burgery, panini, tortille, hot-dogi z lady to gotowce, nie „na mieście”
const CONVENIENCE = [' zabka', ' zabce', ' freshmarket', ' carrefour express', ' orlen', ' circle k', ' bp ', ' shell', ' moya', ' amic', ' lewiatan', ' stokrotka express'];
const READY_SNACKS = [' burger', ' panini', ' tortill', ' bulka z', ' kanapk', ' zapiekank', ' wrap', ' hot dog', ' hotdog', ' pizza', ' salatk', ' bagiet'];
// Grupy przypisane przez AI (wealth-app-food-groups-v1: { nazwa po normalizacji: grupa }) – mają pierwszeństwo przed słownikiem
export const FOOD_GROUPS_KEY = 'wealth-app-food-groups-v1';
export const foodKey = (name) => fold(name).trim().slice(0, 80);
export function readFoodGroups() {
  try {
    const v = JSON.parse(localStorage.getItem(FOOD_GROUPS_KEY) || 'null');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}
export function writeFoodGroups(asked, result = {}) {
  const all = { ...readFoodGroups() };
  for (const n of asked) all[foodKey(n)] = FOOD_GROUPS.includes(result[n]) ? result[n] : '';
  try {
    localStorage.setItem(FOOD_GROUPS_KEY, JSON.stringify(all));
    window.dispatchEvent(new CustomEvent('wealth-app-prefs-changed', { detail: { key: FOOD_GROUPS_KEY } }));
  } catch {
    // brak localStorage
  }
  return all;
}
export function foodGroup({ name = '', category = '', shop = '' }, ai = null) {
  const own = ai?.[foodKey(name)];
  if (own && FOOD_GROUPS.includes(own)) return own;
  const t = fold(`${name} ${shop}`);
  if (CONVENIENCE.some((w) => fold(shop).includes(w)) && READY_SNACKS.some((w) => fold(name).includes(w))) return 'Gotowce';
  if (EAT_OUT.some((w) => t.includes(w))) return 'Na mieście / dostawy';
  if (READY.some((w) => t.includes(w))) return 'Gotowce';
  if (SWEETS_SHOP_CATS.has(category) || impulseHint(name)) return 'Słodycze i napoje';
  return 'Spożywcze';
}
// receipts – paragony z pozycjami ({ shop, date, month?, items: [{ name, category, price, rowId|rowName }] });
// itemMatch(item) – pozycja należy do wybranych kategorii budżetu. Wydatki ręczne – po notatce.
// Sklep nierozpoznany przez skaner (puste pole albo ogólnik zamiast nazwy)
const unknownShop = (s) => /^(|paragon(\s+fiskalny)?|sklep|nieznany|brak|inny|inne|unknown|n\/a|-+|\?+)$/i.test(String(s || '').trim());
export function foodSplit(events, receipts, month, itemMatch, ai = null) {
  const out = Object.fromEntries(FOOD_GROUPS.map((g) => [g, 0]));
  const shops = {};
  let other = 0; // paragony bez rozpoznanego sklepu – „Inne”, poza rankingiem (na dole listy)
  const addShop = (name, v) => {
    const k = String(name || '').trim();
    if (k) shops[k] = r2((shops[k] || 0) + v);
  };
  for (const e of events) {
    if (e.date.slice(0, 7) !== month || e.receipt) continue;
    if (e.deposit) {
      out['Słodycze i napoje'] += e.amount; // zwrot kaucji – ujemny, bez sklepu
      continue;
    }
    if (e.items?.length) {
      for (const it of e.items) out[foodGroup({ name: it.name, category: it.category }, ai)] += Number(it.amount) || 0;
    } else if (e.impulse > 0 && e.impulse < e.amount) {
      // Wpis ręczny „Częściowo”: zachcianka wg „Co było zachcianką?” (albo notatki), reszta wg notatki
      const imp = e.impulseNote || e.note;
      out[impulseHint(imp) ? foodGroup({ name: imp }, ai) : 'Słodycze i napoje'] += e.impulse;
      const g = foodGroup({ name: e.note }, ai); // potrzeby z tej samej notatki: słowa zachcianek już policzone wyżej
      out[g === 'Słodycze i napoje' ? 'Spożywcze' : g] += e.amount - e.impulse;
    } else out[foodGroup({ name: e.note }, ai)] += e.amount;
    // Sklep z notatki („Biedronka: …”, „Żabka energetyk…”, „Sklep – opis”)
    const shop = shopFromNote(e.note);
    if (shop && shop.length <= 24) addShop(shop, e.amount);
  }
  for (const rc of receipts || []) {
    const m = rc.month || String(rc.date || '').slice(0, 7);
    if (m !== month) continue;
    for (const it of rc.items || []) {
      if (!itemMatch(it)) continue;
      const v = (Number(it.price) || 0) / (it.half ? 2 : 1);
      out[foodGroup({ name: it.name, category: it.category, shop: rc.shop }, ai)] += v;
      if (unknownShop(rc.shop)) other = r2(other + v);
      else addShop(rc.shop, v);
    }
  }
  const groups = FOOD_GROUPS.map((g) => ({ group: g, amount: Math.max(0, r2(out[g])) }));
  const topShops = Object.entries(shops)
    .map(([shop, amount]) => ({ shop, amount }))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 5);
  return { groups, topShops, otherShops: other > 0.004 ? other : 0, total: r2(groups.reduce((s, g) => s + g.amount, 0)) };
}

// Nazwy z podziału „Jedzenia” w miesiącu, jeszcze bez oceny AI: [{ name, ask: 'nazwa (sklep)' }] (do 60)
export function foodNamesToClassify(events, receipts, month, itemMatch, ai = {}, limit = 60) {
  const out = new Map();
  const add = (name, shop) => {
    const n = String(name || '').trim();
    const k = foodKey(n);
    if (!k || k in ai || out.has(k)) return;
    out.set(k, { name: n.slice(0, 100), ask: shop && !unknownShop(shop) ? `${n.slice(0, 100)} (sklep: ${String(shop).slice(0, 30)})` : n.slice(0, 100) });
  };
  for (const e of events) {
    if (e.date.slice(0, 7) !== month || e.receipt || e.deposit) continue;
    if (e.items?.length) for (const it of e.items) add(it.name);
    else add(e.note);
  }
  for (const rc of receipts || []) {
    if ((rc.month || String(rc.date || '').slice(0, 7)) !== month) continue;
    for (const it of rc.items || []) if (itemMatch(it)) add(it.name, rc.shop);
  }
  return [...out.values()].slice(0, limit);
}

// ── Średni wydatek wg dnia tygodnia (ostatnie `days` dni do `today`) + Pn–Cz vs Pt–Nd ──
export function weekdayStats(events, today, days = 56) {
  const end = new Date(`${today}T12:00:00`);
  const totals = new Array(7).fill(0);
  const counts = new Array(7).fill(0);
  const byDate = {};
  for (const e of events) byDate[e.date] = (byDate[e.date] || 0) + e.amount;
  const first = events.length ? events[0].date : today;
  for (let i = 0; i < days; i += 1) {
    const d = new Date(end);
    d.setDate(end.getDate() - i);
    const key = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    if (key < first) break;
    const w = dow(key);
    counts[w] += 1;
    totals[w] += byDate[key] || 0;
  }
  const avg = totals.map((t, i) => (counts[i] ? r2(t / counts[i]) : 0));
  const part = (idx) => {
    const c = idx.reduce((s, i) => s + counts[i], 0);
    return c ? r2(idx.reduce((s, i) => s + totals[i], 0) / c) : 0;
  };
  return { days: WEEKDAYS.map((label, i) => ({ label, avg: avg[i], weekend: i >= 4 })), monThu: part([0, 1, 2, 3]), friSun: part([4, 5, 6]), sampleDays: counts.reduce((a, b) => a + b, 0) };
}
