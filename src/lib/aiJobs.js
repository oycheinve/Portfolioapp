// Zadania AI w tle (paragon, podsumowanie newsów dnia): aplikacja nadaje zadaniu identyfikator i zapisuje je na urządzeniu
// (`fintrack-ai-jobs`, bez synchronizacji – wynik odbiera to urządzenie). Serwer kończy pracę także po zamknięciu
// aplikacji i zapisuje wynik (tabela ai_jobs). Gdy odpowiedź dotrze od razu – zadanie jest potwierdzane i usuwane;
// gdy aplikację zamknięto wcześniej – przy następnym otwarciu `resumeAiJobs` odbiera wynik i przekazuje go dalej:
// paragon → kolejka `fintrack-pending-receipts` (Budżet otwiera ekran weryfikacji), podsumowanie → pamięć Newsów.
import { ackAiJob, fetchAiJob, requestReceipt, storeSummary } from './newsAi.js';
import { recordAiUsage } from './aiUsage.js';
import { trackTask } from './bgTasks.js';

export { runningTasks, subscribeTasks } from './bgTasks.js';

const JOBS_KEY = 'fintrack-ai-jobs';
export const PENDING_RECEIPTS_KEY = 'fintrack-pending-receipts';
export const PENDING_RECEIPT_EVENT = 'fintrack-pending-receipt';
const STALE_MS = 2 * 60 * 1000; // dłużej „w toku” – funkcja serwera już nie żyje (limit 60 s)
const active = new Set(); // zadania, na które ta sesja aplikacji jeszcze czeka
export const JOBS_CHANGED_EVENT = 'fintrack-ai-jobs-changed';
// Zdjęcie paragonu w drodze (skompresowane, zwykle 100–300 kB) – do czasu odpowiedzi; gdy aplikację zamknięto, zanim
// dotarło na serwer (albo serwer nie dokończył), przy następnym otwarciu odczyt ponawiany jest automatycznie (do 3 razy).
// IndexedDB (localStorage ma ~5 MB i bywa już zapełniony danymi aplikacji – zdjęcie się nie mieściło); zapasowo
// localStorage (`fintrack-receipt-uploads`, także odczyt starszych zapisów). Najwyżej 3 zdjęcia.
const UPLOADS_KEY = 'fintrack-receipt-uploads';
const readLsUploads = () => {
  const v = read(UPLOADS_KEY, {});
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
};
let dbp = null;
const uploadsDb = () =>
  (dbp ||= new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) return reject(new Error('brak IndexedDB'));
    const rq = indexedDB.open('fintrack-receipt-uploads', 1);
    rq.onupgradeneeded = () => rq.result.createObjectStore('uploads');
    rq.onsuccess = () => resolve(rq.result);
    rq.onerror = () => reject(rq.error);
  }).catch((e) => {
    dbp = null;
    throw e;
  }));
const idb = async (mode, fn) => {
  const db = await uploadsDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('uploads', mode);
    const r = fn(tx.objectStore('uploads'));
    tx.oncomplete = () => resolve(r?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
};
async function saveUpload(id, data) {
  const rec = { ...data, at: Date.now() };
  try {
    const all = (await idb('readonly', (st) => st.getAll())) || [];
    const keys = (await idb('readonly', (st) => st.getAllKeys())) || [];
    const old = keys.map((k, i) => [k, all[i]?.at || 0]).sort((a, b) => b[1] - a[1]).slice(2).map(([k]) => k);
    await idb('readwrite', (st) => {
      for (const k of old) st.delete(k);
      return st.put(rec, id);
    });
    return true;
  } catch {
    const keep = Object.fromEntries(Object.entries(readLsUploads()).sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).slice(0, 2));
    try {
      localStorage.setItem(UPLOADS_KEY, JSON.stringify({ ...keep, [id]: rec }));
      return true;
    } catch {
      return false; // brak miejsca – bez automatycznego ponowienia
    }
  }
}
async function getUpload(id) {
  try {
    const v = await idb('readonly', (st) => st.get(id));
    if (v) return v;
  } catch {
    // brak IndexedDB – localStorage niżej
  }
  return readLsUploads()[id] || null;
}
function dropUpload(id) {
  idb('readwrite', (st) => st.delete(id)).catch(() => {});
  const all = readLsUploads();
  if (!(id in all)) return;
  delete all[id];
  write(UPLOADS_KEY, all);
}


const read = (k, d) => {
  try {
    const v = JSON.parse(localStorage.getItem(k) || 'null');
    return v ?? d;
  } catch {
    return d;
  }
};
const write = (k, v) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    // brak localStorage – zadania w tle wyłączone
  }
};
export const readJobs = () => (Array.isArray(read(JOBS_KEY, [])) ? read(JOBS_KEY, []) : []);
const newId = () => (globalThis.crypto?.randomUUID ? crypto.randomUUID() : `j${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`);

