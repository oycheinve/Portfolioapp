// Szacowanie cen na liście zakupów z historii przeskanowanych paragonów (`wealth-app-receipts-v1`).
// • Dopasowanie produktu z listy („szynka”) do pozycji paragonów („Szynka konserwowa 200 g”): każde słowo z listy
//   musi pasować do początku słowa z paragonu (bez wielkości liter i polskich znaków, z tolerancją końcówek:
//   szynka / szynki / szynkowa); pełna zgodność nazwy ma pierwszeństwo.
// • Cena za sztukę: wartość pozycji / ilość (dla ilości całkowitych, np. 2 × mleko); dla wagi (kg) – cała pozycja,
//   tak jak zwykle się ją kupuje. Szacunek: średnia arytmetyczna ważona liczbą kupionych sztuk (na wagę – kilogramów) z całej historii; podgląd pokazuje sposób obliczenia i ostatnią cenę.
// • Korekta użytkownika (`wealth-app-shopping-prices-v1`, per użytkownik – urządzenie + chmura) ma pierwszeństwo,
//   dopóki nie pojawi się nowszy paragon z tym produktem (wtedy wraca cena z paragonu).
// • AI (fallback, `wealth-app-shopping-ai-prices-v1`): gdy słowa nie pasują – dopasowanie semantyczne do nazwy z paragonów
//   (match → cena z historii tej pozycji), a gdy produktu nigdy nie kupowano – szacunek ceny rynkowej (source 'ai').
//   Wynik zapamiętany per produkt; szacunki rynkowe odświeżane po AI_TTL_DAYS.
// • Waga: pozycja ważona na paragonie (unit „kg” od AI albo ilość niecałkowita, np. 0,734) daje też cenę za kg
//   (wartość / waga). Ilość na liście z jednostką wagi („1,5 kg”, „500 g”, „50 dag”) → koszt = cena za kg × waga
//   (z paragonów, Twojej ceny za kg albo szacunku AI za kg). Ilość w sztukach – jak dotąd (cena za sztukę / typowy
//   zakup na wagę × liczba sztuk). Brak ceny za kg przy ilości w wadze – cena jak bez ilości (bez przeliczenia).
import { PREFS_CHANGED_EVENT, readBudgetLog } from './budget.js';
import { readReceipts } from './receipts.js';

export const PRICES_KEY = 'wealth-app-shopping-prices-v1';
export const AI_PRICES_KEY = 'wealth-app-shopping-ai-prices-v1';
const AI_TTL_DAYS = 60;

const fold = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/ł/g, 'l')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
const words = (s) => fold(s).split(/[^a-z]+/).filter((w) => w.length >= 3);
export const priceKey = (title) => fold(title).replace(/\s+/g, ' ').trim();
const stem = (w) => w.slice(0, Math.max(3, w.length - 2)); // szynka → szyn, mleko → mle(ko)
const round2 = (v) => Math.round(v * 100) / 100;
// Klucz rodzaju bez odmiany i zdrobnień: „Kabanos”, „Kabanosy”, „Kabanoski” → „kabanos”; „Parówka” / „Parówki” → „parow”
const stemPl = (w) => {
  let x = w.replace(/(eczki|eczek|ami|ach|ki|ek|ow|y|i|e|a)$/, '');
  if (x.length < 3) return w;
  if (x.endsWith('k') && x.length > 4) x = x.slice(0, -1); // parówka → parowk → parow, ziemniak → ziemnia
  return x;
};
export const canonKey = (title) => priceKey(title).split(/[^a-z0-9]+/).filter(Boolean).map((w) => (/^[a-z]+$/.test(w) ? stemPl(w) : w)).join(' ');

