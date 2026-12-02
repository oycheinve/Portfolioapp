// Import obligacji skarbowych, konta oszczędnościowego i PPK – w 100% lokalnie w przeglądarce (0 tokenów AI), bez
// parserów PDF. Wejście: wiersze tabeli (plik CSV / XLSX przez src/lib/xlsx.js albo tabela wklejona ze schowka).
// Wynik zawsze trafia najpierw na ekran podglądu (korekta, odznaczenie, duplikaty) – nic nie zapisuje się samo.
import { readCsv } from './xlsx.js';

const fold = (t) => String(t ?? '').toLowerCase().replace(/ł/g, 'l').normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
const headCell = (t) => fold(t).replace(/^[^a-z0-9]+/, ''); // nagłówek bez znaków wiodących (np. mBank „#Kwota”)
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

// Tabela wklejona ze schowka (tabulatory z przeglądarki / Excela, średniki, przecinki) → wiersze
export function pasteRows(text) {
  return (readCsv(String(text || ''))[0]?.rows || []).map((r) => r.map((c) => String(c ?? '').trim())).filter((r) => r.some(Boolean));
}

// Liczba w zapisie polskim / angielskim: „1 234,56”, „-1.234,56 PLN”, „(12,50)”, „3,25%”
export function parseNum(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  let s = String(v ?? '').replace(/[^\d,.()-]/g, ''); // waluty, „szt.”, %, spacje – tylko cyfry i znaki liczby
  if (!s || !/\d/.test(s)) return null;
  const neg = /^\(.*\)$/.test(s) || /^-/.test(s) || /-$/.test(s);
  s = s.replace(/[()+-]/g, '');
  if (/,\d{1,2}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  else if (/\.\d{1,2}$/.test(s)) s = s.replace(/,/g, '');
  else s = s.replace(/[,.](?=\d{3}\b)/g, '').replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? (neg ? -n : n) : null;
}
// Data: RRRR-MM-DD, DD.MM.RRRR, DD-MM-RRRR, DD/MM/RRRR, numer seryjny Excela
export function parseDate(v) {
  const s = String(v ?? '').trim();
  let m = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/.exec(s);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = /^(\d{1,2})[-./](\d{1,2})[-./](\d{4})/.exec(s);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(s)) * 86400000);
    return d.toISOString().slice(0, 10);
  }
  return null;
}

// ══ Obligacje skarbowe (BM PKO BP / Pekao – eksport CSV / XLSX albo tabela ze schowka) ══
export const BOND_CODES = ['EDO', 'COI', 'TOS', 'OTS', 'ROR', 'DOR', 'ROS', 'ROD'];
const BOND_YEARS = { OTS: 0.25, ROR: 1, DOR: 2, TOS: 3, COI: 4, EDO: 10, ROS: 6, ROD: 12 };
const SERIES_RE = /\b(EDO|COI|TOS|OTS|ROR|DOR|ROS|ROD)\s?(\d{4})\b/i;

