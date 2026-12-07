// Rejestr krótkich pozycji netto KNF (≥ 0,5% kapitału) – bez AI. Wspólne dla serwera (/api/shorts, push-cron) i aplikacji:
// parsowanie odpowiedzi KNF, dopasowanie do spółek z portfela, wykrywanie nowych/rosnących pozycji i treść alertu.

export const KNF_REGISTER_URL = 'https://rss.knf.gov.pl/rss_pub/';
export const MIN_STEP = 0.1; // wzrost pozycji o ≥ 0,1 pkt proc. = nowy alert

// Skróty GPW używane w rejestrze KNF (ISSUER_NAME) ≠ tickery – najczęściej shortowane spółki
const KNF_NAMES = {
  KTY: ['KETY'], CDR: ['CDPROJEKT'], PKN: ['PKNORLEN', 'ORLEN'], DNP: ['DINOPL'], ALE: ['ALLEGRO'], PKO: ['PKOBP'],
  PEO: ['PEKAO'], CPS: ['CYFRPLSAT'], CCC: ['CCC', 'MODIVO'], MDV: ['MODIVO'], PCO: ['PEPCO'], MBK: ['MBANK'],
  SPL: ['SANPL', 'SANTANDER'], OPL: ['ORANGEPL'], ACP: ['ASSECOPOL'], ALR: ['ALIOR'], BDX: ['BUDIMEX'], TEN: ['TSGAMES'],
  TPE: ['TAURONPE'], LWB: ['BOGDANKA'], ATT: ['GRUPAAZOTY', 'AZOTY'], CRI: ['CREOTECH'], SCW: ['SCANWAY'], BHW: ['HANDLOWY'],
  MIL: ['MILLENNIUM'], ING: ['INGBSK'], '11B': ['11BIT'], PLW: ['PLAYWAY'], EAT: ['AMREST'], DOM: ['DOMDEV'], CAR: ['INTERCARS'],
  WPL: ['WIRTUALNA'], GPP: ['GRUPRACUJ'], KRU: ['KRUK'], KGH: ['KGHM'], ZAB: ['ZABKA'], BFT: ['BENEFIT'], MRC: ['MERCATOR'],
  CRQ: ['CRQUANTUM'], MDI: ['MEDINICE'], ENA: ['ENEA'], NEU: ['NEUCA'], ASB: ['ASBIS'], DVL: ['DEVELIA'], ATC: ['ARCTIC'],
};

const ENTITIES = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' };
const decode = (s) =>
  String(s ?? '')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITIES[e.toLowerCase()] ?? m))
    .replace(/\s+/g, ' ')
    .trim();
const pctNum = (v) => {
  const n = Number(String(v ?? '').replace(',', '.').replace('%', '').trim());
  return Number.isFinite(n) && n > 0 && n < 100 ? Math.round(n * 100) / 100 : null;
};

// Odpowiedź KNF (w2ui JSON: { status, total, records: [...] }) – tolerancyjnie: tablica rekordów z HOLDER/ISSUER
export function parseKnf(json) {
  const rows = Array.isArray(json) ? json : Array.isArray(json?.records) ? json.records : Array.isArray(json?.data) ? json.data : [];
  const out = [];
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    const holder = decode(r.HOLDER_FULL_NAME);
    const issuer = decode(r.ISSUER_NAME).toUpperCase();
    const pct = pctNum(r.NET_SHORT_POSITION_O ?? r.NET_SHORT_POSITION);
    if (!holder || !issuer || pct === null) continue;
    out.push({ holder, issuer, isin: decode(r.ISIN).toUpperCase(), pct, date: String(r.POSITION_DATE || '').slice(0, 10), modified: String(r.MODIFY_DATE || '').slice(0, 10) });
  }
  return out;
}