// Nowe zadanie: { id } – przekazać jako jobId w zapytaniu
export function beginJob(mode, meta = {}) {
  const id = newId();
  write(JOBS_KEY, [...readJobs().filter((j) => Date.now() - j.at < 7 * 86400000), { id, mode, meta, at: Date.now() }]);
  active.add(id);
  return id;
}
// Odpowiedź dotarła do aplikacji (sukces albo błąd zapytania) – zadanie zamknięte, wynik na serwerze niepotrzebny
export function endJob(id, { keep = false } = {}) {
  active.delete(id);
  if (keep) {
    // np. przerwane połączenie – wynik odbierzemy z serwera (Layout sprawdza zaraz i co 15 s)
    window.dispatchEvent(new CustomEvent(JOBS_CHANGED_EVENT));
    return;
  }
  write(JOBS_KEY, readJobs().filter((j) => j.id !== id));
  ackAiJob(id);
}
// Błąd sieci (aplikacja zamknięta / wstrzymana w tle, brak zasięgu) – a nie odpowiedź serwera z błędem
export const isNetworkDrop = (e) => e instanceof TypeError || /Failed to fetch|NetworkError|Load failed|network|aborted/i.test(String(e?.message || ''));

export const hasOpenJobs = () => readJobs().some((j) => !active.has(j.id));

export function readPendingReceipts() {
  const v = read(PENDING_RECEIPTS_KEY, []);
  return Array.isArray(v) ? v : [];
}
// Ekran Budżetu ze skanerem otwarty (odbierze paragon od razu) – licznik, bez Reacta
let receiptViewers = 0;
export const watchReceipts = () => {
  receiptViewers += 1;
  return () => {
    receiptViewers -= 1;
  };
};
function enqueueReceipt(receipt, hash) {
  write(PENDING_RECEIPTS_KEY, [...readPendingReceipts(), { receipt, hash: hash || '', at: Date.now() }]);
  window.dispatchEvent(new CustomEvent(PENDING_RECEIPT_EVENT));
}
// Odczyt paragonu przez AI niezależny od ekranu: wynik trafia do kolejki paragonów (Budżet otwiera weryfikację od razu
// albo przy następnym wejściu), więc zmiana zakładki nic nie przerywa; zamknięcie aplikacji – zadanie ai_jobs na serwerze.
// Zwraca { viewed } – czy skaner był otwarty w chwili odczytu. Błąd – wyjątek.
export async function scanReceiptInBackground({ base64, mime, hash, budget, extras, retry = 0 }) {
  const done = trackTask('receipt', 'Odczyt paragonu');
  const jobId = beginJob('receipt', { hash, ...(retry ? { retry } : {}) });
  await saveUpload(jobId, { base64, mime, hash, budget, extras }).catch(() => false); // także przy ponowieniu – kolejne przerwanie też do odzyskania
  try {
    const { receipt } = await requestReceipt(base64, mime, budget, jobId, extras);
    endJob(jobId);
    dropUpload(jobId);
    if (!receipt?.items?.length) throw new Error('Nie rozpoznano pozycji – zrób wyraźniejsze zdjęcie całego paragonu');
    enqueueReceipt(receipt, hash);
    return { viewed: receiptViewers > 0, receipt };
  } catch (e) {
    const drop = isNetworkDrop(e);
    if (active.has(jobId)) endJob(jobId, { keep: drop });
    if (!drop) dropUpload(jobId);
    throw e;
  } finally {
    done();
  }
}
export function takePendingReceipt() {
  const list = readPendingReceipts();
  if (!list.length) return null;
  write(PENDING_RECEIPTS_KEY, list.slice(1));
  return list[0];
}

