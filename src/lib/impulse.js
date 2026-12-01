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