// Ogólna nazwa produktu pozycji paragonu (jak na liście zakupów): pole `product` od AI („Kabanosy”, „Parówki”,
// „Coca-Cola”, „Oreo”), a dla starszych paragonów – lokalnie: marka będąca nazwą produktu albo pierwsze słowo nazwy
// („KABANOSY TARCZYŃSKI 105G” → „Kabanosy”). Marka zwykłych produktów nie dzieli ich na osobne pozycje.
const BRAND_PRODUCTS = ['Coca-Cola', 'Pepsi', 'Oreo', 'Nutella', 'Red Bull', 'Monster', 'Pringles', 'Sprite', 'Fanta', 'Kinder Bueno', 'Kinder', 'Snickers', 'Twix', 'Bounty', 'Milka', 'Lays', 'Tymbark', 'Tiger', 'Oshee', 'Haribo', 'Prince Polo', 'Grześki', 'Lion', 'KitKat', 'Raffaello', 'Skittles', 'Mentos', 'Tic Tac', 'Lipton', 'Nestea', 'Frugo', 'Kubuś', 'Danonki', 'Monte', 'Activia'];
const BRAND_KEYS = BRAND_PRODUCTS.map((b) => [` ${fold(b).replace(/[^a-z0-9]+/g, ' ').trim()} `, b]).sort((a, b) => b[0].length - a[0].length);
const cap = (w) => w.charAt(0).toLocaleUpperCase('pl') + w.slice(1).toLocaleLowerCase('pl');
export function genericName(name) {
  const t = ` ${fold(name).replace(/[^a-z0-9]+/g, ' ').trim()} `;
  const brand = BRAND_KEYS.find(([k]) => t.includes(k) || t.replace(/ /g, '').includes(k.replace(/ /g, '')));
  if (brand) return brand[1];
  const w = String(name || '').split(/[\s,./]+/).find((x) => /^\p{L}{3,}$/u.test(x));
  return w ? cap(w) : '';
}
// Rodzaje produktów nadane przez AI starszym pozycjom paragonów (bez pola `product`): { klucz nazwy: rodzaj };
// pusty tekst = AI nie rozpoznało (zostaje lokalne genericName, bez ponownego pytania)
export const PRODUCT_NAMES_KEY = 'wealth-app-product-names-v1';
let namesRaw = null;
let namesMap = {};
export function readProductNames() {
  try {
    const raw = localStorage.getItem(PRODUCT_NAMES_KEY) || '{}';
    if (raw !== namesRaw) {
      const v = JSON.parse(raw);
      namesMap = v && typeof v === 'object' ? v : {};
      namesRaw = raw;
    }
  } catch {
    namesMap = {};
  }
  return namesMap;
}
const aiProductOf = (it) => String(it?.product || '').trim() || String(readProductNames()[priceKey(it?.name)] || '').trim();
export const productNameOf = (it) => aiProductOf(it) || genericName(it?.name);
// Rodzaj dla nazwy z pamięci listy: od AI; bez odpowiedzi AI – nazwa bez zmian (localOnly: lokalna reguła)
export const kindOfListName = (name, localOnly = false) => String(readProductNames()[priceKey(name)] || '').trim() || (localOnly && /\s/.test(String(name).trim()) ? genericName(name) || name : name);
// Nazwy z paragonów bez rodzaju od AI – do jednorazowej klasyfikacji (tylko nazwy, bez cen)
// extra – wieloczłonowe nazwy wpisywane wcześniej na listę („Chipsy masło z solą”) – też sprowadzane do rodzaju
export function unclassifiedNames(receipts = readReceipts(), limit = 60, extra = []) {
  const names = readProductNames();
  const out = new Map();
  for (const r of receipts) for (const it of r.items || []) if (it.name && !String(it.product || '').trim() && !(priceKey(it.name) in names)) out.set(priceKey(it.name), it.name);
  for (const n of extra) if (/\s/.test(String(n).trim()) && !(priceKey(n) in names)) out.set(priceKey(n), n);
  return [...out.values()].slice(0, limit);
}
export function writeProductNames(asked, result = {}) {
  const all = { ...readProductNames() };
  const byKey = new Map(Object.entries(result).map(([k, v]) => [priceKey(k), String(v || '').replace(/\s+/g, ' ').trim().slice(0, 40)]));
  for (const n of asked) all[priceKey(n)] = byKey.get(priceKey(n)) || '';
  try {
    localStorage.setItem(PRODUCT_NAMES_KEY, JSON.stringify(all));
    window.dispatchEvent(new CustomEvent(PREFS_CHANGED_EVENT, { detail: { key: PRODUCT_NAMES_KEY } }));
  } catch {
    // brak localStorage
  }
  syncPriceBase();
}

