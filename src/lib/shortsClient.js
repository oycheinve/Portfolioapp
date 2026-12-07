// Krótkie pozycje (rejestr KNF) w aplikacji: pobranie z /api/shorts z pamięcią urządzenia (6 h), dopasowanie do spółek
// z portfela (plakietka w Portfelu) i alert w aplikacji raz dziennie przy nowej / większej pozycji. Bez AI.
import { useEffect, useMemo, useState } from 'react';
import { heldNewsTopics } from './news.js';
import { freshShorts, matchShorts, shortsMessage } from './shorts.js';
import { readNotifySettings } from './notifications.js';

const CACHE_KEY = 'fintrack-knf-shorts';
const SEEN_KEY = 'fintrack-knf-shorts-seen';
const TTL_MS = 6 * 3600 * 1000;

const readJson = (k) => {
  try {
    return JSON.parse(localStorage.getItem(k) || 'null');
  } catch {
    return null;
  }
};
const writeJson = (k, v) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* pamięć urządzenia niedostępna – bez zapisu */
  }
};

let inflight = null;
export async function loadShorts({ force = false } = {}) {
  const cached = readJson(CACHE_KEY);
  if (!force && cached?.at && Date.now() - cached.at < TTL_MS && Array.isArray(cached.positions)) return cached;
  inflight ||= fetch('/api/shorts', { headers: { Accept: 'application/json' } })
    .then(async (r) => {
      const body = await r.json().catch(() => ({}));
      if (!r.ok || !Array.isArray(body.positions)) throw new Error(body.error || `HTTP ${r.status}`);
      const v = { at: Date.now(), positions: body.positions };
      writeJson(CACHE_KEY, v);
      return v;
    })
    .catch((e) => {
      if (Array.isArray(cached?.positions)) return { ...cached, stale: true, error: e.message }; // ostatnie znane dane
      throw e;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

// Walory z portfela → klucze = id instrumentu
const heldItems = (state) => heldNewsTopics(state).map((t) => ({ key: String(t.id).replace(/^inst:/, ''), ticker: t.label, name: t.title, symbol: t.symbol }));

// { instrumentId → { label, positions[], total } } dla spółek z portfela z krótką pozycją ≥ 0,5%
export function useHeldShorts(state) {
  const [data, setData] = useState(() => readJson(CACHE_KEY));
  useEffect(() => {
    let alive = true;
    loadShorts()
      .then((v) => alive && setData(v))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  const items = useMemo(() => heldItems(state), [state]);
  return useMemo(() => {
    const out = {};
    for (const [k, v] of Object.entries(matchShorts(data?.positions || [], items))) out[k] = { ...v, total: Math.round(v.positions.reduce((s, p) => s + p.pct, 0) * 100) / 100 };
    return out;
  }, [data, items]);
}

// Alert w aplikacji (raz dziennie): nowa krótka pozycja lub wzrost o ≥ 0,1 pkt proc. na spółce z portfela
export async function checkShortsAlert(state, notify) {
  if (readNotifySettings().shorts?.on === false) return;
  const day = new Date().toISOString().slice(0, 10);
  const seen = readJson(SEEN_KEY);
  if (seen?.day === day) return;
  const data = await loadShorts();
  if (data.stale) return; // KNF niedostępny – sprawdzenie przy kolejnym otwarciu
  const { fresh, state: next } = freshShorts(matchShorts(data.positions, heldItems(state)), seen?.state || {});
  writeJson(SEEN_KEY, { day, state: next });
  const msg = shortsMessage(fresh);
  if (msg) notify(msg.body, 'warn');
}
