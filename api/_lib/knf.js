// Pobranie rejestru krótkich pozycji netto KNF (rss.knf.gov.pl) – bieżące pozycje ≥ 0,5% kapitału, bez AI.
// Serwis KNF bywa w „pracach serwisowych” (HTTP 503) – wtedy błąd z flagą maintenance, bez zgadywania danych.
import { KNF_REGISTER_URL, parseKnf } from '../../src/lib/shorts.js';

const QUERY = { cmd: 'get', language: 'pl', search: [], limit: 1000, offset: 0, method: 'Default', sort: [{ field: 'MODIFY_DATE', direction: 'desc' }], searchLogic: 'AND', searchValue: '' };

// Serwis KNF stoi na kilku węzłach – część odpowiada 503 „prace serwisowe”, więc kilka szybkich prób
export async function fetchKnfShorts({ attempts = 7, budgetMs = 20000, fetchImpl = fetch, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const started = Date.now();
  let last;
  for (let i = 0; i < attempts; i++) {
    const left = budgetMs - (Date.now() - started);
    if (left < 1500) break;
    try {
      return await fetchOnce({ timeoutMs: Math.min(10000, left), fetchImpl, attempt: i });
    } catch (e) {
      last = e;
      if (!e.maintenance && !/abort|fetch failed|ECONN|ETIMEDOUT/i.test(`${e.name} ${e.message}`)) throw e;
      if (i < attempts - 1) await wait(300 + i * 400);
    }
  }
  throw last || new Error('KNF: brak odpowiedzi');
}

async function fetchOnce({ timeoutMs, fetchImpl, attempt }) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    // Nowe połączenie przy każdej próbie (keep-alive trzymałby się węzła w pracach serwisowych)
    const r = await fetchImpl(`${KNF_REGISTER_URL}JSON?_=${Date.now().toString(36)}${attempt}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', Accept: 'application/json', 'User-Agent': 'Mozilla/5.0 (FinTrack)', Connection: 'close' },
      body: `request=${encodeURIComponent(JSON.stringify(QUERY))}`,
      signal: ctl.signal,
    });
    const text = await r.text();
    if (!r.ok) {
      const err = new Error(r.status === 503 || /prace serwisowe/i.test(text) ? 'Rejestr KNF chwilowo niedostępny (prace serwisowe)' : `KNF HTTP ${r.status}`);
      err.maintenance = r.status === 503;
      throw err;
    }
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error('KNF: nieoczekiwany format odpowiedzi');
    }
    if (json?.status && json.status !== 'success') throw new Error(`KNF: ${json.message || json.status}`);
    const positions = parseKnf(json);
    if (!positions.length && Number(json?.total) > 0) throw new Error('KNF: nie rozpoznano rekordów');
    return { positions, total: Number(json?.total) || positions.length };
  } finally {
    clearTimeout(t);
  }
}