// Notatki wpisów „Dodaj zakup” opisujące JEDEN produkt („hot dog”, „kawa na stacji”) → cała kwota wpisu to jego cena.
// AI raz ocenia notatkę (`wealth-app-note-products-v1`: { notatka: rodzaj | '' – nie jeden produkt }); wpisy
// z paragonów (mają własne pozycje), zwroty kaucji i korekty (kwota ≤ 0) pomijane.
export const NOTE_PRODUCTS_KEY = 'wealth-app-note-products-v1';
const noteKey = (t) => String(t || '').replace(/\s+/g, ' ').trim().toLowerCase();
export function readNoteProducts() {
  try {
    const v = JSON.parse(localStorage.getItem(NOTE_PRODUCTS_KEY) || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}
// Wpisy dziennika jako zakupy: części jednego wpisu (podział na kategorie – ten sam czas i notatka) sumowane
function logPurchases(log = readBudgetLog()) {
  const by = new Map();
  for (const list of Object.values(log || {})) {
    for (const e of Array.isArray(list) ? list : []) {
      const note = String(e?.note || '').trim();
      if (!note || note.length > 60 || /^(paragon|korekta paragonu)\b/i.test(note) || e.deposit || e.correction || !(Number(e.amount) > 0)) continue;
      const id = `log:${e.at || ''}|${noteKey(note)}`;
      const g = by.get(id) || { id, note, amount: 0, date: String(e.at || '').slice(0, 10) };
      g.amount += Number(e.amount);
      by.set(id, g);
    }
  }
  return [...by.values()];
}
export function unclassifiedNotes(log = readBudgetLog(), limit = 40) {
  const known = readNoteProducts();
  return [...new Set(logPurchases(log).map((g) => g.note).filter((n) => !(noteKey(n) in known)))].slice(0, limit);
}
export function writeNoteProducts(asked, result = {}) {
  const all = { ...readNoteProducts() };
  const byKey = new Map(Object.entries(result).map(([k, v]) => [noteKey(k), String(v || '').replace(/\s+/g, ' ').trim().slice(0, 40)]));
  for (const n of asked) all[noteKey(n)] = byKey.get(noteKey(n)) || '';
  try {
    localStorage.setItem(NOTE_PRODUCTS_KEY, JSON.stringify(all));
    window.dispatchEvent(new CustomEvent(PREFS_CHANGED_EVENT, { detail: { key: NOTE_PRODUCTS_KEY } }));
  } catch {
    // brak localStorage
  }
  syncPriceBase();
}

// ── Baza cen produktów (`wealth-app-product-prices-v1`, synchronizowana z kontem jak inne klucze wealth-app-*) ──
// Liczona lokalnie z paragonów, bez AI – aktualizowana przy każdym zapisie / edycji / usunięciu paragonu:
//   r: { id paragonu: { d: data, i: [[nazwa, rodzaj, cena za szt., sztuki, cena za kg | 0, kg | 0, rodzaj od AI 1 | 0]] } }
//   p: { rodzaj: { n: nazwa, c: liczba zakupów, w: sztuk, avg: średnia ważona, h: { cena: sztuk }, last, ld } }
// Paragony usunięte przez limit historii (najstarsze) zostają w bazie; usunięte przez Ciebie – znikają z cen.
export const PRICE_BASE_KEY = 'wealth-app-product-prices-v1';
const MAX_RECEIPTS = 500;
function receiptRows(r) {
  const i = [];
  for (const it of r.items || []) {
    const price = Number(it.price);
    if (!it.name || !(price > 0)) continue;
    const q = Number(it.quantity);
    const net = price - (Number(it.deposit) || 0); // cena bez kaucji (kaucja doliczana przy szacunku)
    if (!(net > 0)) continue;
    const whole = q >= 1 && Number.isInteger(q);
    // Ważone: oznaczone przez AI („kg”) albo ilość niecałkowita (waga w kg)
    const weighed = q > 0 && q < 50 && (it.unit === 'kg' || !Number.isInteger(q));
    i.push([it.name, productNameOf(it), round2(whole ? net / q : net), whole ? q : 1, weighed ? round2(net / q) : 0, weighed ? q : 0, aiProductOf(it) ? 1 : 0]);
  }
  return { d: r.date || String(r.savedAt || '').slice(0, 10), i };
}
const rowsToIndex = (r) => {
  const out = [];
  for (const { d, i } of Object.values(r)) for (const [name, product, unit, n, perKg, kg, ai] of i) out.push({ name, product, ...(ai ? { ai: true } : {}), pkey: priceKey(product), ckey: canonKey(product), words: words(name), full: priceKey(name), unit, n, ...(perKg > 0 ? { perKg, kg } : {}), date: d });
  return out.sort((a, b) => String(b.date).localeCompare(String(a.date))); // najnowsze najpierw
};
function aggregate(index) {
  const by = {};
  for (const x of index) {
    if (!x.ckey) continue;
    (by[x.ckey] ||= { hits: [] }).hits.push(x);
  }
  for (const g of Object.values(by)) Object.assign(g, displayName(g.hits));
  const p = {};
  for (const [k, g] of Object.entries(by)) {
    const h = {};
    for (const x of g.hits) h[x.unit.toFixed(2)] = (h[x.unit.toFixed(2)] || 0) + x.n;
    p[k] = { n: g.n, c: g.hits.length, w: g.hits.reduce((s, x) => s + x.n, 0), avg: weightedAvg(g.hits, (x) => x.unit).avg, h, last: g.hits[0].unit, ld: g.hits[0].date };
  }
  return p;
}
export function readPriceBase() {
  try {
    const v = JSON.parse(localStorage.getItem(PRICE_BASE_KEY) || 'null');
    return v && v.r && typeof v.r === 'object' ? v : { v: 1, r: {}, p: {} };
  } catch {
    return { v: 1, r: {}, p: {} };
  }
}
export function syncPriceBase(receipts = readReceipts(), log = readBudgetLog()) {
  const prev = readPriceBase();
  const r = {};
  for (const rc of receipts) {
    const rows = receiptRows(rc);
    if (rows.i.length) r[rc.id || `${rows.d}|${rc.shop || ''}|${rc.total || 0}`] = rows;
  }
  // Wpisy „Dodaj zakup” z notatką o jednym produkcie (ocena AI) – 1 szt. za całą kwotę
  const notes = readNoteProducts();
  for (const g of logPurchases(log)) {
    const product = String(notes[noteKey(g.note)] || '').trim();
    if (product) r[g.id] = { d: g.date, i: [[g.note, product, round2(g.amount), 1, 0, 0, 1]] };
  }
  // Najstarsze paragony wypchnięte przez limit historii – ich ceny zostają w bazie
  if (receipts.length >= MAX_RECEIPTS) {
    const oldest = receipts.reduce((m, x) => (String(x.date || '') < m ? String(x.date || '') : m), '9999');
    for (const [id, v] of Object.entries(prev.r)) if (!r[id] && !id.startsWith('log:') && !receipts.some((x) => x.id === id) && String(v.d) <= oldest) r[id] = v;
  }
  if (JSON.stringify(r) === JSON.stringify(prev.r) && prev.p) return prev;
  const base = { v: 1, at: new Date().toISOString().slice(0, 10), r, p: aggregate(rowsToIndex(r)) };
  try {
    localStorage.setItem(PRICE_BASE_KEY, JSON.stringify(base));
    // po bieżącym renderze (wywołanie także z useMemo) – zapis w chmurze
    setTimeout(() => window.dispatchEvent(new CustomEvent(PREFS_CHANGED_EVENT, { detail: { key: PRICE_BASE_KEY } })), 0);
  } catch {
    // brak localStorage / brak miejsca – ceny liczone w pamięci
  }
  return base;
}

// Indeks pozycji z bazy cen (aktualizowanej z paragonów): [{ name, product, pkey, words, full, unit, n, date }]
export const buildPriceIndex = (receipts = readReceipts()) => rowsToIndex(syncPriceBase(receipts).r);

// Pozycje paragonów dla produktu z listy: ta sama nazwa, ten sam rodzaj produktu („Parówki” – wszystkie parówki,
// niezależnie od marki) albo wszystkie słowa z listy w nazwie („Kabanosy Tarczyński” – tylko te od Tarczyńskiego)
function matches(index, title) {
  const key = priceKey(title);
  if (!key) return [];
  const ws = words(title);
  const ck = canonKey(title);
  return index.filter((x) => x.full === key || x.ckey === ck || (ws.length > 0 && ws.every((w) => x.words.some((r) => r.startsWith(stem(w))))));
}
// Średnia arytmetyczna ważona (jak w szkole), z całej historii zakupów, bez dodatkowych wag dla nowszych:
//   (cena1 × ilość1 + cena2 × ilość2 + …) / (ilość1 + ilość2 + …)
// Każda kupiona sztuka to osobna obserwacja (3 szt. na jednym paragonie = 3 obserwacje); dla zakupów na wagę
// ilością są kilogramy. calc – sposób obliczenia, np. „(6,00 × 1 + 8,00 × 2 + 10,00 × 1) / 4 szt. = 8,00 zł”
const num = (v, d = 2) => Number(v).toLocaleString('pl-PL', { minimumFractionDigits: d === 2 ? 2 : 0, maximumFractionDigits: d });
function weightedAvg(hits, value, weight = (x) => x.n || 1, unit = 'szt.') {
  const pool = hits.filter((x) => value(x) > 0 && weight(x) > 0);
  const w = pool.reduce((s, x) => s + weight(x), 0);
  if (!pool.length || !(w > 0)) return { avg: null, count: 0, qty: 0, calc: '' };
  const sum = pool.reduce((s, x) => s + value(x) * weight(x), 0);
  const avg = round2(sum / w);
  // Te same ceny zebrane razem (cena × łączna ilość); przy wielu różnych cenach – sama suma
  const by = new Map();
  for (const x of pool) {
    const k = round2(value(x)).toFixed(2);
    by.set(k, (by.get(k) || 0) + weight(x));
  }
  const kg = unit === 'kg';
  const q = (v) => (kg ? `${num(v, 3)} kg` : num(v, 3));
  const parts = [...by.entries()].sort((a, b) => a[0] - b[0]).map(([price, n]) => `${num(price)} × ${q(n)}`);
  const total = `${num(w, 3)} ${unit}`;
  const calc = parts.length <= 6 ? `(${parts.join(' + ')}) / ${total} = ${num(avg)} zł` : `${num(sum)} zł / ${total} = ${num(avg)} zł`;
  return { avg, count: pool.length, qty: Math.round(w * 1000) / 1000, calc };
}
// Nazwa do wyświetlenia: od AI i z polskimi znakami („Parówki”) lepsza niż odczyt OCR („Parowki”), potem najczęstsza
const nameScore = (x) => (x.ai ? 2 : 0) + (/[ąćęłńóśźż]/i.test(x.product || '') ? 1 : 0);
function displayName(hits) {
  const by = new Map();
  for (const x of hits) {
    const e = by.get(x.product) || { n: x.product, ai: !!x.ai, score: 0, c: 0 };
    e.ai ||= !!x.ai;
    e.score = Math.max(e.score, nameScore({ ...x, ai: e.ai }));
    e.c += 1;
    by.set(x.product, e);
  }
  const best = [...by.values()].sort((a, b) => b.score - a.score || b.c - a.c)[0];
  return { n: best.n, ai: best.ai };
}
// Podpowiedzi przy wpisywaniu (od 3 znaków): ogólne nazwy produktów z paragonów (bez marek zwykłych produktów),
// najczęściej kupowane najpierw – { name, count, avg }
export function productSuggestions(query, index, limit = 6) {
  const q = priceKey(query);
  if (q.length < 3) return [];
  const cq = canonKey(query);
  const hit = (k) => k && (k.startsWith(q) || k.includes(` ${q}`));
  const by = new Map();
  for (const x of index) {
    if (!x.ckey || !(hit(x.pkey) || hit(x.ckey) || x.ckey === cq || x.ckey.startsWith(cq))) continue;
    const g = by.get(x.ckey) || { key: x.ckey, hits: [] };
    g.hits.push(x);
    by.set(x.ckey, g);
  }
  return [...by.values()]
    .map((g) => ({ key: g.key, name: displayName(g.hits).n, ai: displayName(g.hits).ai, count: g.hits.length, avg: weightedAvg(g.hits, (x) => x.unit).avg, start: g.key.startsWith(cq) || g.hits.some((x) => x.pkey.startsWith(q)) ? 0 : 1 }))
    .sort((a, b) => a.start - b.start || b.count - a.count || a.name.localeCompare(b.name, 'pl'))
    .slice(0, limit);
}

export function readPriceOverrides() {
  try {
    const v = JSON.parse(localStorage.getItem(PRICES_KEY) || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}
// per: 'kg' – Twoja cena za kilogram (pozycja z ilością w wadze); bez – za sztukę / opakowanie
export function writePriceOverride(title, price, per) {
  const all = readPriceOverrides();
  const k = priceKey(title);
  if (price === null || price === undefined || !(Number(price) > 0)) delete all[k];
  else all[k] = { price: round2(Number(price)), ...(per === 'kg' ? { per: 'kg' } : {}), at: new Date().toISOString().slice(0, 10) };
  try {
    localStorage.setItem(PRICES_KEY, JSON.stringify(all));
    window.dispatchEvent(new CustomEvent(PREFS_CHANGED_EVENT, { detail: { key: PRICES_KEY } }));
  } catch {
    // brak localStorage
  }
  return all;
}

// Ilość z listy („2”, „3 szt”, „2x”) → mnożnik; waga i inne jednostki („1 kg”, „500 g”) → 1 (cena jak w historii)
export function quantityFactor(q) {
  const m = String(q || '')
    .trim()
    .toLowerCase()
    .match(/^(\d+)\s*(szt\.?|x|×|op\.?|opak\.?)?$/);
  const n = m ? Number(m[1]) : 1;
  return n >= 1 && n <= 99 ? n : 1;
}

// Ilość z listy: { kind: 'kg', kg } dla wagi („1,5 kg”, „0.5kg”, „500 g”, „50 dag”), { kind: 'szt', n } dla sztuk,
// null – brak / nieczytelna
export function parseQuantity(q) {
  const t = String(q || '').trim().toLowerCase().replace(',', '.');
  if (!t) return null;
  const w = t.match(/^(\d+(?:\.\d+)?)\s*(kg|kilo|g|gr|dag|dkg)\.?$/);
  if (w) {
    const v = Number(w[1]);
    const kg = w[2] === 'g' || w[2] === 'gr' ? v / 1000 : w[2] === 'dag' || w[2] === 'dkg' ? v / 100 : v;
    return kg > 0 && kg <= 100 ? { kind: 'kg', kg: Math.round(kg * 1000) / 1000 } : null;
  }
  const n = t.match(/^(\d+)\s*(szt\.?|x|×|op\.?|opak\.?)?$/);
  return n && Number(n[1]) >= 1 && Number(n[1]) <= 99 ? { kind: 'szt', n: Number(n[1]) } : null;
}
// Suma ilości tego samego produktu (ponowne dodanie): sztuki + sztuki, waga + waga; brak ilości = 1 szt.
// Różne jednostki (np. „2” i „500 g”) albo nieczytelny zapis – null (osobna pozycja)
export function mergeQuantity(a, b) {
  const pa = String(a || '').trim() ? parseQuantity(a) : { kind: 'szt', n: 1, implicit: true };
  const pb = String(b || '').trim() ? parseQuantity(b) : { kind: 'szt', n: 1, implicit: true };
  if (!pa || !pb || pa.kind !== pb.kind) return null;
  if (pa.kind === 'szt') {
    const n = pa.n + pb.n;
    return n <= 999 ? (/szt/i.test(`${a} ${b}`) ? `${n} szt` : String(n)) : null;
  }
  const kg = Math.round((pa.kg + pb.kg) * 1000) / 1000;
  return kg < 1 ? `${Math.round(kg * 1000)} g` : `${String(kg).replace('.', ',')} kg`;
}
export const formatKg = (kg) => (kg < 1 ? `${Math.round(kg * 1000)} g` : `${String(Math.round(kg * 1000) / 1000).replace('.', ',')} kg`);

export function readAiPrices() {
  try {
    const v = JSON.parse(localStorage.getItem(AI_PRICES_KEY) || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}
// Zapis odpowiedzi AI: { 'tytuł z listy': { match, price, unit } } (także produkty bez wyniku – by nie pytać w kółko)
export function writeAiPrices(titles, prices) {
  const all = readAiPrices();
  const at = new Date().toISOString().slice(0, 10);
  for (const t of titles) {
    const x = prices[t];
    all[priceKey(t)] = x ? { match: x.match || '', price: Number(x.price) > 0 ? round2(Number(x.price)) : null, unit: x.unit || '', ...(x.per === 'kg' ? { per: 'kg' } : {}), at } : { match: '', price: null, unit: '', at };
  }
  try {
    localStorage.setItem(AI_PRICES_KEY, JSON.stringify(all));
    window.dispatchEvent(new CustomEvent(PREFS_CHANGED_EVENT, { detail: { key: AI_PRICES_KEY } }));
  } catch {
    // brak localStorage
  }
  return all;
}
const fresh = (at, days) => !!at && (Date.now() - new Date(at).getTime()) / 86400000 < days;
// Produkty do zapytania AI: bez dopasowania słownego, bez Twojej ceny i bez świeżej odpowiedzi AI
export function needsAiPrice(title, index, overrides = readPriceOverrides(), ai = readAiPrices()) {
  const k = priceKey(title);
  if (!k || overrides[k] || matches(index, title).length) return false;
  const a = ai[k];
  if (!a) return true;
  if (a.match) return !index.some((x) => x.full === priceKey(a.match)); // dopasowany paragon zniknął z historii
  return !fresh(a.at, AI_TTL_DAYS);
}
// Nazwy produktów z paragonów (najnowsze najpierw, bez powtórzeń) – kontekst dopasowania semantycznego
export const knownProducts = (index, limit = 400) => [...new Set(index.map((x) => x.name))].slice(0, limit);

// Cena AI za kg: oznaczona „per: kg” albo (starsze zapisy) jednostka „1 kg” / „kg”
const aiPerKg = (a) => !!a && (a.per === 'kg' || (a.per === undefined && /^\s*(1\s*)?kg\b/i.test(String(a.unit || ''))));

// Szacunek ceny produktu: { price, source: 'user' | 'receipts' | 'ai', last, lastDate, avg, count, factor, total,
//   mode: 'kg' (cena za kg × waga z listy) | 'szt', perKg, weightKg, typicalKg, noWeightPrice }
// deposit – kaucja za sztukę (napoje w butelce / puszce), doliczana do ceny z paragonów i z AI (nie do Twojej ceny)
export function estimatePrice(title, quantity, index, overrides = readPriceOverrides(), ai = {}, deposit = 0) {
  const a = ai[priceKey(title)];
  let hits = matches(index, title);
  let semantic = false;
  if (!hits.length && a?.match) {
    hits = index.filter((x) => x.full === priceKey(a.match));
    semantic = hits.length > 0;
  }
  const { avg, count: avgCount, calc } = weightedAvg(hits, (x) => x.unit);
  const last = hits[0] || null;
  const ov = overrides[priceKey(title)];
  const useOverride = ov && (!last || String(ov.at) >= String(last.date));
  // Cena za kg z ostatnich ważonych zakupów (paragony) i typowa waga zakupu
  const weighed = hits.filter((x) => x.perKg > 0);
  const kgAvg = weightedAvg(weighed, (x) => x.perKg, (x) => x.kg, 'kg'); // cena za kg ważona kilogramami
  const receiptsPerKg = kgAvg.avg;
  const typicalKg = weighed.length ? Math.round((weighed.reduce((s, x) => s + x.kg, 0) / weighed.length) * 1000) / 1000 : null;
  const q = parseQuantity(quantity);

  // Ilość w wadze → cena za kg × waga
  if (q?.kind === 'kg') {
    const userKg = useOverride && ov.per === 'kg' ? ov.price : null;
    const aiKg = !useOverride && receiptsPerKg === null && avg === null && a?.price > 0 && aiPerKg(a) ? a.price : null;
    const perKg = userKg ?? (receiptsPerKg !== null && !(useOverride && ov.per !== 'kg') ? receiptsPerKg : null) ?? aiKg;
    if (perKg !== null) {
      const lastKg = weighed[0] || null;
      const source = userKg !== null ? 'user' : aiKg !== null ? 'ai' : 'receipts';
      return { price: perKg, source, mode: 'kg', perKg, weightKg: q.kg, typicalKg, deposit: 0, semantic, aiUnit: source === 'ai' ? a.unit || '1 kg' : '', last: lastKg?.perKg ?? null, lastDate: lastKg?.date || '', lastName: lastKg?.name || '', avg: receiptsPerKg, count: weighed.length, avgCount: kgAvg.count, calc: kgAvg.calc, factor: 1, total: round2(perKg * q.kg) };
    }
  }

  const aiPrice = !useOverride && avg === null && a?.price > 0 ? a.price : null;
  const base = useOverride ? ov.price : avg ?? aiPrice;
  if (base === null || base === undefined) return null;
  const dep = useOverride ? 0 : Number(deposit) || 0;
  const price = round2(base + dep);
  const factor = quantityFactor(quantity);
  const unitKg = (useOverride && ov.per === 'kg') || (aiPrice !== null && aiPerKg(a));
  return {
    price,
    source: useOverride ? 'user' : aiPrice !== null ? 'ai' : 'receipts',
    mode: 'szt',
    perKg: unitKg ? price : receiptsPerKg,
    priceIsPerKg: unitKg, // cena dotyczy 1 kg (Twoja / AI), a ilość nie jest w wadze
    weightKg: null,
    typicalKg: !useOverride && aiPrice === null ? typicalKg : null, // „typowy zakup” na wagę z paragonów
    noWeightPrice: q?.kind === 'kg', // ilość w wadze, ale brak ceny za kg – bez przeliczenia
    deposit: dep,
    semantic,
    aiUnit: aiPrice !== null ? a.unit || '' : '',
    last: last?.unit ?? null,
    lastDate: last?.date || '',
    lastName: last?.name || '',
    avg,
    count: hits.length,
    avgCount,
    calc,
    factor,
    total: round2(price * factor),
  };
}

export const formatZl = (v) => `${Number(v).toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} zł`;
