// Wspólny klient AI po stronie serwera (Gemini + zapasowi dostawcy). Wszystkie wywołania modeli z funkcji /api
// przechodzą przez `summarize` z tego modułu: kolejka modeli Gemini, ponowienia przy przeciążeniu, router zapasowych
// dostawców (Mistral / Groq / OpenRouter) i zbieranie zużycia tokenów per zapytanie (AsyncLocalStorage).
// Plik w katalogu z „_” nie jest publicznym endpointem Vercel.
//
// Tryby wywołania (opcje zapytania – `runWithUsage(fn, { fastFail })` albo `spec.fastFail`):
//   • interaktywny (domyślny) – akcja użytkownika: przy 503 / 500 (przeciążenie Google) do 2 ponowień tego samego
//     modelu z odstępem 2 s i 3 s, potem kolejne modele i dostawcy zapasowi; łączny budżet do 50 s (maxDuration 60 s);
//   • fastFail – zadania w tle (automatyczne kategorie, ceny): krótki budżet (AI_FASTFAIL_MS, domyślnie 8,5 s – zawsze
//     poniżej 10 s), bez czekania na ponowienia i bez dostawców zapasowych; błąd wraca od razu.
import { AsyncLocalStorage } from 'node:async_hooks';
import { ApiError, GoogleGenAI } from '@google/genai';
import { env } from '../_env.js';

export { ApiError };

// Alias najnowszego szybkiego modelu „flash” z darmowym pakietem w Google AI Studio (konkretne wersje, np.
// gemini-1.5 / 2.0 / 2.5-flash, Google wycofuje – alias przechodzi na aktualną wersję automatycznie)
const DEFAULT_MODEL = 'gemini-flash-latest';
export const apiKey = () => env('GEMINI_API_KEY', 'GOOGLE_API_KEY');

// Domyślna instrukcja / schemat / parser (podsumowanie artykułu) – ustawiane przez endpoint (configureDefaults)
const DEFAULTS = { system: '', schema: undefined, parse: null };
export function configureDefaults(d) {
  Object.assign(DEFAULTS, d);
}

const FAST_FAIL_MS = () => Math.max(3000, Math.min(9500, Number(env('AI_FASTFAIL_MS')) || 8500));
const reqOpts = () => usageStore.getStore()?.opts || {};

// ── Wywołanie modelu (Gemini: instrukcja systemowa + odpowiedź JSON zgodna ze schematem) ──
// Usługa: najpierw Gemini API (Google AI Studio – klucze „AIza…” oraz nowsze „AQ.…”), a gdy odrzuci klucz albo nie
// ma modelu – Vertex AI w trybie express (klucze „AQ.…” z Google Cloud). GEMINI_VERTEX=1 / 0 wymusza jedną usługę.
const backends = (key = apiKey()) => {
  const force = env('GEMINI_VERTEX');
  if (force === '1') return ['vertex'];
  if (force === '0') return ['studio'];
  return /^AQ\./.test(key) ? ['studio', 'vertex'] : ['studio'];
};
export const keyKind = (key = apiKey()) => backends(key).join(' → ');
// Modele po kolei: wybrany (GEMINI_MODEL), domyślny, alias najnowszego „flash”; przy 404 – wykryty z listy modeli
// Przeciążenie (503), przekroczony czas po stronie Google (504 DEADLINE_EXCEEDED) albo limit modelu (429)
// → kolejny model z listy (osobne limity darmowego pakietu; wersja lite zwykle odpowiada szybciej)
// Na końcu – starsze, stabilne wersje z osobną pulą mocy obliczeniowej (alias „latest” wskazuje najnowszy model, który
// bywa najczęściej przeciążony); lista do nadpisania zmienną GEMINI_FALLBACK_MODELS (po przecinku). Niedostępne (404)
// są pomijane do końca życia instancji.
const FALLBACK_MODELS = ['gemini-2.5-flash', 'gemini-2.5-flash-lite'];
const fallbackModels = () => (env('GEMINI_FALLBACK_MODELS') ? env('GEMINI_FALLBACK_MODELS').split(',').map((m) => m.trim()) : FALLBACK_MODELS);
export const modelChain = () => [...new Set([env('GEMINI_MODEL'), DEFAULT_MODEL, 'gemini-flash-lite-latest', ...fallbackModels()].filter(Boolean)).values()].filter((m) => !missingModels.has(m));
// Modele, które zwróciły 404 (wycofane / niedostępne dla klucza) – pomijane w kolejnych zapytaniach tej instancji
const missingModels = new Set();
// Łączny czas prób w jednym zapytaniu (Vercel przerywa funkcję po czasie → HTTP 504)
const TIME_BUDGET_MS = 50000; // funkcja ma maxDuration 60 s
const overloaded = (e) => e instanceof ApiError && [429, 500, 503, 504].includes(e.status);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Próba przerwana po naszej stronie (limit czasu) – jak przeciążenie: kolejny model
export const timedOut = (e) => e?.name === 'TimeoutError' || e?.name === 'AbortError' || /aborted|timed? ?out/i.test(e?.message || '');
const retryable = (e) => e instanceof ApiError && [400, 401, 403, 404].includes(e.status) && (e.status !== 400 || /api key|api_key|credential|auth/i.test(e.message || ''));

