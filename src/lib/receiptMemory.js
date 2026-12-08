// Pamięć poprawek paragonu właściciela (0 tokenów, klucze wealth-app-* – synchronizowane z kontem i w kopii):
// • zachcianki – ręczna zmiana „to (nie) jest zachcianka” przy pozycji ma pierwszeństwo przed AI i słownikiem,
// • dopasowanie do Listy zakupów – lokalne porównanie nazw (gdy AI nic nie dopasowało albo paragon był z pamięci)
//   oraz zapamiętane ręczne dopasowania („SZAMAMM MAKARON…” → „Makaron”).
const IMPULSE_KEY = 'wealth-app-impulse-memory-v1';
const MATCH_KEY = 'wealth-app-list-match-v1';
// Odrzucone dopasowania: { nazwa z paragonu → [produkty z listy, które NIE są tą pozycją] } (ręczne „poza listą”)
const NOMATCH_KEY = 'wealth-app-list-nomatch-v1';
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
// Liczy się rodzaj produktu, nie marka: pierwsze słowo z listy („Kabanosy Tarczyński” ↔ „KABANOSY KRAKUS”) wystarcza
function score(listTitle, itemName) {
  const lw = words(listTitle);
  if (!lw.length) return 0;
  const rw = words(itemName);
  const hits = lw.filter((w) => rw.some((r) => wordHit(w, r))).length;
  const head = rw.some((r) => wordHit(lw[0], r)) ? 0.5 : 0;
  const s = Math.max(hits / lw.length, head);
  return s >= 0.5 ? s : 0;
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
// Twoje poprawki mają pierwszeństwo przed AI: zapamiętane dopasowanie („KABANOSY KRAKUS” → „Kabanosy”, także gdy
// na liście ten produkt jest zapisany trochę inaczej) i odrzucone pary („to nie jest X z listy”).
export function applyListMatch(receipt, list = []) {
  if (!list.length) return receipt;
  const byFold = new Map(list.map((x) => [foldName(x.title), x.title]));
  const left = listUnitsLeft(list);
  const take = (f, it) => left.set(f, (left.get(f) ?? 0) - receiptUnits(it));
  const mem = read(MATCH_KEY);
  const no = read(NOMATCH_KEY);
  const rejected = (it, f) => (Array.isArray(no[foldName(it.name)]) ? no[foldName(it.name)] : []).includes(f);
  const valid = (t) => t && byFold.has(foldName(t));
  // Zapamiętany produkt z listy: ta sama nazwa albo podobna (np. „kabanosy” ↔ „Kabanosy wieprzowe”)
  const rememberedOn = (it) => {
    const r = mem[foldName(it.name)];
    if (!r) return r; // '' – stare „poza listą”, undefined – brak
    if (byFold.has(r)) return r;
    const near = list.map((x) => ({ f: foldName(x.title), s: Math.min(score(x.title, r), score(r, x.title)) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s)[0];
    return near ? near.f : undefined;
  };
  // 1) ręczne wybory w tym paragonie, 2) pamięć poprawek, 3) AI, 4) porównanie nazw
  const plan = receipt.items.map((it) => {
    if (it.matchEdited) return { it, f: valid(it.matchedShoppingItem) ? foldName(it.matchedShoppingItem) : null, fixed: true };
    const r = rememberedOn(it);
    if (r === '') return { it, f: null, fixed: true };
    if (r) return { it, f: r, mem: true };
    const ai = valid(it.matchedShoppingItem) ? foldName(it.matchedShoppingItem) : null;
    return { it, f: ai && !rejected(it, ai) ? ai : null };
  });
  for (const p of plan) if (p.f) take(p.f, p.it);
  const items = plan.map((p) => {
    if (p.fixed) return p.it;
    if (p.f) return p.it.matchedShoppingItem === byFold.get(p.f) ? p.it : { ...p.it, matchedShoppingItem: byFold.get(p.f), ...(p.mem ? { matchSource: 'memory' } : {}) };
    const out = { ...p.it, matchedShoppingItem: null };
    let best = null;
    for (const x of list) {
      const f = foldName(x.title);
      if (!(left.get(f) > 0) || rejected(p.it, f)) continue;
      const s = score(x.title, p.it.name);
      if (s > (best?.s || 0)) best = { s, f, title: x.title };
    }
    if (!best) return out;
    take(best.f, p.it);
    return { ...out, matchedShoppingItem: best.title };
  });
  return { ...receipt, items };
}
// Ręczne poprawki zapamiętane dla kolejnych paragonów: wybrany produkt z listy (MATCH_KEY) albo „poza listą” przy
// pozycji, którą AI / aplikacja dopasowały – odrzucona para (NOMATCH_KEY; inny produkt z listy nadal może pasować)
export function rememberListMatches(items) {
  const edited = items.filter((it) => it.matchEdited && String(it.name || '').trim());
  if (!edited.length) return;
  const mem = read(MATCH_KEY);
  const no = read(NOMATCH_KEY);
  for (const it of edited) {
    const k = foldName(it.name);
    const m = it.matchedShoppingItem ? foldName(it.matchedShoppingItem) : '';
    const was = it.unmatchedFrom ? foldName(it.unmatchedFrom) : '';
    const rej = new Set(Array.isArray(no[k]) ? no[k] : []);
    delete mem[k];
    if (m) {
      mem[k] = m;
      rej.delete(m);
    } else if (was) rej.add(was);
    else mem[k] = ''; // „poza listą” bez wcześniejszego dopasowania
    delete no[k];
    if (rej.size) no[k] = [...rej].slice(-8);
  }
  write(MATCH_KEY, mem);
  write(NOMATCH_KEY, no);
}
// Przykłady z Twoich poprawek dla AI (do 30 najnowszych): „NAZWA Z PARAGONU → produkt z listy” / „… ≠ produkt”
export function listMatchHints(limit = 30) {
  const mem = read(MATCH_KEY);
  const no = read(NOMATCH_KEY);
  const pos = Object.entries(mem).filter(([, v]) => v).map(([k, v]) => `${k} → ${v}`);
  const neg = Object.entries(no).flatMap(([k, v]) => (Array.isArray(v) ? v : []).map((x) => `${k} ≠ ${x}`));
  return [...pos.slice(-Math.ceil(limit * 0.6)), ...neg.slice(-Math.floor(limit * 0.4))];
}

// Notatka ręcznego wydatku („Biedronka: chleb, mleko”) → pozycje Listy zakupów, które pewnie właśnie kupiono
// (rodzaj produktu z listy w notatce – te same zasady co przy paragonie, bez AI)
export function noteListMatches(note, list = []) {
  const text = String(note || '').trim();
  if (!text || !list.length) return [];
  // Ostrzej niż przy paragonie (notatka to luźny tekst): odmiana tego samego słowa („mleko” ↔ „mleka”, „chleb” ↔
  // „chlebek”), ale nie inny produkt o podobnym początku („ser” ≠ „serek”); krótkie słowa – tylko dokładnie
  const same = (a, b) => {
    if (a === b) return true;
    if (a.length <= 3 || Math.abs(a.length - b.length) > 2) return false;
    let k = 0;
    while (k < a.length && a[k] === b[k]) k += 1;
    return k >= Math.max(3, a.length - 1);
  };
  const nw = words(text);
  return list.filter((x) => {
    const lw = words(x.title);
    // rodzaj produktu = pierwsze słowo z listy (marka / wariant dalej nieobowiązkowe)
    return lw.length > 0 && nw.some((w) => same(lw[0], w));
  });
}
