// Pamięć poprawek paragonu właściciela (0 tokenów, klucze wealth-app-* – synchronizowane z kontem i w kopii):
// • zachcianki – ręczna zmiana „to (nie) jest zachcianka” przy pozycji ma pierwszeństwo przed AI i słownikiem,
// • dopasowanie do Listy zakupów – lokalne porównanie nazw (gdy AI nic nie dopasowało albo paragon był z pamięci)
//   oraz zapamiętane ręczne dopasowania („SZAMAMM MAKARON…” → „Makaron”).
const IMPULSE_KEY = 'wealth-app-impulse-memory-v1';
const MATCH_KEY = 'wealth-app-list-match-v1';
const LIMIT = 400;

export const foldName = (t) =>
  String(t || '')
    .toLowerCase()
    .replace(/ł/g, 'l')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const read = (k) => {
  try {
    const v = JSON.parse(localStorage.getItem(k) || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
};
const write = (k, map) => {
  const keys = Object.keys(map);
  const trimmed = keys.length > LIMIT ? Object.fromEntries(keys.slice(-LIMIT).map((x) => [x, map[x]])) : map;
  try {
    localStorage.setItem(k, JSON.stringify(trimmed));
    window.dispatchEvent(new CustomEvent('wealth-app-prefs-changed', { detail: { key: k } }));
  } catch {
    // bez zapisu – pamięć działa do zamknięcia ekranu
  }
};
const remember = (k, entries) => {
  if (!entries.length) return;
  const map = read(k);
  for (const [name, v] of entries) {
    const key = foldName(name);
    if (!key) continue;
    delete map[key]; // na koniec – najnowsze zostają przy przycinaniu
    map[key] = v;
  }
  write(k, map);
};

// Zachcianki: { nazwa → true/false } z ręcznych poprawek
export const rememberImpulses = (items) => remember(IMPULSE_KEY, items.filter((it) => it.impulseEdited && String(it.name || '').trim()).map((it) => [it.name, !!it.isImpulse]));
export function applyImpulseMemory(receipt) {
  const mem = read(IMPULSE_KEY);
  return { ...receipt, items: receipt.items.map((it) => {
    const v = mem[foldName(it.name)];
    return typeof v === 'boolean' ? { ...it, isImpulse: v, impulseSource: 'memory' } : it;
  }) };
}

// ── Dopasowanie do Listy zakupów ──
const UNITS = new Set(['ml', 'l', 'g', 'kg', 'szt', 'op', 'opak', 'x', 'pln', 'zl', 'and', 'the']);
const words = (t) => foldName(t).split(' ').filter((w) => w.length >= 3 && !/^\d/.test(w) && !UNITS.has(w));
// Słowo z listy pasuje do słowa z paragonu: początek wyrazu („cola” ↔ „cola”, „makaron” ↔ „makaronu”) albo wspólne
// 5 pierwszych liter („chleb” ↔ „chlebek”, „jogurt” ↔ „jogurtowy”)
const wordHit = (lw, rw) => rw.startsWith(lw) || (lw.length >= 5 && rw.length >= 5 && rw.slice(0, 5) === lw.slice(0, 5));
function score(listTitle, itemName) {
  const lw = words(listTitle);
  if (!lw.length) return 0;
  const rw = words(itemName);
  const hits = lw.filter((w) => rw.some((r) => wordHit(w, r))).length;
  return hits / lw.length >= 0.5 ? hits / lw.length : 0;
}

// ── Ilości: sztuki z listy vs sztuki na paragonie ──
// Liczba sztuk z ilości na liście: „2”, „2 szt”, „2x”, „x2”, „2 opak.”, „3 butelki” → liczba; waga („1 kg”, „500 g”),
// inne zapisy i brak ilości → null – bez limitu (z listy jest tyle, ile na paragonie)
export function listCount(quantity) {
  const s = String(quantity ?? '').trim().toLowerCase().replace(',', '.');
  if (!s) return null;
  const m = s.match(/^(?:x\s*)?(\d+(?:\.\d+)?)\s*(?:x|szt\.?|sztuk[ia]?|op\.?|opak\.?|opakowa\S*|but\.?|butel\S*|pusz\S*|pacz\S*|kart\S*)?$/);
  const n = m ? Number(m[1]) : NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
}
// Sztuki pozycji paragonu: ilość całkowita (nie na wagę), inaczej 1
export const receiptUnits = (it) => {
  const q = Number(it?.quantity);
  return it?.unit !== 'kg' && Number.isInteger(q) && q > 1 ? q : 1;
};
// Przydział sztuk „z listy” pozycjom dopasowanym do produktu z listy – w kolejności pozycji, najwyżej tyle, ile na liście
// (lista „Cola 2 szt”, paragon 2 × Cola w osobnych liniach → obie z listy; 3 sztuki → 2 z listy, 1 poza listą).
// Zwraca liczbę sztuk z listy dla każdej pozycji (0 – poza listą albo ponad ilość z listy).
// Ten sam produkt kilka razy na liście (np. „Cola 1 szt” dodana dwukrotnie) – ilości sumowane; bez ilości – bez limitu.
// Ręcznie zaliczone „wszystkie z listy” (it.listAll) – wszystkie sztuki pozycji z listy, niezależnie od ilości na liście
// (dochodzą ponad ilość z listy – nie zabierają sztuk pozostałym pozycjom).
export function listUnitsLeft(list = []) {
  const left = new Map();
  for (const x of list) {
    const k = foldName(x.title);
    left.set(k, (left.has(k) ? left.get(k) : 0) + (listCount(x.quantity) ?? Infinity));
  }
  return left;
}
export function allocateListUnits(items, list = []) {
  const left = listUnitsLeft(list);
  const out = items.map(() => 0);
  const key = (it) => (it.matchedShoppingItem ? foldName(it.matchedShoppingItem) : null);
  items.forEach((it, i) => {
    const k = key(it);
    if (!left.has(k)) return;
    if (it.listAll) {
      out[i] = receiptUnits(it);
      return;
    }
    out[i] = Math.min(receiptUnits(it), left.get(k));
    left.set(k, left.get(k) - out[i]);
  });
  return out;
}

// Pozycje bez dopasowania (albo z nazwą spoza bieżącej listy) – najpierw zapamiętane ręczne dopasowanie, potem nazwy.
// Produkt z listy może pasować do kilku pozycji, dopóki starcza sztuk z listy (bez ilości – bez limitu).
// Ręczny wybór „poza listą” (matchEdited) zostaje.
export function applyListMatch(receipt, list = []) {
  if (!list.length) return receipt;
  const byFold = new Map(list.map((x) => [foldName(x.title), x.title]));
  const left = listUnitsLeft(list);
  const take = (f, it) => left.set(f, (left.get(f) ?? 0) - receiptUnits(it));
  const mem = read(MATCH_KEY);
  const valid = (t) => t && byFold.has(foldName(t));
  for (const it of receipt.items) if (valid(it.matchedShoppingItem)) take(foldName(it.matchedShoppingItem), it);
  const items = receipt.items.map((it) => {
    if (it.matchEdited || valid(it.matchedShoppingItem)) return it;
    const out = { ...it, matchedShoppingItem: null };
    const remembered = mem[foldName(it.name)];
    if (remembered === '') return out; // zapamiętane „poza listą”
    if (remembered && byFold.has(remembered) && left.get(remembered) > 0) {
      take(remembered, it);
      return { ...out, matchedShoppingItem: byFold.get(remembered) };
    }
    let best = null;
    for (const x of list) {
      const f = foldName(x.title);
      if (!(left.get(f) > 0)) continue;
      const s = score(x.title, it.name);
      if (s > (best?.s || 0)) best = { s, f, title: x.title };
    }
    if (!best) return out;
    take(best.f, it);
    return { ...out, matchedShoppingItem: best.title };
  });
  return { ...receipt, items };
}
// Ręczne dopasowania (także „poza listą” = '') zapamiętane dla kolejnych paragonów
export const rememberListMatches = (items) => remember(MATCH_KEY, items.filter((it) => it.matchEdited && String(it.name || '').trim()).map((it) => [it.name, it.matchedShoppingItem ? foldName(it.matchedShoppingItem) : '']));
