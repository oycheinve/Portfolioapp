// /api/inflation-sync – pobranie miesięcznych wskaźników inflacji CPI (GUS) i zapis w tabeli Supabase inflation_rates.
// Wywołania: Vercel Cron (GET z „Authorization: Bearer <CRON_SECRET>”, vercel.json), pg_cron (?secret=<CRON_SECRET>)
// albo zalogowany użytkownik z Ustawień („Pobierz z GUS teraz”, token sesji Supabase). ?dry=1 – podgląd bez zapisu.
// Źródła: 1) GUS – plik „Miesięczne wskaźniki cen towarów i usług konsumpcyjnych od 1982 roku” (CSV; adres można
// nadpisać zmienną GUS_CPI_CSV_URL), 2) zapasowo Eurostat HICP dla Polski (uzupełnia tylko brakujące miesiące).
// Zmienne: SUPABASE_URL (albo VITE_SUPABASE_URL), SUPABASE_SERVICE_ROLE_KEY, CRON_SECRET; opcjonalnie GUS_CPI_CSV_URL.
import { createClient } from '@supabase/supabase-js';
import { env, missingSupabaseMessage, supabaseEnvReport, supabaseServiceKey, supabaseUrl } from './_env.js';
import { expectedLatestMonth, mergeRows, monthKeyOf, parseEurostat, parseGusCsv, ratesFromIndex, saneRate } from '../src/lib/inflation.js';

export const config = { maxDuration: 60 };

const GUS_CSV = [
  'https://stat.gov.pl/download/gfx/portalinformacyjny/pl/defaultstronaopisowa/4741/1/1/miesieczne_wskazniki_cen_towarow_i_uslug_konsumpcyjnych_od_1982_roku.csv',
];
const EUROSTAT = (dataset, coicop) =>
  `https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/${dataset}?format=JSON&lang=EN&geo=PL&${coicop}&sinceTimePeriod=2000-01`;
const FROM_YEAR = 2000;
const HEADERS = { 'User-Agent': 'FinTrack/1.0 (inflation sync)', Accept: 'text/csv,application/json,*/*' };