const JOB_LABEL = { receipt: 'Odczyt paragonu', digest: 'Podsumowanie newsów' };
let resuming = false;
// Odbiór wyników zadań z poprzednich sesji. handlers: { notify(text, kind), openBudget() }. Zadania usuniętych modułów
// (np. dawny Analityk wyników – tryb „earnings”) są po cichu potwierdzane i usuwane
export async function resumeAiJobs(handlers = {}) {
  if (resuming) return;
  resuming = true;
  try {
    for (const job of readJobs()) {
      if (active.has(job.id)) continue;
      if (!JOB_LABEL[job.mode]) {
        // zadanie usuniętego modułu – bez odbioru wyniku i komunikatu
        write(JOBS_KEY, readJobs().filter((j) => j.id !== job.id));
        ackAiJob(job.id);
        continue;
      }
      const age = Date.now() - job.at;
      let r;
      try {
        r = await fetchAiJob(job.id);
      } catch {
        continue; // brak sieci – spróbujemy przy następnym otwarciu
      }
      if (r.status === 'pending' && age < STALE_MS) continue; // serwer jeszcze pracuje
      if (r.status === 'auth' || r.status === 'retry' || (r.status === 'unknown' && age < 30000 && r.reason !== 'no-table' && r.reason !== 'no-key')) continue; // bez zapisu zadań na serwerze nie ma na co czekać
      write(JOBS_KEY, readJobs().filter((j) => j.id !== job.id));
      const upload = await getUpload(job.id);
      dropUpload(job.id);
      // Zdjęcie nie dotarło na serwer albo serwer nie dokończył – ponowny odczyt z zapisanego zdjęcia (raz)
      if (job.mode === 'receipt' && upload?.base64 && Number(job.meta?.retry || 0) < 3 && (r.status === 'unknown' || r.status === 'pending') && age < 86400000) {
        if (r.status === 'pending') ackAiJob(job.id);
        handlers.notify?.('🧾 Paragon wysłany przed zamknięciem aplikacji – ponawiam odczyt…', 'info');
        scanReceiptInBackground({ base64: upload.base64, mime: upload.mime, hash: upload.hash, budget: upload.budget, extras: upload.extras, retry: Number(job.meta?.retry || 0) + 1 })
          .then(({ receipt }) => {
            handlers.notify?.(`🧾 Paragon${receipt.shop ? ` ${receipt.shop}` : ''} odczytany – sprawdź i zatwierdź w Budżecie`, 'success');
            handlers.openBudget?.();
          })
          .catch((e) => handlers.notify?.(`Odczyt paragonu: ${e?.message || 'nie udało się'} – zeskanuj go ponownie`, 'warn'));
        continue;
      }
      if (r.result && (r.status === 'done' || r.status === 'error')) recordAiUsage(job.mode, r.result, r.status === 'done'); // zużycie AI zadania dokończonego w tle
      if (r.status === 'done' && r.result) {
        if (job.mode === 'receipt' && r.result.receipt?.items?.length) {
          write(PENDING_RECEIPTS_KEY, [...readPendingReceipts(), { receipt: r.result.receipt, hash: job.meta?.hash || '', at: job.at }]);
          window.dispatchEvent(new CustomEvent(PENDING_RECEIPT_EVENT));
          handlers.notify?.(`🧾 Paragon${r.result.receipt.shop ? ` ${r.result.receipt.shop}` : ''} odczytany w tle – sprawdź i zatwierdź w Budżecie`, 'success');
          handlers.openBudget?.();
        } else if (job.mode === 'digest' && storeSummary(job.meta?.key, r.result)) {
          handlers.notify?.('📰 Podsumowanie newsów dokończone w tle – Newsy', 'success');
        }
        ackAiJob(job.id);
      } else if (r.status === 'error') {
        handlers.notify?.(`${JOB_LABEL[job.mode] || 'Zadanie AI'} (w tle): ${r.result?.error || 'nie udało się'}`, 'warn');
        ackAiJob(job.id);
      } else if (r.status === 'pending') {
        handlers.notify?.(`${JOB_LABEL[job.mode] || 'Zadanie AI'} – w tle nie udało się dokończyć, spróbuj ponownie`, 'warn');
        ackAiJob(job.id);
      } else if (job.mode === 'receipt' && age < 86400000) {
        // 'unknown': zdjęcie nie dotarło na serwer (aplikację zamknięto w trakcie wysyłania) albo brak tabeli ai_jobs
        // reason od serwera: no-key / no-table – zapis zadań w tle wyłączony (konfiguracja), not-found – nie dotarło
        handlers.notify?.(
          r.reason === 'no-table'
            ? '🧾 Odczyt paragonu przerwany, a serwer nie zapisuje zadań w tle – brak tabeli ai_jobs (uruchom supabase/ai_jobs.sql w Supabase). Zeskanuj paragon ponownie'
            : r.reason === 'no-key'
              ? '🧾 Odczyt paragonu przerwany, a serwer nie zapisuje zadań w tle – brak SUPABASE_SERVICE_ROLE_KEY na Vercelu. Zeskanuj paragon ponownie'
              : '🧾 Paragon nie zdążył się wysłać przed zamknięciem aplikacji – zeskanuj go ponownie',
          'warn',
        );
      }
      // pozostałe 'unknown' – po cichu usunięte
    }
  } finally {
    resuming = false;
  }
}
