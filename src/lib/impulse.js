// Zachcianki – lokalny słownik słów kluczowych (0 tokenów): słodycze, słone przekąski, słodkie / energetyczne napoje,
// dania gotowe i jedzenie z dostawy / na wynos. Tylko podpowiedź (właściciel zawsze może ją zmienić jednym kliknięciem).
const fold = (t) =>
  ` ${String(t || '')
    .toLowerCase()
    .replace(/ł/g, 'l')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()} `;

// Rdzenie słów (po usunięciu polskich znaków); spacja na początku = początek słowa
const WORDS = [
  ' slodycz', ' slodkie', ' baton', ' czekolad', ' zelk', ' zelek', ' cukierk', ' lizak', ' chips', ' chrupk', ' paluszk', ' precelk', ' orzeszk', ' lody', ' loda ', ' lodzik', ' gofr', ' paczek', ' paczk', ' donut', ' ciastk', ' ciasto', ' ciasta', ' wafel', ' wafl', ' drozdzowk', ' rogal', ' croissant', ' deser', ' tort', ' sernik', ' muffin', ' brownie', ' kinder', ' snickers', ' twix', ' mars ', ' milka', ' prince polo', ' grzesk', ' haribo', ' oreo', ' lays', ' pringles', ' cheetos',
  ' cola', ' coca', ' pepsi', ' fanta', ' sprite', ' 7up', ' energetyk', ' energy', ' red bull', ' redbull', ' monster', ' tiger', ' black ', ' oshee', ' tymbark', ' napoj', ' napoje', ' oranzad', ' frugo', ' ice tea', ' lipton', ' nestea',
  ' pizza', ' pizz', ' kebab', ' kebs', ' burger', ' hamburger', ' mcdonald', ' mc donald', ' mcd ', ' maczek', ' kfc', ' burger king', ' subway', ' pyszne', ' glovo', ' uber eats', ' ubereats', ' wolt', ' bolt food', ' zapiekank', ' hot dog', ' hotdog', ' frytk', ' sushi', ' danie gotowe', ' dania gotowe', ' gotowe danie', ' na wynos', ' z dowozem', ' dowoz', ' dostawa jedzenia', ' fast food', ' fastfood', ' zabka cafe', ' kanapka z zabki', ' shake', ' bubble tea', ' kawa na wynos', ' starbucks', ' costa',
];

export function impulseHint(text) {
  const t = fold(text);
  if (t.trim().length < 2) return false;
  return WORDS.some((w) => t.includes(w));
}

// ── Poziom zachcianki z notatki (0 tokenów): 'full' | 'partial' | 'none' ──
// „Żabka energetyk i batonik” – same słowa zachcianek (sklep i spójniki się nie liczą) → całość;
// „Biedronka: mleko, chleb, żelki” – zwykłe produkty + zachcianka → częściowo; bez słów zachcianek → nie.
export const KNOWN_SHOPS = ['zabka', 'biedronka', 'lidl', 'kaufland', 'auchan', 'carrefour', 'netto', 'dino', 'stokrotka', 'lewiatan', 'aldi', 'intermarche', 'polomarket', 'spar', 'freshmarket', 'delikatesy', 'rossmann', 'hebe', 'orlen', 'shell', 'circle', 'bp', 'mila', 'topaz', 'eurospar', 'groszek', 'abc', 'sklep', 'market', 'piekarnia', 'apteka', 'allegro'];
const NEUTRAL = new Set([...KNOWN_SHOPS, 'i', 'oraz', 'z', 'ze', 'na', 'w', 'we', 'do', 'a', 'za', 'dla', 'po', 'od', 'x', 'szt', 'zl', 'pln', 'zakupy', 'zakup', 'cos', 'troche', 'male', 'maly', 'duzy', 'duze']);
export function impulseLevel(text) {
  let t = fold(text);
  if (t.trim().length < 2) return 'none';
  let hits = 0;
  // Frazy i rdzenie zachcianek wycinane z tekstu (także wielowyrazowe, np. „uber eats”, „na wynos”)
  for (const w of [...WORDS].sort((a, b) => b.length - a.length)) {
    const i = t.indexOf(w);
    if (i < 0) continue;
    hits += 1;
    // całe słowo (od rdzenia do końca wyrazu)
    const end = t.indexOf(' ', i + w.length);
    t = `${t.slice(0, i)} ${end < 0 ? '' : t.slice(end)}`;
  }
  if (!hits) return 'none';
  const rest = t.split(' ').filter((x) => x && !/^\d+$/.test(x) && !NEUTRAL.has(x));
  return rest.length ? 'partial' : 'full';
}
// Sklep z początku notatki („Biedronka: …”, „Żabka energetyk…”) – top sklepy z wpisów ręcznych
export function shopFromNote(note) {
  const raw = String(note || '').trim();
  const parts = raw.split(/\s[–-]\s|:\s|,\s/);
  const first = fold(parts[0]).trim().split(' ')[0];
  if (KNOWN_SHOPS.includes(first) && !['sklep', 'market', 'zakupy'].includes(first)) return raw.split(/[\s:,–-]+/)[0].replace(/^./, (c) => c.toUpperCase());
  return parts.length > 1 && parts[0].length <= 24 ? parts[0].trim() : '';
}

// Rozdział kwoty zachcianki na części zakupu („Podziel zakup”): najpierw kategoria główna, nadwyżka – kolejne części.
// parts: [{ id, amount }] (dodatnie), impulse ≤ suma części. Zwraca { [id części → indeks]: kwota } jako tablicę.
export function allocateImpulse(parts, impulse) {
  let left = Math.max(0, Math.round((Number(impulse) || 0) * 100) / 100);
  return parts.map((p) => {
    const v = Math.min(left, Math.max(0, Number(p.amount) || 0));
    left = Math.round((left - v) * 100) / 100;
    return Math.round(v * 100) / 100;
  });
}
