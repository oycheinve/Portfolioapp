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

// Pozycje bez dopasowania (albo z nazwą spoza bieżącej listy) – najpierw zapamiętane ręczne dopasowanie, potem nazwy.
// Każdy produkt z listy najwyżej raz. Ręczny wybór „poza listą” (matchEdited) zostaje.
export function applyListMatch(receipt, list = []) {
  if (!list.length) return receipt;
  const byFold = new Map(list.map((x) => [foldName(x.title), x.title]));
  const mem = read(MATCH_KEY);
  const used = new Set();
  const valid = (t) => t && byFold.has(foldName(t));
  for (const it of receipt.items) if (valid(it.matchedShoppingItem)) used.add(foldName(it.matchedShoppingItem));
  const items = receipt.items.map((it) => {
    if (it.matchEdited || valid(it.matchedShoppingItem)) return it;
    const out = { ...it, matchedShoppingItem: null };
    const remembered = mem[foldName(it.name)];
    if (remembered === '') return out; // zapamiętane „poza listą”
    if (remembered && byFold.has(remembered) && !used.has(remembered)) {
      used.add(remembered);
      return { ...out, matchedShoppingItem: byFold.get(remembered) };
    }
    let best = null;
    for (const x of list) {
      const f = foldName(x.title);
      if (used.has(f)) continue;
      const s = score(x.title, it.name);
      if (s > (best?.s || 0)) best = { s, f, title: x.title };
    }
    if (!best) return out;
    used.add(best.f);
    return { ...out, matchedShoppingItem: best.title };
  });
  return { ...receipt, items };
}
// Ręczne dopasowania (także „poza listą” = '') zapamiętane dla kolejnych paragonów
export const rememberListMatches = (items) => remember(MATCH_KEY, items.filter((it) => it.matchEdited && String(it.name || '').trim()).map((it) => [it.name, it.matchedShoppingItem ? foldName(it.matchedShoppingItem) : '']));