// Każdy wiersz z kodem serii (np. EDO1135) = transza; kolumny rozpoznawane po nagłówku albo po zawartości
export function parseBondRows(rows) {
  const head = rows.findIndex((r) => r.some((c) => /seri|emisj|kod|nazwa/.test(fold(c))) && r.some((c) => /data|liczba|ilosc|sztuk/.test(fold(c))));
  const h = head >= 0 ? rows[head].map(headCell) : [];
  const col = (re) => h.findIndex((c) => re.test(c));
  const cDate = col(/data (zakupu|nabycia|zapisu|transakcji|operacji)|^data$/);
  const cQty = col(/liczba|ilosc|sztuk|szt/);
  const cRate = col(/oprocentow|stopa|rate/);
  const cMargin = col(/marz/);
  const out = [];
  rows.forEach((r, i) => {
    if (i <= head) return;
    const text = r.join(' ');
    const m = SERIES_RE.exec(text);
    if (!m) return;
    const type = m[1].toUpperCase();
    const series = `${type}${m[2]}`;
    const dates = r.map(parseDate).filter(Boolean);
    let purchaseDate = cDate >= 0 ? parseDate(r[cDate]) : dates[0] || null;
    // Bez daty zakupu – z kodu serii (MMRR = miesiąc i rok wykupu) minus okres serii; dzień do korekty
    let approx = false;
    if (!purchaseDate) {
      const mm = Number(m[2].slice(0, 2));
      const yy = 2000 + Number(m[2].slice(2));
      const d = new Date(Date.UTC(yy, mm - 1, 1));
      d.setUTCMonth(d.getUTCMonth() - Math.round(BOND_YEARS[type] * 12));
      purchaseDate = d.toISOString().slice(0, 10);
      approx = true;
    }
    const nums = r.map(parseNum);
    let quantity = cQty >= 0 ? parseNum(r[cQty]) : null;
    if (!(quantity > 0)) quantity = nums.find((n, j) => n !== null && Number.isInteger(n) && n > 0 && n < 100000 && !/\d{4}-\d{2}|\d{2}\.\d{2}\.\d{4}/.test(r[j]) && !SERIES_RE.test(r[j])) ?? null;
    const pctCells = r.map((c, j) => (/%/.test(c) || j === cRate || j === cMargin ? parseNum(c) : null));
    const firstYearRate = cRate >= 0 ? parseNum(r[cRate]) : pctCells.find((n) => n !== null && n > 0 && n < 20) ?? null;
    const margin = cMargin >= 0 ? parseNum(r[cMargin]) : null;
    const ike = /\bike\b|ike[- ]?obligacj/.test(fold(text));
    out.push({ key: `b${i}`, row: i + 1, type, series, purchaseDate, quantity: quantity > 0 ? Math.round(quantity) : null, firstYearRate: firstYearRate ?? '', margin: margin ?? '', ike, approx });
  });
  return out;
}
export const bondDuplicate = (b, existing) => existing.some((x) => x.type === b.type && x.purchaseDate === b.purchaseDate && Number(x.quantity) === Number(b.quantity) && (!x.series || !b.series || x.series === b.series));

// ══ Konto oszczędnościowe – uniwersalny CSV z mapowaniem kolumn (Data, Opis, Kwota) ══
export const SAVINGS_TEMPLATES_KEY = 'wealth-app-import-templates-v1';
// Najbardziej prawdopodobne kolumny z nagłówka (PKO BP, mBank, Santander, Revolut, ING…)
export function guessColumns(rows) {
  const head = rows.findIndex((r) => r.some((c) => /data|date/.test(fold(c))) && r.some((c) => /kwota|amount|obciazen|uznan|wartosc/.test(fold(c))));
  const h = head >= 0 ? rows[head].map(headCell) : [];
  const find = (re) => h.findIndex((c) => re.test(c));
  const date = Math.max(0, find(/data (operacji|transakcji|ksiegowania)|^data$|completed date|started date|date/));
  let amount = find(/^kwota|kwota operacji|amount|wartosc/);
  // Bez rozpoznanego nagłówka kwoty (albo trafił na datę) – kolumna, w której większość wartości to liczby, nie daty
  if (amount < 0 || amount === date) {
    const body = rows.slice(head + 1, head + 21);
    const cols = Math.max(0, ...body.map((r) => r.length));
    const score = (j) => body.filter((r) => parseNum(r[j]) !== null && !parseDate(r[j])).length;
    amount = Array.from({ length: cols }, (_, j) => j).filter((j) => j !== date).sort((a, b) => score(b) - score(a))[0] ?? 0;
  }
  return { header: head, date, desc: Math.max(0, find(/opis|tytul|description|nazwa|szczegol|kontrahent/)), amount };
}
const INTEREST_RE = /odsetk|kapitaliz|interest|oprocentowan|zysk z oszczedn/;
const TAX_RE = /podatek|belk|\btax\b|withholding/;
// map = { header, date, desc, amount }; belka – stawka podatku konta (0 dla odroczonego, np. Revolut)
export function parseSavingsRows(rows, map, belka = 0.19) {
  const items = [];
  rows.forEach((r, i) => {
    if (i <= (map.header ?? -1)) return;
    const date = parseDate(r[map.date]);
    const amount = parseNum(r[map.amount]);
    if (!date || amount === null || amount === 0) return;
    const desc = String(r[map.desc] ?? '').trim().slice(0, 120);
    const d = fold(desc);
    const kind = TAX_RE.test(d) && amount < 0 ? 'TAX' : INTEREST_RE.test(d) && amount > 0 ? 'INTEREST' : amount > 0 ? 'DEPOSIT' : 'WITHDRAWAL';
    items.push({ key: `s${i}`, row: i + 1, date, desc, amount: r2(amount), kind });
  });
  // Odsetki: z osobnym wierszem podatku tego dnia – kwota odsetek jest brutto (podatek pomijany); bez niego – netto
  // (faktycznie wypłacone) → brutto = netto / (1 − Belka), żeby aplikacja pokazała tę samą kwotę netto
  const taxDays = new Set(items.filter((x) => x.kind === 'TAX').map((x) => x.date));
  return items
    .filter((x) => x.kind !== 'TAX')
    .map((x) => (x.kind === 'INTEREST' ? { ...x, gross: taxDays.has(x.date) || !(belka > 0) ? x.amount : r2(x.amount / (1 - belka)), net: taxDays.has(x.date) ? r2(x.amount * (1 - belka)) : x.amount } : x));
}
// Deduplikacja po dacie + kwocie + opisie: rekord z tym samym opisem (wcześniejszy import) albo wpis ręczny bez
// opisu / z innym opisem tego samego dnia i kwoty i rodzaju (np. wpisany ręcznie przed importem) – „już jest”.
// Dwie różne operacje z tą samą kwotą tego samego dnia, ale z innymi opisami, w pliku – obie do importu.
const sameText = (a, b) => fold(a).replace(/\s+/g, ' ') === fold(b).replace(/\s+/g, ' ');
export function savingsDuplicate(x, accountId, state) {
  const same = (a, b) => Math.abs(Number(a) - Number(b)) < 0.005;
  const textOk = (note, source) => !note || sameText(note, x.desc) || source !== 'IMPORT';
  if (x.kind === 'INTEREST') return (state.income || []).some((i) => i.accountId === accountId && i.type === 'INTEREST' && i.date === x.date && (same(i.gross, x.gross) || same(i.gross * 0.81, x.amount) || same(i.gross, x.amount)) && textOk(i.note, i.source));
  return (state.cashflows || []).some((c) => c.accountId === accountId && c.date === x.date && same(c.amount, Math.abs(x.amount)) && c.type === x.kind && textOk(c.note, c.source));
}
// Powtórzony wiersz w samym pliku (ta sama data, kwota i opis) – drugi i kolejne oznaczone
export function markFileDuplicates(items) {
  const seen = new Set();
  return items.map((x) => {
    const k = `${x.date}|${x.amount}|${fold(x.desc)}`;
    const dupInFile = seen.has(k);
    seen.add(k);
    return dupInFile ? { ...x, dupInFile: true } : x;
  });
}