const clients = new Map();
const clientFor = (backend, key) => {
  const id = `${backend}|${key}`;
  if (!clients.has(id)) clients.set(id, backend === 'vertex' ? new GoogleGenAI({ vertexai: true, apiKey: key }) : new GoogleGenAI({ apiKey: key }));
  return clients.get(id);
};

// Dostępny model „flash” z listy modeli klucza (bez wersji lite / obrazowych / głosowych), najnowszy pierwszy
async function discoverFlash(client) {
  const names = [];
  try {
    for await (const m of await client.models.list({ config: { pageSize: 200 } })) {
      const name = String(m.name || '').replace(/^models\//, '');
      const actions = m.supportedActions || m.supportedGenerationMethods || [];
      if (/flash/.test(name) && !/lite|image|tts|audio|live|thinking|exp/.test(name) && (!actions.length || actions.includes('generateContent'))) names.push(name);
    }
  } catch {
    return [];
  }
  return names.sort((x, y) => y.localeCompare(x, 'en', { numeric: true }));
}

export const lastRoute = { backend: null, model: null, attempts: [] };
const keyRejected = (e) => e instanceof ApiError && (e.status === 401 || e.status === 403 || (e.status === 400 && /api key|api_key|credential|auth/i.test(e.message || '')));

// ── Zapasowi dostawcy AI (router) ────────────────────────────────────────────────────────────────────────────────
// Gemini zostaje głównym modelem. Gdy wszystkie modele Gemini są przeciążone (503/500), nie zdążyły (504 / limit czasu)
// albo mają wyczerpany limit (429), zapytanie idzie kolejno do skonfigurowanych darmowych dostawców (API zgodne
// z OpenAI; klucze tylko na serwerze, bez VITE_): MISTRAL_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY. Brak klucza –
// dostawca pomijany; bez żadnego klucza działanie jak dotąd.
// Waga zadania (spec.tier) dobiera modele i kolejność dostawców:
//   heavy  – analiza raportów (duży tekst, liczby): najpierw Mistral (duży limit tokenów/min), potem Groq, OpenRouter;
//   medium – streszczenia newsów, interpretacja analizy: najpierw Groq (najszybszy), potem Mistral, OpenRouter;
//   light  – kategorie zadań / zakupów, ceny: małe szybkie modele (Groq 8B, Mistral Small); w Gemini – najpierw „lite”.
// Prywatność (spec.share): „public” (raporty spółek, newsy) i „low” (nazwy produktów / zadań) mogą iść do dostawców
// zapasowych; zadania bez oznaczenia (budżet, paragony, przegląd tygodnia) – wyłącznie Gemini, chyba że
// AI_FALLBACK_PERSONAL=1. Zrzuty ekranu trafiają tylko do modeli z obsługą obrazów; pozostałe dostają sam tekst
// (z adnotacją o pominiętych załącznikach). Odpowiedź – JSON wg tego samego schematu, walidowany tymi samymi parse.
const FALLBACK_RESERVE_MS = 20000; // czas zostawiony dostawcom zapasowym z łącznego budżetu zapytania
const listEnv = (name, def) => (env(name) ? env(name).split(',').map((m) => m.trim()).filter(Boolean) : def);
const PROVIDERS = {
  mistral: {
    url: 'https://api.mistral.ai/v1/chat/completions',
    key: 'MISTRAL_API_KEY',
    models: { heavy: ['mistral-large-latest', 'mistral-medium-latest'], medium: ['mistral-medium-latest', 'mistral-small-latest'], light: ['mistral-small-latest'] },
    vision: ['mistral-medium-latest', 'mistral-small-latest'],
    imageUrl: (u) => u, // Mistral: image_url jako tekst
  },
  groq: {
    url: 'https://api.groq.com/openai/v1/chat/completions',
    key: 'GROQ_API_KEY',
    models: {
      heavy: ['meta-llama/llama-4-scout-17b-16e-instruct', 'openai/gpt-oss-120b', 'llama-3.3-70b-versatile'], // Scout – największy darmowy limit tokenów / min (duże raporty)
      medium: ['openai/gpt-oss-120b', 'meta-llama/llama-4-scout-17b-16e-instruct', 'llama-3.3-70b-versatile'],
      light: ['llama-3.1-8b-instant', 'openai/gpt-oss-20b'],
    },
    vision: ['meta-llama/llama-4-scout-17b-16e-instruct'],
    maxImages: 5,
    imageUrl: (u) => ({ url: u }),
  },
  openrouter: {
    url: 'https://openrouter.ai/api/v1/chat/completions',
    key: 'OPENROUTER_API_KEY',
    models: { heavy: ['meta-llama/llama-3.3-70b-instruct:free'], medium: ['meta-llama/llama-3.3-70b-instruct:free'], light: ['meta-llama/llama-3.3-70b-instruct:free'] },
    vision: [],
    jsonMode: false, // darmowe modele nie zawsze obsługują response_format – JSON wymuszany instrukcją
    imageUrl: (u) => ({ url: u }),
  },
};
const PROVIDER_ORDER = { heavy: ['mistral', 'groq', 'openrouter'], medium: ['groq', 'mistral', 'openrouter'], light: ['groq', 'mistral', 'openrouter'] };
const tierOf = (spec) => (spec ? spec.tier || (spec.groq ? 'heavy' : 'medium') : 'medium');
const shareable = (spec) => !spec || spec.share === 'public' || spec.share === 'low' || spec.groq === true || env('AI_FALLBACK_PERSONAL') === '1';
// Modele dostawcy dla wagi zadania; nadpisanie: <DOSTAWCA>_MODELS (wszystkie wagi) albo <DOSTAWCA>_MODELS_<WAGA>
const providerModels = (id, tier) => listEnv(`${id.toUpperCase()}_MODELS_${tier.toUpperCase()}`, listEnv(`${id.toUpperCase()}_MODELS`, PROVIDERS[id].models[tier]));
export const fallbackProviders = () => Object.keys(PROVIDERS).filter((id) => env(PROVIDERS[id].key));
const skipModel = new Set(); // 404 / model wycofany – pomijany do końca życia instancji

function fallbackParts(userContent) {
  const parts = typeof userContent === 'string' ? [{ text: userContent }] : Array.isArray(userContent) ? userContent : [];
  const text = parts.filter((p) => typeof p?.text === 'string').map((p) => p.text).join('\n\n');
  const images = parts.filter((p) => p?.inlineData && /^image\//.test(p.inlineData.mimeType || '')).map((p) => `data:${p.inlineData.mimeType};base64,${p.inlineData.data}`);
  const other = parts.filter((p) => p?.inlineData && !/^image\//.test(p.inlineData.mimeType || '')).length; // np. skan PDF
  return { text, images, other };
}
// Odpowiedź modelu bywa w bloku ```json albo z tekstem dookoła – zostaje sam obiekt JSON
const jsonOnly = (t) => {
  const s = String(t || '').trim();
  const i = s.indexOf('{');
  const j = s.lastIndexOf('}');
  return i >= 0 && j > i ? s.slice(i, j + 1) : s;
};

// Darmowe limity tokenów na minutę (Groq; zapytanie = tekst wejściowy + max_tokens) – tekst przycinany z góry, żeby
// zmieścić się w limicie zamiast dostać 413. Wartości z zestawień 10.2026; nadpisanie: GROQ_TPM_<model> nie jest potrzebne.
const PROVIDER_TPM = { 'groq:openai/gpt-oss-120b': 8000, 'groq:openai/gpt-oss-20b': 8000, 'groq:llama-3.3-70b-versatile': 12000, 'groq:meta-llama/llama-4-scout-17b-16e-instruct': 30000, 'groq:llama-3.1-8b-instant': 6000 };
const estTokens = (t) => Math.ceil(String(t || '').length / 3.2); // tekst polski ~3–3,5 znaku na token (z zapasem)
export function fitToTpm(id, model, system, text, maxTokens, images = 0) {
  const tpm = PROVIDER_TPM[`${id}:${model}`];
  if (!tpm) return { text, maxTokens };
  const out = Math.min(maxTokens, Math.max(1024, Math.floor(tpm * 0.35)));
  const room = Math.floor(tpm * 0.9) - out - estTokens(system) - images * 1600;
  if (room < 800) return null; // za mały limit na to zadanie – następny model
  if (estTokens(text) <= room) return { text, maxTokens: out };
  return { text: `${String(text).slice(0, Math.floor(room * 3.2))}\n(…tekst skrócony ze względu na limit modelu zapasowego)`, maxTokens: out };
}

async function providerGenerate(id, model, system, text0, images, spec, deadline, { noJson = false } = {}) {
  const p = PROVIDERS[id];
  const fit = fitToTpm(id, model, system, text0, Math.min(spec?.maxTokens || 4096, 8192), images.length);
  if (!fit) throw new ApiError({ message: `${id} ${model}: zadanie za duże na darmowy limit tokenów / min`, status: 413 });
  const text = fit.text;
  const content = images.length ? [{ type: 'text', text }, ...images.map((u) => ({ type: 'image_url', image_url: p.imageUrl(u) }))] : text;
  const body = {
    model,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content },
    ],
    temperature: spec?.temperature ?? 0.2,
    max_tokens: fit.maxTokens,
    ...(p.jsonMode === false || noJson ? {} : { response_format: { type: 'json_object' } }),
    ...(id === 'groq' && /gpt-oss/.test(model) ? { reasoning_effort: 'low' } : {}),
  };
  const r = await fetch(p.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env(p.key)}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(Math.max(3000, deadline - Date.now())),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError({ message: `${id} ${model}: ${j?.error?.message || j?.message || `HTTP ${r.status}`}`, status: r.status });
  const choice = j.choices?.[0] || {};
  // Odpowiedź w kształcie odpowiedzi Gemini – dla wspólnych funkcji parse
  // Groq: x-ratelimit-*-requests = zapytania na dobę, *-tokens = tokeny na minutę (rzeczywiste limity klucza)
  const h = (n) => (r.headers?.get?.(n) ? Number(r.headers.get(n)) : null);
  const lim = id === 'groq' ? { rpd: h('x-ratelimit-limit-requests'), rpdLeft: h('x-ratelimit-remaining-requests'), tpm: h('x-ratelimit-limit-tokens'), tpmLeft: h('x-ratelimit-remaining-tokens') } : null;
  recordUsage(id, j.model || model, j.usage?.prompt_tokens, j.usage?.completion_tokens, lim && lim.rpd !== null ? lim : null);
  return { text: jsonOnly(choice.message?.content), modelVersion: `${id}/${j.model || model}`, candidates: [{ finishReason: choice.finish_reason === 'length' ? 'MAX_TOKENS' : 'STOP' }] };
}

async function fallbackRoute(userContent, spec, deadline) {
  const { text, images, other } = fallbackParts(userContent);
  if (!text.trim() && !images.length) return null;
  const tier = tierOf(spec);
  const system = `${spec?.system || DEFAULTS.system}\n\nOdpowiedz WYŁĄCZNIE jednym obiektem JSON (bez komentarzy i bloków kodu) zgodnym z tym JSON Schema:\n${JSON.stringify(spec?.schema || DEFAULTS.schema)}`;
  let lastErr;
  for (const id of PROVIDER_ORDER[tier].filter((x) => env(PROVIDERS[x].key))) {
    const p = PROVIDERS[id];
    // Ze zrzutami – najpierw modele z obsługą obrazów, potem tekstowe (bez zrzutów, z adnotacją)
    const models = providerModels(id, tier);
    const withImages = images.length ? [...new Set([...p.vision.filter((m) => !skipModel.has(`${id}/${m}`)), ...models])] : models;
    for (const model of withImages) {
      if (skipModel.has(`${id}/${model}`)) continue;
      const vision = images.length > 0 && p.vision.includes(model);
      if (!vision && !text.trim()) continue; // same zrzuty, a model bez obrazów
      const sentImages = vision ? images.slice(0, p.maxImages || 8) : [];
      const skipped = images.length - sentImages.length + other;
      let input = skipped ? `${text}\n\n(Uwaga: pominięto ${skipped} załącznik(i) – zrzuty / PDF; analizuj wyłącznie przekazane materiały.)` : text;
      for (let shrink = 0; shrink < 2; shrink += 1) {
        if (Date.now() > deadline - 2500) throw lastErr || new ApiError({ message: 'Brak czasu na dostawców zapasowych', status: 504 });
        try {
          let response;
          try {
            response = await providerGenerate(id, model, system, input, sentImages, spec, deadline);
          } catch (e0) {
            // Tryb JSON nieobsługiwany dla tego modelu / ze zrzutami (400) – ponownie bez response_format (JSON z instrukcji)
            if (!(e0 instanceof ApiError && e0.status === 400 && /json|response_format|format/i.test(e0.message || ''))) throw e0;
            response = await providerGenerate(id, model, system, input, sentImages, spec, deadline, { noJson: true });
          }
          Object.assign(lastRoute, { backend: id, model });
          const out = (spec?.parse || DEFAULTS.parse)(response, `${id}/${model}`);
          return Object.assign(out, { fallback: { provider: id, model, skipped } });
        } catch (e) {
          lastErr = e;
          lastRoute.attempts.push(`${id}:${model} → ${timedOut(e) ? 'limit czasu' : e.status ?? 'błąd'}`);
          if (e instanceof ApiError && e.status === 404) skipModel.add(`${id}/${model}`);
          if (e instanceof ApiError && e.status === 429) recordLimitHit(id, model, e);
          // Za duże zapytanie na limit tokenów/min darmowego planu (413 albo 429 z „Limit X, Requested Y”): najpierw inny
          // model; na ostatnim modelu dostawcy – tekst przycięty proporcjonalnie i jedna ponowna próba
          const m = /limit\D*(\d+)\D+requested\D*(\d+)/i.exec(e.message || '');
          const isLast = model === withImages[withImages.length - 1];
          if (isLast && (e.status === 413 || (e.status === 429 && m))) {
            const ratio = m ? (Number(m[1]) / Number(m[2])) * 0.8 : 0.5;
            if (ratio > 0.15 && ratio < 1) {
              input = `${input.slice(0, Math.floor(input.length * ratio))}\n(…tekst skrócony ze względu na limit modelu zapasowego)`;
              continue;
            }
          }
          if (e instanceof ApiError && (e.status === 401 || e.status === 403)) break; // klucz odrzucony – następny dostawca
          break; // inny błąd – następny model
        }
      }
      if (lastErr instanceof ApiError && (lastErr.status === 401 || lastErr.status === 403)) break;
    }
  }
  if (lastErr) throw lastErr;
  return null;
}

export async function summarize(userContent, spec = null) {
  const key = apiKey();
  lastRoute.attempts = [];
  // fastFail (zadania w tle) – krótki budżet poniżej 10 s, bez ponowień i bez dostawców zapasowych
  const fast = !!(spec?.fastFail || reqOpts().fastFail);
  const budget = fast ? FAST_FAIL_MS() : Math.min(TIME_BUDGET_MS, spec?.budgetMs || TIME_BUDGET_MS); // spec.budgetMs – krótszy budżet (np. druga próba)
  const hardDeadline = Date.now() + budget;
  const useFallback = !fast && fallbackProviders().length > 0 && shareable(spec);
  // Z dostawcami zapasowymi Gemini ma krótszy budżet – reszta czasu dla nich
  const deadline = useFallback ? hardDeadline - FALLBACK_RESERVE_MS : hardDeadline;
  try {
    // Test konfiguracji: AI_FORCE_FALLBACK=1 – z pominięciem Gemini (tylko zadania, które mogą iść do zapasowych)
    if (useFallback && env('AI_FORCE_FALLBACK') === '1') throw new ApiError({ message: 'AI_FORCE_FALLBACK – test dostawców zapasowych', status: 503 });
    return await summarizeGemini(key, userContent, spec, deadline, fast);
  } catch (e) {
    const busy = overloaded(e) || timedOut(e);
    if (!useFallback || !busy) throw e;
    try {
      const r = await fallbackRoute(userContent, spec, hardDeadline);
      if (r) return r;
    } catch {
      // zapasowi też zawiedli – zwracamy błąd Gemini (czytelny komunikat o przeciążeniu)
    }
    throw e;
  }
}

// Ponowienia przy przeciążeniu (503 / 500) w trybie interaktywnym: odstępy 2 s i 3 s (najwyżej 2 ponowne próby)
const RETRY_503_MS = [2000, 3000];
async function summarizeGemini(key, userContent, spec, deadline, fast = false) {
  let firstError; // błąd pierwszej usługi (Gemini API) – ważniejszy niż błąd usługi zapasowej
  for (const backend of backends(key)) {
    // Vertex AI tylko wtedy, gdy Gemini API odrzuciło sam klucz (nie przy przeciążeniu, limicie czy braku modelu)
    if (firstError && !keyRejected(firstError)) break;
    let lastError;
    let busyError; // przeciążenie / limit czasu – ważniejsze niż 404 modelu zapasowego, który nie istnieje dla klucza
    const client = clientFor(backend, key);
    const tried = new Set();
    const chainFor = () => (tierOf(spec) === 'light' ? [...modelChain().filter((m) => /lite/.test(m)), ...modelChain().filter((m) => !/lite/.test(m))] : modelChain());
    let chain = chainFor();
    let rested = false;
    for (let round = 0; round < 3; round += 1) {
      for (const model of chain) {
        if (tried.has(model)) continue;
        tried.add(model);
        if (Date.now() > deadline - 3000) break; // brak czasu na kolejną próbę
        try {
          let response;
          try {
            response = await generate(client, model, userContent, deadline, spec);
          } catch (e) {
            // Limit na minutę (429 z „retryDelay” ≤ 20 s, nie dzienny) – odczekanie wskazanego czasu i jedna ponowna próba
            const wait = e instanceof ApiError && e.status === 429 && !/PerDay/i.test(e.message || '') ? Number((String(e.message).match(/retryDelay"?\s*:\s*"?(\d+(?:\.\d+)?)s/) || [])[1]) : NaN;
            if (!fast && Number.isFinite(wait) && wait <= 20 && Date.now() + wait * 1000 < deadline - 10000) {
              recordLimitHit('gemini', model, e);
              await sleep(wait * 1000 + 300);
              response = await generate(client, model, userContent, deadline, spec);
            } else {
              if (fast || timedOut(e) || !(overloaded(e) && e.status !== 429 && e.status !== 504)) throw e;
              // Chwilowe przeciążenie (503 / 500) – do 2 ponownych prób tego samego modelu z odstępem 2 s, potem 3 s
              let err = e;
              for (const pause of RETRY_503_MS) {
                if (Date.now() + pause > deadline - 8000) throw err;
                await sleep(pause);
                try {
                  response = await generate(client, model, userContent, deadline, spec);
                  err = null;
                  break;
                } catch (e2) {
                  err = e2;
                  if (timedOut(e2) || !(e2 instanceof ApiError && [500, 503].includes(e2.status))) throw e2;
                }
              }
              if (err) throw err;
            }
          }
          Object.assign(lastRoute, { backend, model });
          const um = response?.usageMetadata;
          recordUsage('gemini', response?.modelVersion || model, um?.promptTokenCount, (um?.candidatesTokenCount || 0) + (um?.thoughtsTokenCount || 0));
          return (spec?.parse || DEFAULTS.parse)(response, model);
        } catch (e) {
          // ostatni „ważny” błąd: przeciążenie/limit nie przykrywa wcześniejszego braku modelu i odwrotnie
          lastError = e;
          lastRoute.attempts.push(`${backend}:${model} → ${timedOut(e) ? 'limit czasu' : e.status ?? 'błąd'}`);
          if (e instanceof ApiError && e.status === 429) recordLimitHit('gemini', model, e);
          if (e instanceof ApiError && e.status === 404) missingModels.add(model);
          if (overloaded(e) || timedOut(e)) {
            busyError = e;
            continue; // przeciążony / limit / za długo – następny model
          }
          if (!(e instanceof ApiError) && e.status === 502) continue; // ucięta / nieczytelna odpowiedź (JSON) – następny model
          if (e instanceof ApiError && e.status === 400 && !keyRejected(e)) continue; // ogólny „invalid argument” – następny model
          if (!retryable(e)) throw e;
          if (e.status !== 404) break; // klucz odrzucony przez tę usługę – następna usługa
        }
      }
      // Wszystkie modele przeciążone (503/500, bez limitu 429 i bez przekroczenia czasu), a czas jeszcze jest –
      // krótka przerwa i jeszcze jedna runda po całej liście (przeciążenia Google zwykle trwają kilka sekund)
      if (!fast && !rested && busyError instanceof ApiError && [500, 503].includes(busyError.status) && Date.now() < deadline - 20000) {
        rested = true;
        await sleep(2500);
        tried.clear();
        chain = chainFor();
        continue;
      }
      if (!(lastError instanceof ApiError && lastError.status === 404) || backend !== 'studio') break;
      if (Date.now() > deadline - 6000) break;
      chain = (await discoverFlash(client)).filter((m) => !tried.has(m) && !missingModels.has(m)).slice(0, 2); // żaden model nie istnieje – wykryte
      if (!chain.length) break;
    }
    firstError ||= busyError || lastError;
  }
  throw firstError;
}

// Bez httpOptions.timeout: SDK wysyła go do Google jako nagłówek X-Server-Timeout i Google przerywa generowanie
// błędem 504 DEADLINE_EXCEEDED („Deadline expired before operation could complete”). Limit czasu tylko po naszej
// stronie (abortSignal). „Myślenie” modelu wyłączone (proste podsumowanie, a znacząco wydłuża odpowiedź); model,
// który nie przyjmuje tej opcji (400), dostaje zapytanie bez niej – zapamiętane dla instancji.
const noThinking = new Set();
async function generate(client, model, userContent, deadline = Date.now() + 45000, spec = null) {
  const base = {
    systemInstruction: spec?.system || DEFAULTS.system,
    responseMimeType: 'application/json',
    responseJsonSchema: spec?.schema || DEFAULTS.schema,
    temperature: spec?.temperature ?? 0.2, // rzeczowe podsumowanie bez „twórczości”
    maxOutputTokens: spec?.maxTokens || 4096,
  };
  const perTry = spec?.perTryMs || 28000;
  const call = (config) =>
    client.models.generateContent({
      model,
      contents: [{ role: 'user', parts: Array.isArray(userContent) ? userContent : [{ text: userContent }] }], // tekst albo części (np. obraz paragonu)
      // jedna próba najwyżej 28 s – zostaje czas na model zapasowy w ramach budżetu zapytania
      config: { ...config, abortSignal: AbortSignal.timeout(Math.max(spec?.fastFail || reqOpts().fastFail ? 1500 : 5000, Math.min(perTry, deadline - Date.now() - 1000))) },
    });
  if (noThinking.has(model)) return call(base);
  try {
    return await call({ ...base, thinkingConfig: { thinkingBudget: 0 } });
  } catch (e) {
    // Model nie przyjmuje wyłączenia „myślenia” – Google odpowiada ogólnym 400 („Request contains an invalid
    // argument”), więc każdy 400 niezwiązany z kluczem → to samo zapytanie bez thinkingConfig
    if (!(e instanceof ApiError && e.status === 400 && !/api key|api_key|credential|auth/i.test(e.message || ''))) throw e;
    noThinking.add(model);
    return call(base);
  }
}

// Zużycie AI w zapytaniu (tokeny z odpowiedzi modeli) – dołączane do odpowiedzi jako `aiUsage` (licznik w aplikacji,
// Ustawienia → Zużycie AI). Osobno dla każdego zapytania (AsyncLocalStorage), bez wpływu na resztę odpowiedzi.
export const usageStore = new AsyncLocalStorage();
// Uruchomienie obsługi zapytania z osobnym licznikiem zużycia i opcjami (np. { fastFail: true })
export function runWithUsage(fn, opts = {}) {
  const u = [];
  u.opts = { ...opts };
  return usageStore.run(u, () => fn(u));
}
export function setRequestOptions(o) {
  const u = usageStore.getStore();
  if (u) u.opts = { ...(u.opts || {}), ...o };
}
export function recordUsage(provider, model, inTok, outTok, limits = null) {
  const u = usageStore.getStore();
  if (u) u.push({ provider, model, in: Number(inTok) || 0, out: Number(outTok) || 0, ...(limits ? { limits } : {}) });
}
// Limit od dostawcy bez zużycia tokenów (np. Gemini 429 z „quotaValue” – rzeczywisty limit darmowego klucza)
export function recordLimitHit(provider, model, e) {
  const u = usageStore.getStore();
  if (!u) return;
  const msg = String(e?.message || '');
  const id = (msg.match(/"quotaId"\s*:\s*"([^"]+)"/) || [])[1] || '';
  const value = Number((msg.match(/"quotaValue"\s*:\s*"?(\d+)/) || [])[1]) || null;
  // Rodzaj limitu tylko z identyfikatora od Google – bez niego nie zakładamy wyczerpania dziennego (mogło to być np.
  // chwilowe ograniczenie na minutę)
  const kind = /PerDay/i.test(id) ? 'rpd' : /Token/i.test(id) ? 'tpm' : /PerMinute/i.test(id) ? 'rpm' : 'unknown';
  u.push({ provider, model, in: 0, out: 0, call: false, limitHit: { kind, value, certain: !!id } });
}
