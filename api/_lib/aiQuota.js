// Centralny bezpiecznik dziennego limitu AI (Supabase, nie RAM serwera i nie localStorage) – supabase/ai_usage.sql.
// Tabela ai_daily_counters: wywołania Gemini, wywołania dostawców zapasowych i tokeny (wej. / wyj.) per dzień,
// użytkownik i moduł. Zapis atomowy funkcjami SQL (ai_quota_begin – blokada doradcza dnia + upsert; ai_quota_finish –
// przyrosty), wyłącznie kluczem serwisowym. Dzień liczony jak doba darmowego limitu Google (północ czasu pacyficznego,
// ok. 9:00 w Polsce).
// Priorytety: akcje użytkownika (paragon, analiza, podsumowanie artykułu…) nie są blokowane nigdy; zadania w tle
// (automatyczne kategorie, ceny, przegląd tygodnia, podsumowanie miesiąca) – zablokowane, gdy dzisiejsze wywołania
// (wszystkich użytkowników jednego klucza) osiągną AI_BACKGROUND_SHARE (domyślnie 75%) z AI_DAILY_LIMIT (domyślnie 500 – suma darmowych limitów dziennych modeli w kolejce: Flash ~20 + Flash-Lite ~500 …).
// Brak Supabase / tabeli (SQL jeszcze nie uruchomiony) – licznik pomijany, AI działa jak dotąd.
import { createClient } from '@supabase/supabase-js';
import { env, supabaseServiceKey, supabaseUrl } from '../_env.js';

export const AI_MODULES = {
  earnings: 'Analityk spółek',
  receipt: 'Skaner paragonów',
  shopping: 'Lista zakupów',
  news: 'Newsy',
  budget: 'Budżet',
  coach: 'Trener AI (przegląd tygodnia)',
  tasks: 'Zadania',
};
const MODE_MODULE = {
  earnings: 'earnings',
  'earnings-interpret': 'earnings',
  receipt: 'receipt',
  shopping: 'shopping',
  'shopping-prices': 'shopping',
  article: 'news',
  digest: 'news',
  budget: 'budget',
  'weekly-review': 'coach',
  tasks: 'tasks',
};
export const moduleOf = (mode) => MODE_MODULE[mode || 'article'] || null;

export const dailyLimit = () => Math.max(1, Math.round(Number(env('AI_DAILY_LIMIT')) || 500));
export const backgroundShare = () => {
  const v = Number(env('AI_BACKGROUND_SHARE'));
  return v > 0 && v <= 1 ? v : 0.75;
};
export const backgroundCap = () => Math.max(1, Math.floor(dailyLimit() * backgroundShare()));

// Doba limitu Google: data w strefie America/Los_Angeles (RRRR-MM-DD)
export const quotaDay = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

const ANON = '00000000-0000-0000-0000-000000000000';
let client = null;
let missingUntil = 0; // brak tabeli / funkcji – kolejna próba za 10 min (bez spowalniania każdego zapytania)
const sb = () => {
  if (!supabaseUrl() || !supabaseServiceKey()) return null;
  client ||= createClient(supabaseUrl(), supabaseServiceKey(), { auth: { persistSession: false, autoRefreshToken: false } });
  return client;
};
const isMissing = (e) => ['42P01', '42883', 'PGRST202', 'PGRST205'].includes(e?.code) || /does not exist|could not find/i.test(e?.message || '');
// Zapytanie do Supabase najwyżej `ms` – licznik nie może opóźniać AI
const within = (p, ms = 2500) => Promise.race([p, new Promise((r) => setTimeout(() => r({ error: { message: 'timeout' }, timeout: true }), ms))]);

// Rezerwacja wywołania (+1) albo odmowa dla zadania w tle. { allowed, tracked, total }
export async function quotaBegin({ userId, module, background = false }) {
  const s = sb();
  if (!s || !module || Date.now() < missingUntil) return { allowed: true, tracked: false, total: null };
  try {
    const { data, error } = await within(s.rpc('ai_quota_begin', { p_user: userId || ANON, p_day: quotaDay(), p_module: module, p_background: !!background, p_cap: backgroundCap() }));
    if (error) {
      if (isMissing(error)) missingUntil = Date.now() + 600000;
      return { allowed: true, tracked: false, total: null };
    }
    return { allowed: data?.allowed !== false, tracked: data?.allowed !== false, total: Number(data?.total) || 0 };
  } catch {
    return { allowed: true, tracked: false, total: null };
  }
}

// Rozliczenie po zapytaniu: rzeczywiste wywołania Gemini (korekta rezerwacji), zapasowi dostawcy i tokeny
export async function quotaFinish({ userId, module, usage = [] }) {
  const s = sb();
  if (!s || !module) return;
  const calls = usage.filter((x) => x.call !== false);
  const gemini = calls.filter((x) => x.provider === 'gemini').length;
  try {
    await within(
      s.rpc('ai_quota_finish', {
        p_user: userId || ANON,
        p_day: quotaDay(),
        p_module: module,
        p_calls_delta: gemini - 1,
        p_fallback: calls.length - gemini,
        p_in: usage.reduce((n, x) => n + (Number(x.in) || 0), 0),
        p_out: usage.reduce((n, x) => n + (Number(x.out) || 0), 0),
      }),
      4000,
    );
  } catch {
    // licznik pomocniczy – błąd nie wpływa na odpowiedź
  }
}

// Statystyka dla Ustawień: bieżący miesiąc użytkownika per moduł + dzisiejsze wykorzystanie limitu (cały klucz)
export async function usageStats(userId) {
  const base = { configured: false, limit: dailyLimit(), backgroundShare: backgroundShare(), day: quotaDay() };
  const s = sb();
  if (!s) return { ...base, reason: 'Brak konfiguracji Supabase na serwerze' };
  const day = quotaDay();
  const monthStart = `${day.slice(0, 7)}-01`;
  const [mine, today] = await Promise.all([
    within(s.from('ai_daily_counters').select('day, module, calls, fallback_calls, tokens_in, tokens_out, background_calls, blocked').eq('user_id', userId || ANON).gte('day', monthStart).lte('day', day), 4000),
    within(s.from('ai_daily_counters').select('user_id, calls, blocked').eq('day', day), 4000),
  ]);
  const err = mine.error || today.error;
  if (err) return { ...base, reason: isMissing(err) ? 'Uruchom supabase/ai_usage.sql w Supabase' : err.message };
  const modules = {};
  for (const r of mine.data || []) {
    const m = (modules[r.module] ||= { id: r.module, label: AI_MODULES[r.module] || r.module, calls: 0, fallbackCalls: 0, in: 0, out: 0, background: 0, blocked: 0, todayCalls: 0 });
    m.calls += r.calls;
    m.fallbackCalls += r.fallback_calls;
    m.in += Number(r.tokens_in) || 0;
    m.out += Number(r.tokens_out) || 0;
    m.background += r.background_calls;
    m.blocked += r.blocked;
    if (r.day === day) m.todayCalls += r.calls;
  }
  const rows = today.data || [];
  return {
    ...base,
    configured: true,
    month: day.slice(0, 7),
    modules: Object.values(modules).sort((a, b) => b.in + b.out - (a.in + a.out)),
    today: {
      calls: rows.reduce((n, r) => n + r.calls, 0),
      mine: rows.filter((r) => r.user_id === (userId || ANON)).reduce((n, r) => n + r.calls, 0),
      blocked: rows.reduce((n, r) => n + r.blocked, 0),
      backgroundCap: backgroundCap(),
    },
  };
}