// ══ PPK – CSV z mapowaniem (data, wpłata pracownika, pracodawcy, dopłata państwa, wycena) ══
export function guessPpkColumns(rows) {
  const head = rows.findIndex((r) => r.some((c) => /data|date|okres/.test(fold(c))));
  const h = head >= 0 ? rows[head].map(headCell) : [];
  const find = (re) => h.findIndex((c) => re.test(c));
  return { header: head, date: Math.max(0, find(/data|okres|date/)), employee: find(/uczestnik|pracownik|wlasn/), employer: find(/pracodawc|podmiot/), state: find(/panstw|doplat|powitaln|roczn/), value: find(/wycen|wartosc|saldo|stan/) };
}
export function parsePpkRows(rows, map) {
  const out = [];
  rows.forEach((r, i) => {
    if (i <= (map.header ?? -1)) return;
    const date = parseDate(r[map.date]);
    if (!date) return;
    const pick = (k) => (map[k] >= 0 ? parseNum(r[map[k]]) || 0 : 0);
    const value = map.value >= 0 ? parseNum(r[map.value]) : null;
    const contribution = r2(pick('employee') + pick('employer') + pick('state'));
    if (!contribution && value === null) return;
    out.push({ key: `p${i}`, row: i + 1, date, employee: pick('employee'), employer: pick('employer'), state: pick('state'), contribution, value: value === null ? null : r2(value) });
  });
  return out.sort((a, b) => a.date.localeCompare(b.date));
}
// Dopisanie punktów historii PPK i (gdy jest wycena) ustawienie salda „stan na” – reszta profilu bez zmian
export function applyPpkPoints(ppk, points) {
  const hist = [...(Array.isArray(ppk?.history) ? ppk.history : [])];
  for (const p of points) {
    const i = hist.findIndex((h) => h.date === p.date);
    const entry = { date: p.date, contribution: r2(p.contribution), ...(p.value !== null && p.value !== undefined ? { value: r2(p.value) } : {}) };
    if (i >= 0) hist[i] = { ...hist[i], ...entry };
    else hist.push(entry);
  }
  hist.sort((a, b) => a.date.localeCompare(b.date));
  const last = [...hist].reverse().find((h) => Number(h.value) > 0);
  return { ...(ppk || {}), history: hist.slice(-240), ...(last ? { startBalance: last.value, balanceDate: last.date } : {}) };
}