// „ARROWSTREET CAPITAL, LIMITED PARTNERSHIP” → „Arrowstreet Capital”
export function shortHolder(name) {
  let s = decode(name).split(',')[0].trim();
  s = s.replace(/\s+\b(LIMITED PARTNERSHIP|LIMITED|LTD\.?|LLC|LLP|L\.?P\.?|SAS|S\.A\.|SA|INC\.?|PLC|GMBH|AG)\s*$/i, '').trim() || s;
  if (s === s.toUpperCase() && /[A-Z]/.test(s)) s = s.toLowerCase().replace(/(^|[\s(&/-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
  return s.length > 40 ? `${s.slice(0, 39)}…` : s;
}

const norm = (s) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ł/gi, 'L')
    .toUpperCase()
    .replace(/\b(S\.?A\.?|SPOLKA AKCYJNA|GRUPA)\b/g, '')
    .replace(/[^A-Z0-9]/g, '');

// Walor z portfela ({ ticker, name, symbol, isin? }) ↔ emitent z rejestru. Tylko GPW (bez zagranicznych sufiksów Yahoo).
export function matchesIssuer(item, pos) {
  if (item.isin && pos.isin && String(item.isin).toUpperCase() === pos.isin) return true;
  const sym = String(item.symbol || '').toUpperCase();
  if (sym && /\.[A-Z]{1,3}$/.test(sym) && !sym.endsWith('.WA')) return false;
  const ticker = norm(String(item.ticker || '').replace(/\.(WA|PL)$/i, ''));
  const issuer = norm(pos.issuer);
  if (!issuer) return false;
  if (ticker && (ticker === issuer || (KNF_NAMES[ticker] || []).includes(issuer))) return true;
  const name = norm(item.name);
  if (name.length < 4 || issuer.length < 4) return false;
  return name === issuer || name.startsWith(issuer) || issuer.startsWith(name) || (issuer.length >= 5 && name.includes(issuer)) || (name.length >= 5 && issuer.includes(name));
}

// { key → { label, positions[] } } – pozycje posortowane malejąco
export function matchShorts(positions, items) {
  const out = {};
  for (const it of items || []) {
    const list = (positions || []).filter((p) => matchesIssuer(it, p)).sort((a, b) => b.pct - a.pct);
    if (list.length) out[it.key] = { label: it.label || it.ticker || it.name, positions: list };
  }
  return out;
}

const posKey = (p) => `${p.isin || p.issuer}|${p.holder.toUpperCase()}`;

// Nowe pozycje lub wzrost o ≥ 0,1 pkt proc. względem poprzedniego stanu { klucz → % }
export function freshShorts(matched, prev = {}) {
  const fresh = [];
  const state = {};
  const seen = new Set();
  for (const { label, positions } of Object.values(matched || {})) {
    for (const p of positions) {
      const k = posKey(p);
      if (seen.has(k)) continue;
      seen.add(k);
      state[k] = p.pct;
      const before = prev && typeof prev === 'object' ? prev[k] : undefined;
      if (typeof before !== 'number' || p.pct - before >= MIN_STEP - 1e-9) fresh.push({ ...p, label, before: typeof before === 'number' ? before : null });
    }
  }
  return { fresh, state };
}

const pl = (n) => n.toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const shortPct = (n) => `${pl(n)}%`;
const line = (f) => `${f.label}: ${shortHolder(f.holder)} ${shortPct(f.pct)}${f.before !== null ? ` (było ${shortPct(f.before)})` : ''}`;

export function shortsMessage(fresh, title = 'FinTrack') {
  if (!fresh?.length) return null;
  const one = fresh.length === 1;
  const head = one ? (fresh[0].before !== null ? '⚠️ Większa krótka pozycja na ' : '⚠️ Nowa krótka pozycja na ') : '⚠️ Krótkie pozycje (KNF) – ';
  const body = one ? head + line(fresh[0]) : head + fresh.slice(0, 5).map(line).join('; ') + (fresh.length > 5 ? ` i ${fresh.length - 5} więcej` : '');
  return { title, body, url: '/#/portfolio', tag: 'fintrack-shorts' };
}
