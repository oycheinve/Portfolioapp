// Niestandardowa cykliczność zadań dziennych: reguła powtarzania per zadanie (np. „co 3 dni”, „co drugi tydzień
// w środę”, „w poniedziałki i czwartki”, „w dni robocze”), parsowana lokalnie, bez AI. Zapis per użytkownik
// (`wealth-app-task-rules-v1`: { [id zadania]: { unit: 'day' | 'week', every, dows?, text } }, urządzenie + chmura –
// bez zmian w tabelach Supabase). Zadanie cykliczne bez reguły – codziennie (jak dotąd).
// dows: dni tygodnia 0 = niedziela … 6 = sobota. Tygodnie liczone od poniedziałku tygodnia startu zadania.
export const RULES_KEY = 'wealth-app-task-rules-v1';

const fold = (t) =>
  String(t || '')
    .toLowerCase()
    .replace(/ł/g, 'l')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');

const NUMBERS = { jeden: 1, jedna: 1, drug: 2, dwa: 2, dwie: 2, trzec: 3, trzy: 3, czwart: 4, cztery: 4, piat: 5, piec: 5, szost: 6, szesc: 6, siodm: 7, siedem: 7, osm: 8, osiem: 8, dziewiat: 9, dziewiec: 9, dziesiat: 10, dziesiec: 10 };
const DOWS = [
  [/\bpon/, 1],
  [/\bwt/, 2],
  [/\bsr(o|\b)/, 3],
  [/\bczw/, 4],
  [/\bpi(a|\b)|\bpt\b/, 5],
  [/\bsob/, 6],
  [/\bniedz|\bnd\b/, 0],
];
const DOW_SHORT = ['nd', 'pn', 'wt', 'śr', 'cz', 'pt', 'sb'];

const numberIn = (t) => {
  const d = t.match(/\bco\s+(\d{1,3})\b/);
  if (d) return Number(d[1]);
  const w = t.match(/\bco\s+([a-z]+)/);
  if (w) for (const [stem, n] of Object.entries(NUMBERS)) if (w[1].startsWith(stem)) return n;
  return 1;
};

// Tekst → reguła albo null (nie rozpoznano)
export function parseRule(text) {
  const t = fold(text).replace(/[,;]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  if (/^(codziennie|co ?dzien(nie)?|kazdego dnia)$/.test(t)) return { unit: 'day', every: 1, text: String(text).trim() };
  let dows = [];
  if (/dni robocze|dni powszednie|w tygodniu pracy|pon\w* ?- ?pi/.test(t)) dows = [1, 2, 3, 4, 5];
  if (/weekend/.test(t)) dows = [...dows, 6, 0];
  // Dni tygodnia: po „w / we / i” albo jako lista
  for (const [re, d] of DOWS) if (re.test(t)) dows.push(d);
  dows = [...new Set(dows)].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  const every = Math.max(1, Math.min(365, numberIn(t)));
  if (/\b(tydz|tygodn|tyg)\w*/.test(t) || dows.length) {
    if (!dows.length) return { unit: 'day', every: 7 * every, text: String(text).trim() }; // „co tydzień” bez dnia – co 7 dni od startu
    return { unit: 'week', every: /\b(tydz|tygodn|tyg)\w*/.test(t) ? every : 1, dows, text: String(text).trim() };
  }
  if (/\bdni\b|\bdzien\w*|\bdnia\b/.test(t)) return { unit: 'day', every, text: String(text).trim() };
  return null;
}

export function describeRule(r) {
  if (!r) return 'codziennie';
  if (r.unit === 'day') return r.every === 1 ? 'codziennie' : r.every % 7 === 0 ? (r.every === 7 ? 'co tydzień' : `co ${r.every / 7} tyg.`) : `co ${r.every} dni`;
  const days = (r.dows || []).map((d) => DOW_SHORT[d]).join(', ');
  return r.every === 1 ? `w każdy: ${days}` : `co ${r.every} tyg.: ${days}`;
}

const parse = (id) => {
  const [y, m, d] = id.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};
const toId = (ms) => new Date(ms).toISOString().slice(0, 10);
const DAY = 86400000;
const daysBetween = (a, b) => Math.round((parse(b) - parse(a)) / DAY);
const mondayOf = (id) => {
  const ms = parse(id);
  const dow = new Date(ms).getUTCDay();
  return ms - ((dow + 6) % 7) * DAY;
};

// Czy zadanie z regułą przypada w danym dniu (start – pierwszy dzień zadania)
export function isScheduled(rule, start, day) {
  if (day < start) return false;
  if (!rule) return true;
  if (rule.unit === 'day') return daysBetween(start, day) % rule.every === 0;
  const dow = new Date(parse(day)).getUTCDay();
  if (!rule.dows?.includes(dow)) return false;
  const weeks = Math.round((mondayOf(day) - mondayOf(start)) / (7 * DAY));
  return weeks % rule.every === 0;
}
// Najbliższe terminy od dnia `from` (włącznie)
export function nextDates(rule, start, from, count = 3) {
  const out = [];
  let ms = parse(from < start ? start : from);
  for (let i = 0; i < 800 && out.length < count; i += 1, ms += DAY) if (isScheduled(rule, start, toId(ms))) out.push(toId(ms));
  return out;
}
// Poprzedni termin przed dniem `day` (seria liczona tylko po zaplanowanych dniach)
export function prevScheduled(rule, start, day) {
  let ms = parse(day) - DAY;
  for (let i = 0; i < 800; i += 1, ms -= DAY) {
    const id = toId(ms);
    if (id < start) return id;
    if (isScheduled(rule, start, id)) return id;
  }
  return toId(ms);
}

export function readRules() {
  try {
    const v = JSON.parse(localStorage.getItem(RULES_KEY) || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}
export function writeRule(taskId, rule) {
  try {
    const all = readRules();
    if (rule) all[taskId] = rule;
    else delete all[taskId];
    localStorage.setItem(RULES_KEY, JSON.stringify(all));
    window.dispatchEvent(new CustomEvent('wealth-app-prefs-changed', { detail: { key: RULES_KEY } }));
  } catch {
    // brak localStorage
  }
}