async function getText(url) {
  const res = await fetch(url, { headers: HEADERS, redirect: 'follow', signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  // Pliki GUS bywają w UTF-8 albo Windows-1250
  const utf = new TextDecoder('utf-8').decode(buf);
  return /�/.test(utf) ? new TextDecoder('windows-1250').decode(buf) : utf;
}

export async function fetchGus(log) {
  const urls = [env('GUS_CPI_CSV_URL'), ...GUS_CSV].filter(Boolean);
  for (const url of urls) {
    try {
      const rows = parseGusCsv(await getText(url)).filter((r) => r.year >= FROM_YEAR);
      log.push(`GUS ${url.split('/').pop()}: ${rows.length} miesięcy`);
      if (rows.length >= 12) return rows;
    } catch (e) {
      log.push(`GUS ${url.split('/').pop()}: ${e.message}`);
    }
  }
  return [];
}

// Od 2026 r. Eurostat publikuje HICP w klasyfikacji COICOP 2018 (wymiar coicop18), a stara seria (coicop=CP00)
// kończy się na 2025-12 – wcześniej brany był pierwszy niepusty wariant, więc nowsze miesiące nie docierały.
// Teraz wszystkie warianty naraz; pierwszeństwo ma ten z najnowszym miesiącem, pozostałe uzupełniają braki.
// index – zbiór indeksu cen (stopy r/r i m/m liczone z niego, ratesFromIndex); pozostałe – gotowe stopy
const EUROSTAT_VARIANTS = [
  { label: 'indeks coicop18=TOTAL', index: 'prc_hicp_minr', q: 'coicop18=TOTAL' },
  { label: 'coicop=CP00', yoy: 'prc_hicp_manr', mom: 'prc_hicp_mmor', q: 'coicop=CP00' },
];
export async function fetchEurostat(log, get = getText) {
  const results = await Promise.all(
    EUROSTAT_VARIANTS.map(async (v) => {
      try {
        let rows;
        if (v.index) rows = ratesFromIndex(JSON.parse(await get(EUROSTAT(v.index, v.q)))).filter((r) => r.yoy !== null);
        else {
          const [yoy, mom] = await Promise.all([get(EUROSTAT(v.yoy, v.q)), get(EUROSTAT(v.mom, v.q)).catch(() => 'null')]);
          rows = mergeRows(parseEurostat(JSON.parse(yoy), 'yoy'), parseEurostat(JSON.parse(mom) || {}, 'mom')).filter((r) => r.yoy !== null);
        }
        const last = rows.at(-1);
        log.push(`Eurostat HICP (${v.label}): ${rows.length} miesięcy${last ? `, do ${monthKeyOf(last.year, last.month)}` : ''}`);
        return { rows, last: last ? monthKeyOf(last.year, last.month) : '' };
      } catch (e) {
        log.push(`Eurostat HICP (${v.label}): ${e.message}`);
        return { rows: [], last: '' };
      }
    }),
  );
  const ok = results.filter((r) => r.rows.length).sort((a, b) => b.last.localeCompare(a.last));
  return ok.length ? mergeRows(...ok.map((r) => r.rows)) : [];
}

async function authorized(req, url, key) {
  const secret = env('CRON_SECRET');
  const bearer = String(req.headers?.authorization || '').replace(/^Bearer\s+/i, '').trim();
  const qs = new URL(req.url || '/', 'http://x').searchParams.get('secret');
  if (secret && (bearer === secret || qs === secret)) return true;
  if (!bearer || !url || !key) return false;
  const sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await sb.auth.getUser(bearer);
  return !error && !!data?.user;
}

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

// Zapis: dane GUS nadpisują wiersze nieoznaczone jako ręczne; dane zapasowe (Eurostat) tylko uzupełniają brakujące
export async function syncInflation({ sb, dry = false, fetchers = {}, now0 = new Date() }) {
  const log = [];
  const gus = await (fetchers.gus || fetchGus)(log);
  // Plik GUS bywa nieaktualny (przestał być uzupełniany / przeniesiony) – wtedy Eurostat uzupełnia miesiące po
  // ostatnim odczycie GUS (wcześniej zapas włączał się tylko przy zupełnym braku danych GUS i tabela stała w miejscu)
  const gusLast = gus.reduce((mx, r) => (monthKeyOf(r.year, r.month) > mx ? monthKeyOf(r.year, r.month) : mx), '');
  const expected = (fetchers.expected || expectedLatestMonth)(now0);
  const fallbackAll = !gus.length || gusLast < expected ? await (fetchers.eurostat || fetchEurostat)(log) : [];
  if (gus.length && gusLast < expected) log.push(`GUS: ostatni odczyt ${gusLast}, oczekiwany ${expected} – uzupełnienie z Eurostatu`);
  const fallback = fallbackAll.filter((r) => monthKeyOf(r.year, r.month) > gusLast);
  const fallbackKeys = new Set(fallback.map((r) => monthKeyOf(r.year, r.month)));
  const fetched = [...gus, ...fallback];
  if (!fetched.length) return { ok: false, error: 'Nie udało się pobrać danych o inflacji z GUS ani ze źródła zapasowego', log };
  const { data: existing, error } = await sb.from('inflation_rates').select('year, month, yoy, mom, source, is_manual');
  if (error) throw new Error(/inflation_rates/.test(error.message || '') ? 'brak tabeli inflation_rates – uruchom supabase/inflation_rates.sql' : error.message);
  const byKey = new Map((existing || []).map((r) => [monthKeyOf(r.year, r.month), r]));
  const now = new Date().toISOString();
  const upserts = [];
  for (const r of fetched) {
    const prev = byKey.get(monthKeyOf(r.year, r.month));
    if (prev?.is_manual) continue;
    // Błędny zapis w bazie (indeks ~100 zamiast stopy – wcześniejszy zbiór Eurostatu) – zastępowany jak brakujący
    // Uwaga: Number(null) = 0 – puste pola sprawdzane jawnie (wcześniej puste m/m zapisywało się jako 0)
    const broken = prev && prev.yoy !== null && !saneRate(Number(prev.yoy));
    const prevYoy = prev && !broken && prev.yoy !== null ? Number(prev.yoy) : null;
    const prevMom = prev && prev.mom !== null && saneRate(Number(prev.mom), 'mom') ? Number(prev.mom) : null;
    // Źródło zapasowe nie zastępuje istniejących odczytów – tylko uzupełnia puste pola (r/r albo m/m)
    // Wiersz z tego samego źródła (Eurostat → Eurostat) – aktualizowany w całości (naprawa wcześniejszych zer m/m)
    const fb = fallbackKeys.has(monthKeyOf(r.year, r.month)) && prev && prev.source !== r.source;
    if (fb && !(prevYoy === null && r.yoy != null) && !(prevMom === null && r.mom != null)) continue;
    const yoy = fb ? (prevYoy ?? r.yoy) : (r.yoy ?? prevYoy);
    const mom = fb ? (prevMom ?? r.mom) : (r.mom ?? prevMom);
    const src = fb && prevYoy !== null ? prev.source : r.source;
    const same = prev && (prev.yoy === null ? yoy == null : Number(prev.yoy) === yoy) && (prev.mom === null ? mom == null : Number(prev.mom) === mom) && prev.source === src;
    if (same) continue;
    upserts.push({ year: r.year, month: r.month, yoy: Number.isFinite(yoy) ? yoy : null, mom: Number.isFinite(mom) ? mom : null, source: src, updated_at: now });
  }
  // Błędne zapisy bez zastępstwa w pobranych danych – czyszczone (r/r = null; aplikacja użyje szacunku)
  const fixed = new Set(upserts.map((u) => monthKeyOf(u.year, u.month)));
  for (const [k, prev] of byKey) {
    if (prev.is_manual || fixed.has(k)) continue;
    const badYoy = prev.yoy !== null && !saneRate(Number(prev.yoy));
    const badMom = prev.mom !== null && !saneRate(Number(prev.mom), 'mom');
    if (badYoy || badMom) upserts.push({ year: prev.year, month: prev.month, yoy: badYoy || prev.yoy === null ? null : Number(prev.yoy), mom: badMom || prev.mom === null ? null : Number(prev.mom), source: prev.source, updated_at: now });
  }
  if (!dry && upserts.length) {
    for (let i = 0; i < upserts.length; i += 500) {
      const { error: e2 } = await sb.from('inflation_rates').upsert(upserts.slice(i, i + 500), { onConflict: 'year,month' });
      if (e2) throw new Error(e2.message);
    }
  }
  const last = [...fetched].sort((a, b) => a.year - b.year || a.month - b.month).at(-1);
  return { ok: true, source: gus.length ? (fallback.length ? `GUS + Eurostat HICP (od ${monthKeyOf(fallback[0].year, fallback[0].month)})` : 'GUS') : fetched[0].source, months: fetched.length, latest: monthKeyOf(last.year, last.month), latestYoy: last.yoy, written: dry ? 0 : upserts.length, pending: upserts.length, dry, log };
}

async function checkConfig(res) {
  const report = supabaseEnvReport();
  const out = { ok: false, ...report, cronSecret: !!env('CRON_SECRET'), table: null };
  if (report.url && report.serviceKey) {
    try {
      const sb = createClient(supabaseUrl(), supabaseServiceKey(), { auth: { persistSession: false, autoRefreshToken: false } });
      const { count, error } = await sb.from('inflation_rates').select('year', { count: 'exact', head: true });
      out.table = error ? `błąd: ${error.message}` : `${count ?? 0} wierszy`;
      out.ok = !error;
    } catch (e) {
      out.table = `błąd połączenia: ${e.message}`;
    }
  } else {
    out.error = missingSupabaseMessage(true);
  }
  return send(res, 200, out);
}

export default async function handler(req, res) {
  const params = new URL(req.url || '/', 'http://x').searchParams;
  // GET /api/inflation-sync?check=1 – diagnoza konfiguracji (bez wartości zmiennych i bez pobierania danych)
  if (params.get('check') === '1') return checkConfig(res);
  const url = supabaseUrl();
  const key = supabaseServiceKey();
  if (!url || !key) return send(res, 503, { error: missingSupabaseMessage(true) });
  try {
    if (!(await authorized(req, url, key))) return send(res, 401, { error: 'Brak uprawnień (CRON_SECRET albo zalogowany użytkownik)' });
    const dry = params.get('dry') === '1';
    const sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const out = await syncInflation({ sb, dry });
    return send(res, out.ok ? 200 : 502, out);
  } catch (e) {
    return send(res, 500, { error: e.message });
  }
}
