import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Bar, BarChart, CartesianGrid, Cell, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Check, ChevronDown, Copy, FileText, History, Image as ImageIcon, Loader2, Paperclip, Sparkles, Trash2, X } from 'lucide-react';
import { useApp } from '../../state/AppContext.jsx';
import { requestEarnings, requestEarningsInterpretation } from '../../lib/newsAi.js';
import { compressImage } from '../../lib/receipts.js';
import { importChunk } from '../../lib/appUpdate.js';
import { PREFS_CHANGED_EVENT } from '../../lib/budget.js';
import { beginJob, endJob, isNetworkDrop } from '../../lib/aiJobs.js';
import { runningTasks, subscribeTasks, trackTask } from '../../lib/bgTasks.js';
import { EARNINGS_KEY, RETENTION_DAYS, analysisMemory, attachGuidance, isAnnualPeriod, isGuidanceOnly, latestResultsEntry, mergeGuidanceEntries, overallVerdict, companyKey, companyMetricNames, companyPeriods, deleteCompanyHistory, deleteEarnings, periodOrder, metricRef, readEarnings, readHistory, saveEarnings, setInterpretation, surprise } from '../../lib/earnings.js';
import { chartChrome, seriesColor } from '../../lib/colors.js';
import { findProfile, hasContent, profileContext, profileKpis, readProfiles } from '../../lib/companyProfiles.js';
import { applyExtras, applySeed, availableSeeds, upgradeSeed } from '../../lib/earningsSeed.js';
import { formatDate } from '../../lib/format.js';
import { Card, ChartTooltip } from '../ui.jsx';
import { Legend } from '../charts/chartUtils.jsx';

const VERDICT = {
  beat: { label: 'BEAT', title: 'Lepiej niż punkt odniesienia', cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300' },
  miss: { label: 'MISS', title: 'Gorzej niż punkt odniesienia', cls: 'bg-red-100 text-red-800 dark:bg-red-500/15 dark:text-red-300' },
  inline: { label: 'ZGODNIE', title: 'Podobnie jak punkt odniesienia', cls: 'bg-stone-200 text-stone-700 dark:bg-white/10 dark:text-stone-200' },
  mixed: { label: 'MIESZANE', title: 'Część pozycji lepiej, część gorzej', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300' },
  unknown: { label: 'BEZ OCENY', title: 'Brak punktu odniesienia (konsensusu)', cls: 'bg-stone-100 text-stone-500 dark:bg-white/5 dark:text-stone-400' },
};
const Verdict = ({ v, big }) => {
  const x = VERDICT[v] || VERDICT.unknown;
  return (
    <span title={x.title} className={`inline-flex shrink-0 items-center rounded-md font-bold tracking-wide ${big ? 'px-2.5 py-1 text-xs' : 'px-1.5 py-0.5 text-[10px]'} ${x.cls}`}>
      {x.label}
    </span>
  );
};
const nf = (v, d = 2) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('pl-PL', { maximumFractionDigits: d }));
const kb = (n) => (n >= 1048576 ? `${(n / 1048576).toLocaleString('pl-PL', { maximumFractionDigits: 1 })} MB` : `${Math.max(1, Math.round(n / 1024))} kB`);
const inputCls = 'h-10 w-full min-w-0 rounded-lg border border-stone-200 bg-white px-3 text-sm outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/30 dark:border-white/10 dark:bg-neutral-800';
// Limity jednego zapytania (Vercel: 4,5 MB treści): pliki binarne łącznie ≤ ~3,8 MB base64, tekst ≤ 145 tys. znaków
const MAX_B64 = 3_800_000;
const MAX_PDF_INLINE = 2_600_000; // większy PDF → tekst wyciągnięty w przeglądarce
const MAX_TEXT = 145000;
const PDF_DIGEST_CHARS = 40000; // esencja finansowa jednego raportu PDF (~10–12 tys. tokenów)
const TEXT_RE = /\.(txt|csv|tsv|md|json|html?|xml)$/i;
const b64Of = (file) =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).slice(String(r.result).indexOf(',') + 1));
    r.onerror = () => reject(new Error('Nie udało się odczytać pliku'));
    r.readAsDataURL(file);
  });
const htmlToText = (h) => h.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, '\n').replace(/<\/t[dh]>/gi, '\t').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/[ \t]+\n/g, '\n');

// Analityk wyników spółek (BETA): wyłącznie Twoje materiały – wklejony tekst, zrzuty ekranu, raporty PDF i pliki
// tekstowe (bez wyszukiwania w internecie, bez limitów wyszukiwarki). AI wyłuskuje wskaźniki istotne dla branży,
// a każda analiza dopisuje liczby do własnej historii spółki (kwartał po kwartale) – z niej powstają wykresy.
export default function EarningsAnalyst() {
  const { state, actions } = useApp();
  const [query, setQuery] = useState('');
  const [text, setText] = useState('');
  const [files, setFiles] = useState([]); // { id, name, kind: 'image' | 'pdf' | 'text', mime, data, text, size, note }
  const [busy, setBusy] = useState('');
  const [list, setList] = useState(readEarnings);
  const [hist, setHist] = useState(readHistory);
  // Analiza rozpoczęta przed zmianą zakładki trwa dalej (zapis w pamięci urządzenia) – po powrocie stan „w toku”,
  // a po jej zakończeniu odświeżenie listy
  const bgBusy = useSyncExternalStore(subscribeTasks, runningTasks).some((t) => t.kind === 'earnings');
  const shownBusy = busy || (bgBusy ? 'AI analizuje Twoje materiały w tle…' : '');
  const wasBg = useRef(bgBusy);
  useEffect(() => {
    if (wasBg.current && !bgBusy) {
      setList(readEarnings());
      setHist(readHistory());
    }
    wasBg.current = bgBusy;
  }, [bgBusy]);
  const [company, setCompany] = useState(() => companyKey(readEarnings()[0]?.analysis || {}) || Object.keys(readHistory())[0] || null);
  const [openKey, setOpenKey] = useState(() => readEarnings()[0]?.key || null);
  const [toggled, setToggled] = useState({}); // ręcznie rozwinięte / zwinięte analizy (domyślnie: tylko najświeższa)
  // Zapisane wcześniej „okresy” z samych zapowiedzi zarządu (bez liczb) – dołączone do najnowszej analizy spółki
  useEffect(() => {
    if (mergeGuidanceEntries()) setList(readEarnings());
  }, []);
  // Analiza zapisana poza tym widokiem (np. dokończona w tle po zamknięciu aplikacji) – odświeżenie listy i historii
  useEffect(() => {
    const on = (e) => {
      if (e.detail?.key !== EARNINGS_KEY) return;
      setList(readEarnings());
      setHist(readHistory());
    };
    window.addEventListener(PREFS_CHANGED_EVENT, on);
    return () => window.removeEventListener(PREFS_CHANGED_EVENT, on);
  }, []);
  const fileRef = useRef(null);
  // Dane startowe XTB (Q1–Q3 2026 vs konsensus): wczytywane automatycznie, gdy XTB jest w portfelu, inaczej – przyciskiem
  // Dane startowe spółek (XTB, LPP…): automatycznie, gdy spółka jest w portfelu, inaczej – przyciskiem
  const [seeds, setSeeds] = useState(availableSeeds);
  const loadSeed = (key) => {
    const seed = seeds.find((x) => x.key === key);
    if (applySeed(key)) {
      setList(readEarnings());
      setHist(readHistory());
      setCompany(key);
      setOpenKey(readEarnings().find((e) => e.analysis.ticker === key)?.key || null);
      actions.notify(`Dodano dane startowe ${seed?.label || key}`, 'success');
    }
    setSeeds(availableSeeds());
  };
  useEffect(() => {
    // Wcześniej wczytane dane startowe → aktualizacja do nowej wersji (np. pełne przychody Q3 2026)
    // Starsze okresy dla spółek wczytanych wcześniej + aktualizacja wersji danych startowych
    const extras = applyExtras();
    if (upgradeSeed() || extras) {
      setList(readEarnings());
      setHist(readHistory());
    }
    const held = new Set((state.instruments || []).map((i) => String(i.ticker || '').toUpperCase()));
    for (const sd of availableSeeds()) if (held.has(sd.key)) loadSeed(sd.key);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const tickers = useMemo(() => [...new Set((state.instruments || []).map((i) => i.ticker || i.name).filter(Boolean))].sort(), [state.instruments]);
  const companies = useMemo(() => Object.entries(hist).map(([key, c]) => ({ key, ...c, count: Object.keys(c.periods || {}).length })).sort((a, b) => a.company.localeCompare(b.company, 'pl')), [hist]);
  const b64Used = files.reduce((n, f) => n + (f.data?.length || 0), 0);
  // Profil spółki z Ustawień (kontekst dla AI): po tickerze / nazwie z pola albo wybranej spółki
  const profiles = useMemo(readProfiles, [busy]); // eslint-disable-line react-hooks/exhaustive-deps
  const sel0 = hist[company];
  const matched = useMemo(() => {
    const p = query.trim() ? findProfile(profiles, { ticker: query.trim(), company: query.trim() }) : sel0 ? findProfile(profiles, { ticker: sel0.ticker, company: sel0.company }) : null;
    return hasContent(p) ? p : null;
  }, [profiles, query, sel0]);

  // Profil z Ustawień (z treścią) dla spółki z analizy – świeży odczyt (mógł zostać dopisany w międzyczasie)
  const profileFor = (a) => {
    const p = findProfile(readProfiles(), { ticker: a.ticker, company: a.company });
    return hasContent(p) ? p : null;
  };

  const addFiles = async (e) => {
    const picked = [...(e.target.files || [])];
    e.target.value = '';
    let used = b64Used;
    let textUsed = text.length + files.reduce((n, f) => n + (f.text?.length || 0), 0);
    for (const file of picked) {
      const id = `${file.name}-${file.size}-${Date.now()}`;
      try {
        if (file.type.startsWith('image/')) {
          setBusy(`Przygotowanie: ${file.name}…`);
          const img = await compressImage(file);
          if (used + img.base64.length > MAX_B64) throw new Error('za dużo zrzutów w jednym zapytaniu – usuń część plików');
          used += img.base64.length;
          setFiles((f) => [...f, { id, name: file.name, kind: 'image', mime: img.mime, data: img.base64, size: img.bytes }]);
        } else if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
          // Raport PDF: tekst wyciągnięty w przeglądarce i zawężony do esencji finansowej (sprawozdania, wybrane dane,
          // komentarz zarządu) – bez spisu treści, oświadczeń, danych audytora itp. Mały payload = mniej przeciążeń AI.
          // Skan bez warstwy tekstowej – jak dotąd cały plik (gdy mieści się w limicie zapytania).
          setBusy(`Odczyt tekstu z PDF: ${file.name}…`);
          const { pdfToText } = await importChunk(() => import('../../lib/pdfText.js'));
          const { reportDigest } = await importChunk(() => import('../../lib/reportDigest.js'));
          const r = await pdfToText(file, { pages: true, onProgress: (i, n) => setBusy(`Odczyt PDF ${file.name}: strona ${i}/${n}…`) });
          if (r.pageTexts.some((t) => t.trim())) {
            const budget = Math.max(12000, Math.min(PDF_DIGEST_CHARS, MAX_TEXT - textUsed));
            const d = reportDigest(r.pageTexts, { maxChars: budget });
            textUsed += d.chars;
            const kept = d.kept.length && d.kept.length < r.totalPages ? `${d.kept.length}/${r.totalPages} str. (esencja finansowa)` : `${r.pages}/${r.totalPages} str.`;
            setFiles((f) => [...f, { id, name: file.name, kind: 'text', text: d.text, size: file.size, note: `PDF → tekst, ${kept}${d.rawChars > d.chars ? ` · ${kb(d.chars)} z ${kb(d.rawChars)}` : ''}` }]);
          } else if (file.size <= MAX_PDF_INLINE && used + file.size * 1.37 <= MAX_B64) {
            setBusy(`Wczytywanie PDF: ${file.name}…`);
            const data = await b64Of(file);
            used += data.length;
            setFiles((f) => [...f, { id, name: file.name, kind: 'pdf', mime: 'application/pdf', data, size: file.size, note: 'skan – bez warstwy tekstowej' }]);
          } else {
            throw new Error('PDF nie zawiera tekstu (skan) – dodaj zrzuty ekranu kluczowych tabel');
          }
        } else if (file.type.startsWith('text/') || TEXT_RE.test(file.name)) {
          const raw = await file.text();
          const t = /\.html?$/i.test(file.name) || file.type === 'text/html' ? htmlToText(raw) : raw;
          setFiles((f) => [...f, { id, name: file.name, kind: 'text', text: t.slice(0, MAX_TEXT), size: file.size }]);
        } else {
          throw new Error('nieobsługiwany format – zapisz dokument jako PDF albo wklej tekst');
        }
      } catch (err) {
        actions.notify(`${file.name}: ${err.message}`, 'warn');
      }
    }
    setBusy('');
  };

  const run = async (e) => {
    e?.preventDefault();
    const fileText = files
      .filter((f) => f.kind === 'text')
      .map((f) => `\n[Plik: ${f.name}]\n${f.text}`)
      .join('\n');
    const allText = `${text.trim()}${fileText}`.slice(0, MAX_TEXT);
    const bin = files.filter((f) => f.kind !== 'text').map((f) => ({ data: f.data, mime: f.mime, name: f.name }));
    if (!allText.trim() && !bin.length) return;
    // Historia spółki z własnej bazy – AI odniesie się do trendu
    const known = hist[companyKey({ ticker: query.trim() })] || (!query.trim() && company ? hist[company] : null);
    const history = known ? companyPeriods(known).map(({ quarter, revenue, netIncome, ebitda, eps }) => ({ quarter, revenue, netIncome, ebitda, eps })) : [];
    setBusy('AI analizuje Twoje materiały…');
    // Działa dalej po zmianie zakładki (wynik zapisuje się w historii); po zamknięciu aplikacji – zadanie na serwerze
    const finishTask = trackTask('earnings', 'Analiza wyników');
    try {
      const profile = profileContext(matched);
      // Pamięć analiz: skróty wcześniejszych analiz tej spółki – AI sprawdza, czy trendy / zapowiedzi się materializują
      const memory = analysisMemory(query.trim() ? companyKey({ ticker: query.trim() }) : company);
      const payload = { query: query.trim() || known?.ticker || known?.company || '', text: allText, files: bin, history, profile, memory, metricNames: known ? companyMetricNames(known) : [] };
      // Przeciążenie modeli Google (503) – do 2 automatycznych ponowień po 15 i 30 s, z odliczaniem w przycisku
      // Zadanie w tle: po zamknięciu aplikacji serwer dokończy analizę – zapisze się przy kolejnym otwarciu
      const jobId = beginJob('earnings');
      payload.jobId = jobId;
      let res;
      for (let attempt = 0; ; attempt += 1) {
        try {
          res = await requestEarnings(payload);
          endJob(jobId);
          break;
        } catch (err) {
          if (attempt >= 2 || !/przeciąż|nie zdążył/i.test(err.message || '')) {
            endJob(jobId, { keep: isNetworkDrop(err) });
            throw err;
          }
          for (let s = attempt ? 30 : 15; s > 0; s -= 1) {
            setBusy(`Modele AI przeciążone – ponawiam za ${s} s (próba ${attempt + 2}/3)…`);
            await new Promise((r) => setTimeout(r, 1000));
          }
          setBusy('AI analizuje Twoje materiały…');
        }
      }
      if (!res.analysis) throw new Error(res.error || 'Brak analizy');
      if (res.fallback?.skipped > 0) actions.notify(`Gemini przeciążony – analizę przygotował model zapasowy (${res.fallback.provider}) bez ${res.fallback.skipped} załącznika(-ów)`, 'warn');
      if (profile) res.analysis.profileUsed = matched.ticker || matched.name;
      // Same zapowiedzi / cele zarządu bez wyników – dołączenie do najnowszej analizy spółki zamiast nowego okresu
      const target = isGuidanceOnly(res.analysis) ? latestResultsEntry(companyKey(res.analysis)) : null;
      if (target) {
        attachGuidance(target.key, res.analysis);
        setList(readEarnings());
        setCompany(companyKey(target.analysis));
        setOpenKey(target.key);
        setToggled({});
        setText('');
        setFiles([]);
        actions.notify(`Zapowiedzi zarządu dołączone do analizy ${target.analysis.company} ${target.analysis.quarter} – bez liczb nie tworzą nowego okresu`, 'success');
        return;
      }
      const entry = saveEarnings(res);
      setList(readEarnings());
      setHist(readHistory());
      setCompany(companyKey(entry.analysis));
      setOpenKey(entry.key);
      setToggled({});
      setText('');
      setFiles([]);
      actions.notify(`Zapisano: ${entry.analysis.company} ${entry.analysis.quarter} – historia spółki zaktualizowana`, 'success');
      // Spółka rozpoznana dopiero z materiałów, a w Ustawieniach jest jej profil → omówienie przez pryzmat profilu i tezy
      if (!profile && profileFor(entry.analysis)) interpret(entry, readHistory());
    } catch (err) {
      actions.notify(`Analityk wyników: ${err.message}`, 'warn');
    } finally {
      finishTask();
      setBusy('');
    }
  };

  // Interpretacja AI zapisanej analizy (także danych startowych): liczby + historia spółki + profil z Ustawień
  const [interpreting, setInterpreting] = useState('');
  const interpret = async (entry, histNow = hist) => {
    if (interpreting) return;
    const a = entry.analysis;
    const h = histNow[companyKey(a)];
    const prof = profileFor(a);
    const history = h ? companyPeriods(h).map(({ quarter, revenue, netIncome, ebitda }) => ({ quarter, revenue, netIncome, ebitda })) : [];
    setInterpreting(entry.key);
    try {
      const res = await requestEarningsInterpretation({ analysis: a, history, profile: profileContext(prof), memory: analysisMemory(companyKey(a), { skipKey: entry.key, beforeQuarter: a.quarter }) });
      if (!res.interpretation) throw new Error(res.error || 'Brak interpretacji');
      setInterpretation(entry.key, res.interpretation, { profileUsed: prof ? prof.ticker || prof.name : '' });
      setList(readEarnings());
    } catch (err) {
      actions.notify(`Interpretacja AI: ${err.message}`, 'warn');
    } finally {
      setInterpreting('');
    }
  };

  const sel = companies.find((c) => c.key === company) || null;
  const entries = list.filter((e) => companyKey(e.analysis) === company).sort((x, y) => periodOrder(y.analysis.quarter) - periodOrder(x.analysis.quarter));
  const open = entries.find((e) => e.key === openKey) || entries[0] || null;
  const removeEntry = (key) => {
    deleteEarnings(key);
    setList(readEarnings());
  };
  const removeCompany = () => {
    if (!sel || !window.confirm(`Usunąć całą historię spółki ${sel.company} (${sel.count} okresów) i jej analizy?`)) return;
    for (const e of entries) deleteEarnings(e.key);
    deleteCompanyHistory(sel.key);
    const h = readHistory();
    setHist(h);
    setList(readEarnings());
    setCompany(Object.keys(h)[0] || null);
  };

  return (
    // Domyślnie zwinięty przy każdym wejściu (bez zapamiętywania rozwinięcia)
    <Card
      collapsible
      defaultOpen={false}
      icon={Sparkles}
      title={
        <>
          Analityk wyników spółek
        </>
      }
      subtitle="Wklej wyniki, zrzut lub raport PDF – kluczowe wskaźniki branży i własna historia spółek"
      summary={companies.length ? `${companies.length} spółek · ${companies.reduce((n, c) => n + c.count, 0)} okresów` : undefined}
    >
      <form onSubmit={run} className="space-y-2" aria-label="Nowa analiza wyników">
        <input value={query} onChange={(e) => setQuery(e.target.value)} list="earnings-tickers" maxLength={80} placeholder="Spółka / ticker (opcjonalnie), np. DIG, PKO, KTY" aria-label="Ticker lub nazwa spółki" className={inputCls} />
        <datalist id="earnings-tickers">
          {[...new Set([...companies.map((c) => c.ticker || c.company), ...tickers])].filter(Boolean).map((t) => (
            <option key={t} value={t} />
          ))}
        </datalist>
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} maxLength={MAX_TEXT} placeholder="Wklej komunikat / tabelę z wynikami (możesz dopisać konsensus, np. „konsensus zysku netto 120 mln”)" aria-label="Wklejone wyniki" className={`${inputCls} h-auto py-2`} />
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <input ref={fileRef} type="file" multiple accept="image/*,application/pdf,.pdf,.txt,.csv,.tsv,.md,.json,.html,.htm,.xml,text/*" className="hidden" onChange={addFiles} aria-label="Pliki z wynikami" />
          <button type="button" onClick={() => fileRef.current?.click()} disabled={!!shownBusy} className="inline-flex h-8 items-center gap-1.5 rounded-full border border-stone-200 px-3 font-semibold text-stone-700 hover:bg-stone-50 disabled:opacity-50 dark:border-white/10 dark:text-stone-200 dark:hover:bg-white/5">
            <Paperclip size={14} /> Dodaj pliki (PDF, zrzuty, tekst)
          </button>
          {files.map((f) => (
            <span key={f.id} className="inline-flex max-w-full items-center gap-1 rounded-full bg-blue-50 px-2.5 py-1 text-blue-800 dark:bg-blue-500/10 dark:text-blue-200">
              {f.kind === 'image' ? <ImageIcon size={12} /> : <FileText size={12} />}
              <span className="max-w-[10rem] truncate">{f.name}</span>
              <span className="text-blue-500/80">· {f.note || kb(f.size)}</span>
              <button type="button" onClick={() => setFiles((all) => all.filter((x) => x.id !== f.id))} aria-label={`Usuń plik ${f.name}`}>
                <X size={12} />
              </button>
            </span>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <button type="submit" disabled={!!shownBusy || (!text.trim() && !files.length)} className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50 dark:bg-blue-500 dark:text-neutral-950">
            {shownBusy ? <Loader2 size={16} className="animate-spin" /> : <Sparkles size={16} />} Analizuj i zapisz
          </button>
          {shownBusy && (
            <span className="text-xs text-violet-600 dark:text-violet-300" aria-live="polite">
              {shownBusy}
              <span className="block text-[10px] text-stone-400">możesz przejść do innej zakładki – zapis i komunikat przyjdą same</span>
            </span>
          )}
        </div>
        {matched && (
          <p className="inline-flex items-center gap-1 rounded-full bg-violet-50 px-2.5 py-1 text-[11px] text-violet-800 dark:bg-violet-500/10 dark:text-violet-200" aria-label="Profil spółki w kontekście">
            Profil spółki {matched.ticker || matched.name} z Ustawień zostanie użyty jako kontekst
          </p>
        )}
        <p className="text-[11px] text-stone-500 dark:text-stone-400">Analityk korzysta wyłącznie z Twoich materiałów (bez wyszukiwania w internecie). Z raportów PDF do AI trafia tylko esencja finansowa (sprawozdania, wybrane dane, komentarz zarządu) – wyciągnięta w przeglądarce.</p>
      </form>

      {seeds.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {seeds.map((sd) => (
            <button key={sd.key} type="button" onClick={() => loadSeed(sd.key)} className="inline-flex items-center gap-1 rounded-full border border-dashed border-violet-300 px-3 py-1 text-xs font-semibold text-violet-700 hover:bg-violet-50 dark:border-violet-400/40 dark:text-violet-300 dark:hover:bg-violet-500/10">
              + Dodaj dane startowe {sd.label}
            </button>
          ))}
        </div>
      )}
      {companies.length > 0 && (
        <div className="mt-4">
          <div className="mb-1.5 text-[11px] font-semibold tracking-wide text-stone-500 uppercase dark:text-stone-400">Moje spółki</div>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Moje spółki">
            {companies.map((c) => (
              <button key={c.key} type="button" onClick={() => setCompany(c.key)} aria-pressed={c.key === company} className={`inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold ${c.key === company ? 'border-blue-600 bg-blue-600 text-white dark:border-blue-500 dark:bg-blue-500 dark:text-neutral-950' : 'border-stone-200 text-stone-700 hover:bg-stone-50 dark:border-white/10 dark:text-stone-200 dark:hover:bg-white/5'}`}>
                {c.ticker || c.company}
                <span className={`rounded-full px-1.5 text-[10px] ${c.key === company ? 'bg-white/25' : 'bg-stone-100 dark:bg-white/10'}`}>{c.count}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {sel && <CompanyHistory company={sel} profile={profileFor({ ticker: sel.ticker, company: sel.company })} />}

      {sel && entries.length > 0 && (
        // Najświeższy okres (albo właśnie otwarty) rozwinięty na górze; starsze – kompaktowe, zwinięte paski
        <div className="mt-4 space-y-1.5" role="list" aria-label="Analizy spółki">
          {entries.map((e) => {
            const isOpen = toggled[e.key] ?? e.key === open?.key;
            const a = e.analysis;
            return (
              <div key={e.key} role="listitem">
                <div className={`flex items-center gap-1 rounded-xl border pr-1 ${isOpen ? 'border-violet-300 bg-violet-50/60 dark:border-violet-400/30 dark:bg-violet-500/[0.06]' : 'border-stone-200 hover:bg-stone-50 dark:border-white/10 dark:hover:bg-white/[0.03]'}`}>
                  <button type="button" onClick={() => setToggled((t) => ({ ...t, [e.key]: !isOpen }))} aria-expanded={isOpen} className="flex min-w-0 flex-1 items-center gap-2 px-2.5 py-2 text-left" aria-label={`${isOpen ? 'Zwiń' : 'Rozwiń'} analizę ${a.company} ${a.quarter}`}>
                    <span className="shrink-0 text-xs font-semibold tabular">{a.quarter}</span>
                    <Verdict v={overallVerdict(a).verdict} />
                    {!isOpen && <span className="min-w-0 flex-1 truncate text-xs text-stone-500 dark:text-stone-400">{a.tldr || a.headline}</span>}
                    <ChevronDown size={14} className={`ml-auto shrink-0 text-stone-400 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
                  </button>
                  <button type="button" onClick={() => removeEntry(e.key)} className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-stone-400 hover:text-red-600" aria-label={`Usuń analizę ${a.company} ${a.quarter}`}>
                    <X size={12} />
                  </button>
                </div>
                {isOpen && <Analysis entry={e} onInterpret={() => interpret(e)} interpreting={interpreting === e.key} profile={profileFor(a)} />}
              </div>
            );
          })}
        </div>
      )}
      {sel && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-stone-400">
          <span>Historia liczb spółki jest zapisywana bezterminowo (Twoje konto); pełne analizy – {Math.round(RETENTION_DAYS / 30)} mies. Ponowna analiza tego samego okresu nadpisuje wpis.</span>
          <button type="button" onClick={removeCompany} className="inline-flex items-center gap-1 font-semibold text-stone-500 hover:text-red-600 dark:text-stone-400">
            <Trash2 size={12} /> Usuń historię spółki
          </button>
        </div>
      )}
    </Card>
  );
}

// Historia spółki: wyniki kwartalne (przychody, zysk netto, EBITDA) i wybrany wskaźnik branżowy w czasie
// Etykieta tego samego okresu rok wcześniej (także rok obrotowy „Q1 2025/26” → „Q1 2024/25”)
const prevYearOf = (q) => String(q).replace(/((?:19|20)\d{2})(?:\/(\d{2}))?$/, (_, y, f) => `${Number(y) - 1}${f ? `/${String((Number(f) + 99) % 100).padStart(2, '0')}` : ''}`);

function CompanyHistory({ company, profile }) {
  const { isDark } = useApp();
  const chrome = chartChrome(isDark);
  const c = (i) => seriesColor(i, isDark);
  const periods = companyPeriods(company);
  const has = (f) => periods.some((p) => p[f] !== null && p[f] !== undefined);
  const metricNames = useMemo(() => {
    const count = {};
    for (const p of periods) for (const n of Object.keys(p.metrics || {})) count[n] = (count[n] || 0) + 1;
    return Object.entries(count)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'pl'))
      .map(([n]) => n);
  }, [periods]);
  // KPI z profilu: oznaczone ★ w liście i dodatkowo jako małe wykresy pod pełnym widokiem – nic nie jest pomijane
  const kpis = useMemo(() => profileKpis(profile, metricNames).slice(0, 6), [profile, metricNames]);
  const [metric, setMetric] = useState(null);
  const m = metric && metricNames.includes(metric) ? metric : metricNames[0];
  const mData = periods.filter((p) => p.metrics?.[m]).map((p) => ({ quarter: p.quarter, value: p.metrics[m].value }));
  const mUnit = periods.find((p) => p.metrics?.[m])?.metrics[m].unit || '';
  const lowerBetter = periods.find((p) => p.metrics?.[m])?.metrics[m].lowerIsBetter;
  const right = has('revenue') && (has('netIncome') || has('ebitda'));
  return (
    <section className="mt-4 space-y-3" aria-label={`Historia ${company.company}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-base font-semibold">
          {company.company} {company.ticker && <span className="text-stone-400">({company.ticker})</span>}
        </h3>
        <span className="text-xs text-stone-500 dark:text-stone-400">
          {profile?.industry || company.industry ? `${profile?.industry || company.industry} · ` : ''}
          {periods.length} {periods.length === 1 ? 'okres' : 'okresów'} w historii{company.unit ? ` · ${company.unit}` : ''}
        </span>
      </div>
      {profile && (
        <p className="-mt-1 text-[11px] text-blue-700/80 dark:text-blue-300/80">
          Profil {profile.ticker || profile.name}: wszystkie wyniki poniżej, Twoje KPI oznaczone ★
          {kpis.length ? ` (${kpis.join(', ')}) i zebrane na dole` : ' – dodaj KPI w Ustawieniach → Profile spółek'}
        </p>
      )}
      {(has('revenue') || has('netIncome') || has('ebitda')) && (
        <div>
          <div className="mb-1 text-[11px] font-semibold tracking-wide text-stone-500 uppercase dark:text-stone-400">Wyniki kwartalne</div>
          <div className="h-56" aria-label="Wykres historii wyników">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={periods} margin={{ top: 6, right: 6, bottom: 0, left: 0 }}>
                <CartesianGrid stroke={chrome.grid} strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="quarter" tick={{ fill: chrome.muted, fontSize: 11 }} axisLine={{ stroke: chrome.axis }} tickLine={false} minTickGap={8} />
                <YAxis yAxisId="l" tick={{ fill: chrome.muted, fontSize: 11 }} axisLine={false} tickLine={false} width={48} tickFormatter={(v) => nf(v, 0)} />
                {right && <YAxis yAxisId="r" orientation="right" tick={{ fill: chrome.muted, fontSize: 11 }} axisLine={false} tickLine={false} width={44} tickFormatter={(v) => nf(v, 0)} />}
                <Tooltip content={<ChartTooltip formatter={(v) => nf(v)} />} />
                {has('revenue') && <Bar yAxisId="l" dataKey="revenue" name="Przychody" fill={c(0)} radius={[4, 4, 0, 0]} maxBarSize={34} />}
                {has('netIncome') && <Line yAxisId={right ? 'r' : 'l'} dataKey="netIncome" name="Zysk netto" stroke={c(1)} strokeWidth={2} dot={{ r: 3 }} connectNulls />}
                {has('ebitda') && <Line yAxisId={right ? 'r' : 'l'} dataKey="ebitda" name="EBITDA" stroke={c(2)} strokeWidth={2} strokeDasharray="4 3" dot={{ r: 3 }} connectNulls />}
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <Legend
            items={[
              ...(has('revenue') ? [{ key: 'rev', label: 'Przychody', color: c(0), bar: true }] : []),
              ...(has('netIncome') ? [{ key: 'net', label: `Zysk netto${right ? ' (oś prawa)' : ''}`, color: c(1) }] : []),
              ...(has('ebitda') ? [{ key: 'ebitda', label: `EBITDA${right ? ' (oś prawa)' : ''}`, color: c(2), dashed: true }] : []),
            ]}
          />
        </div>
      )}
      {metricNames.length > 0 && (
        <div>
          <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-semibold tracking-wide text-stone-500 uppercase dark:text-stone-400">Wskaźnik branżowy w czasie</span>
            <select value={m} onChange={(e) => setMetric(e.target.value)} aria-label="Wybór wskaźnika" className="h-8 max-w-[14rem] rounded-lg border border-stone-200 bg-white px-2 text-xs dark:border-white/10 dark:bg-neutral-800">
              {metricNames.map((n) => (
                <option key={n} value={n}>
                  {kpis.includes(n) ? `★ ${n}` : n}
                </option>
              ))}
            </select>
          </div>
          <div className="h-44" aria-label="Wykres wskaźnika">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={mData} margin={{ top: 6, right: 6, bottom: 0, left: 0 }}>
                <CartesianGrid stroke={chrome.grid} strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="quarter" tick={{ fill: chrome.muted, fontSize: 11 }} axisLine={{ stroke: chrome.axis }} tickLine={false} />
                <YAxis tick={{ fill: chrome.muted, fontSize: 11 }} axisLine={false} tickLine={false} width={48} tickFormatter={(v) => nf(v, 1)} />
                <Tooltip content={<ChartTooltip formatter={(v) => `${nf(v)}${mUnit ? ` ${mUnit}` : ''}`} />} />
                <Bar dataKey="value" name={m} radius={[4, 4, 0, 0]} maxBarSize={34}>
                  {mData.map((d, i) => (
                    <Cell key={d.quarter} fill={i === mData.length - 1 ? c(3) : c(4)} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
          <p className="text-[11px] text-stone-500 dark:text-stone-400">
            {m}
            {mUnit ? ` (${mUnit})` : ''} – {mData.length} {mData.length === 1 ? 'okres' : 'okresów'}
            {lowerBetter ? ' · niższa wartość = lepiej' : ''}
            {mData.length < 2 ? ' · wgrywaj kolejne raporty, aby zobaczyć trend' : ''}
          </p>
        </div>
      )}
      {kpis.length > 0 && (
        <div>
          <div className="mb-1 text-[11px] font-semibold tracking-wide text-stone-500 uppercase dark:text-stone-400">Twoje KPI z profilu (dodatkowo)</div>
          <div className="grid grid-cols-2 gap-2" aria-label="Wykresy KPI z profilu">
            {kpis.map((n, i) => (
              <KpiChart key={n} name={n} periods={periods} color={c(i % 5)} chrome={chrome} />
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

// Synteza analizy do schowka: ocena, TL;DR, nagłówek, wniosek, najważniejsze punkty, ryzyka i perspektywy
function synthesisText(a) {
  const it = a.interpretation || {};
  const v = overallVerdict(a).verdict;
  return [
    `${a.company || ''} ${a.quarter || ''} – ocena: ${String(v || 'unknown').toUpperCase()}`.trim(),
    a.tldr ? `TL;DR: ${a.tldr}` : '',
    a.headline && a.headline !== a.tldr ? a.headline : '',
    it.takeaway ? `Wniosek: ${it.takeaway}` : '',
    ...(a.highlights || []).slice(0, 5).map((x) => `• ${x}`),
    ...(a.risks || []).slice(0, 3).map((x) => `Ryzyko: ${x}`),
    it.continuity ? `Na tle poprzednich kwartałów: ${it.continuity}` : '',
    a.outlook ? `Perspektywy: ${a.outlook}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function CopySynthesis({ a }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    const text = synthesisText(a);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const el = document.createElement('textarea');
      el.value = text;
      el.setAttribute('readonly', '');
      el.style.position = 'fixed';
      el.style.opacity = '0';
      document.body.appendChild(el);
      el.select();
      try {
        document.execCommand('copy');
      } catch {
        // brak schowka
      }
      el.remove();
    }
    setDone(true);
    setTimeout(() => setDone(false), 1600);
  };
  return (
    <button type="button" onClick={copy} className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-violet-500 hover:bg-violet-100 hover:text-violet-700 dark:text-violet-300 dark:hover:bg-violet-500/15" aria-label={done ? 'Skopiowano syntezę' : 'Kopiuj syntezę analizy'} title={done ? 'Skopiowano' : 'Kopiuj syntezę'}>
      {done ? <Check size={14} /> : <Copy size={14} />}
    </button>
  );
}

function Analysis({ entry, onInterpret, interpreting, profile }) {
  const a0 = entry.analysis;
  const profileName = profile ? profile.ticker || profile.name : '';
  // Wskaźniki z profilu (KPI / wymienione w opisie i notatkach) – tylko oznaczone ★; tabela pokazuje wszystkie w kolejności analizy
  const kpis = profileKpis(profile, a0.metrics.map((m) => m.name));
  const a = a0;
  const it = a.interpretation;
  const hasCons = a.metrics.some((m) => m.consensus !== null && m.consensus !== undefined);
  const hasPrev = a.metrics.some((m) => m.previous !== null && m.previous !== undefined);
  const refCol = hasCons ? 'consensus' : hasPrev ? 'previous' : null;
  // Wiersze bez konsensusu oceniane r/r (gdy znany rok wcześniej) – oznaczone „r/r” w kolumnie odniesienia
  const mixedRef = hasCons && a.metrics.some((m) => metricRef(m).kind === 'previous');
  return (
    <article className="mt-1.5 space-y-3 rounded-xl border border-stone-200 p-3 dark:border-white/10" aria-label={`Analiza ${a.company} ${a.quarter}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h4 className="text-sm font-semibold">
            {a.quarter}
            {a.periodEnd ? <span className="font-normal text-stone-400"> · do {formatDate(a.periodEnd)}</span> : ''}
          </h4>
          <p className="text-sm text-stone-600 dark:text-stone-300">{a.headline}</p>
        </div>
        <span className="flex flex-col items-end gap-0.5">
          <span className="flex items-center gap-1">
            {!a.tldr && <CopySynthesis a={a} />}
            <Verdict v={overallVerdict(a).verdict} big />
          </span>
          {overallVerdict(a).derived && <span className="text-[10px] text-stone-400" title="Bez konsensusu – ocena z przewagi lepszych / gorszych wskaźników względem roku wcześniej">ocena r/r ze wskaźników</span>}
        </span>
      </div>
      {a.tldr && (
        // TL;DR tuż pod oceną – jedno pogrubione zdanie; ikona kopiuje syntezę analizy do schowka
        <div className="flex items-start gap-1.5 rounded-lg border-l-4 border-violet-500 bg-violet-50 py-2 pr-1.5 pl-3 dark:bg-violet-500/10" aria-label="TL;DR">
          <p className="min-w-0 flex-1 text-sm font-semibold text-violet-950 dark:text-violet-100">
            <span className="mr-1.5 text-[10px] font-bold tracking-wider text-violet-600 uppercase dark:text-violet-300">TL;DR</span>
            {a.tldr}
          </p>
          <CopySynthesis a={a} />
        </div>
      )}
      {isAnnualPeriod(a.quarter) && (
        <p className="rounded-lg bg-stone-50 px-2.5 py-1.5 text-[11px] text-stone-600 dark:bg-white/[0.04] dark:text-stone-300">
          {/^(FY|ROK)/i.test(a.quarter) ? 'FY = rok finansowy (cały rok obrotowy, np. u Synektika 1.10–30.09). Wartości roczne; w historii i na wykresach IV kwartał jest wyliczany jako rok − (Q1 + Q2 + Q3), gdy te kwartały są zapisane.' : 'H1 / H2 = półrocze – wartości za pół roku (poza wykresami kwartalnymi).'}
        </p>
      )}

      {a.guidance?.length > 0 && (
        <section className="rounded-lg border border-violet-200/70 bg-violet-50/50 p-2.5 text-[13px] dark:border-violet-400/20 dark:bg-violet-500/[0.06]" aria-label="Zapowiedzi zarządu">
          <div className="text-[11px] font-semibold tracking-wide text-violet-700 uppercase dark:text-violet-300">Zapowiedzi zarządu</div>
          {[...a.guidance].reverse().map((g) => (
            <div key={g.at} className="mt-1">
              {g.title && <p className="font-medium">{g.title}</p>}
              {g.points?.length > 0 && (
                <ul className="mt-0.5 list-disc space-y-0.5 pl-4">
                  {g.points.map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                </ul>
              )}
              <p className="mt-0.5 text-[10px] text-stone-400">Dodano {new Date(g.at).toLocaleDateString('pl-PL')} · AI sprawdzi ich realizację w kolejnych kwartałach</p>
            </div>
          ))}
        </section>
      )}
      {a.metrics.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-stone-200 dark:border-white/10">
          <table className="w-full text-[13px] tabular" aria-label="Wskaźniki vs konsensus">
            <thead>
              <tr className="bg-stone-50 text-left text-[11px] text-stone-500 dark:bg-white/[0.03] dark:text-stone-400">
                <th className="px-2.5 py-2 font-medium">Wskaźnik</th>
                <th className="px-2 py-2 text-right font-medium">Wynik</th>
                {refCol && <th className="px-2 py-2 text-right font-medium">{refCol === 'consensus' ? (mixedRef ? 'Kons. / r/r' : 'Konsensus') : 'Rok wcześniej'}</th>}
                <th className="px-2 py-2 text-right font-medium">Ocena</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100 dark:divide-white/5">
              {a.metrics.map((m0) => {
                const r = metricRef(m0);
                const m = { ...m0, verdict: r.verdict };
                const ref = refCol ? r.ref : null;
                const s = surprise(m.actual, ref ?? null);
                return (
                  <tr key={m.name}>
                    <td className="px-2.5 py-1.5 break-words">
                      {kpis.includes(m.name) && (
                        <span className="mr-0.5 text-blue-600 dark:text-blue-400" title="Wskaźnik z Twojego profilu spółki">
                          ★
                        </span>
                      )}
                      {m.name}
                      {m.unit && <span className="block text-[10px] text-stone-400">{m.unit}</span>}
                    </td>
                    <td className="px-2 py-1.5 text-right font-medium">{nf(m.actual)}</td>
                    {refCol && (
                      <td className="px-2 py-1.5 text-right text-stone-500 dark:text-stone-400">
                        {nf(ref)}
                        {mixedRef && r.kind === 'previous' && <span className="block text-[10px] text-stone-400">rok wcz.</span>}
                      </td>
                    )}
                    {/* Kolor odchylenia wg oceny (np. wyższe koszty = MISS), nie wg znaku */}
                    <td className="px-2 py-1.5 text-right">
                      <Verdict v={m.verdict} />
                      <span className={`mt-0.5 block text-[11px] ${m.verdict === 'beat' ? 'text-emerald-700 dark:text-emerald-400' : m.verdict === 'miss' ? 'text-red-600 dark:text-red-400' : 'text-stone-500 dark:text-stone-400'}`}>{m.unit === '%' && ref !== null && ref !== undefined && m.actual !== null ? `${m.actual - ref >= 0 ? '+' : ''}${nf(m.actual - ref, 1)} p.p.${mixedRef && r.kind === 'previous' ? ' r/r' : ''}` : s === null ? '' : `${s >= 0 ? '+' : ''}${nf(s, 1)}%${mixedRef && r.kind === 'previous' ? ' r/r' : ''}`}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Interpretation it={it} onInterpret={onInterpret} busy={interpreting} profileName={profileName} profileUsed={a.profileUsed} />

      {(a.highlights.length > 0 || a.risks.length > 0 || a.outlook) && (
        <div className="grid gap-3 sm:grid-cols-2">
          {a.highlights.length > 0 && (
            <div className="rounded-xl bg-emerald-50/60 p-3 text-[13px] dark:bg-emerald-500/[0.06]">
              <div className="mb-1 text-[11px] font-bold tracking-wide text-emerald-800 uppercase dark:text-emerald-300">Najważniejsze</div>
              <ul className="list-disc space-y-0.5 pl-4">
                {a.highlights.map((h) => (
                  <li key={h}>{h}</li>
                ))}
              </ul>
            </div>
          )}
          {(a.risks.length > 0 || a.outlook) && (
            <div className="rounded-xl bg-amber-50/60 p-3 text-[13px] dark:bg-amber-500/[0.06]">
              {a.risks.length > 0 && (
                <>
                  <div className="mb-1 text-[11px] font-bold tracking-wide text-amber-800 uppercase dark:text-amber-300">Ryzyka</div>
                  <ul className="list-disc space-y-0.5 pl-4">
                    {a.risks.map((h) => (
                      <li key={h}>{h}</li>
                    ))}
                  </ul>
                </>
              )}
              {a.outlook && (
                <p className={a.risks.length ? 'mt-2' : ''}>
                  <strong>Perspektywy:</strong> {a.outlook}
                </p>
              )}
            </div>
          )}
        </div>
      )}
      <p className="text-[11px] text-stone-500 dark:text-stone-400">
        {refCol === 'consensus' ? (mixedRef ? 'Ocena względem konsensusu; pozycje bez konsensusu – względem tego samego okresu rok wcześniej (r/r)' : 'Ocena względem podanego konsensusu') : refCol === 'previous' ? 'Ocena względem tego samego okresu rok wcześniej' : 'Brak punktu odniesienia – dopisz konsensus albo wgraj raport z danymi porównawczymi'}. Na podstawie Twoich materiałów – AI może się mylić.{/^(groq|mistral|openrouter)\//.test(entry.model || '') ? ` Przygotował model zapasowy (${entry.model.split('/')[0]}, Gemini był przeciążony) – sprawdź kluczowe liczby.` : ''} Zapisano {new Date(entry.at).toLocaleString('pl-PL')}.
      </p>
    </article>
  );
}

// Omówienie wyników jak w komentarzu analityka: narracja, czynniki, jakość wyniku, wniosek dla inwestora
const THESIS = {
  confirms: { label: 'Wspiera tezę', cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300' },
  mixed: { label: 'Częściowo', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300' },
  weakens: { label: 'Podważa tezę', cls: 'bg-red-100 text-red-800 dark:bg-red-500/15 dark:text-red-300' },
};
function Interpretation({ it, onInterpret, busy, profileName, profileUsed }) {
  const btn = (label) => (
    <button type="button" onClick={onInterpret} disabled={busy} className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-white px-2.5 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-60 dark:border-blue-400/30 dark:bg-transparent dark:text-blue-300 dark:hover:bg-blue-500/10">
      {busy ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
      {busy ? 'AI interpretuje…' : label}
    </button>
  );
  if (!it) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-blue-200 p-3 text-[13px] text-stone-600 dark:border-blue-400/25 dark:text-stone-300">
        <span>{profileName ? `Omówienie przez pryzmat Twojego profilu ${profileName}: teza vs wyniki, co napędziło wynik, jakość zysku.` : 'Szersze omówienie: co napędziło wynik, jakość zysku i wniosek dla inwestora. Dodaj profil spółki w Ustawieniach, aby AI oceniało wyniki względem Twojej tezy.'}</span>
        {btn('Interpretuj wyniki (AI)')}
      </div>
    );
  }
  return (
    <section aria-label="Interpretacja AI" className="space-y-2.5 rounded-xl bg-blue-50/60 p-3 text-[13px] leading-relaxed dark:bg-blue-500/[0.06]">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11px] font-bold tracking-wide text-blue-800 uppercase dark:text-blue-300">
          <Sparkles size={13} /> Interpretacja AI
        </div>
        {btn('Odśwież')}
      </div>
      {profileUsed ? (
        <p className="text-[11px] text-blue-700/80 dark:text-blue-300/80">Na podstawie Twojego profilu spółki {profileUsed} (Ustawienia)</p>
      ) : (
        profileName && <p className="text-[11px] text-amber-700 dark:text-amber-300">Omówienie powstało bez Twojego profilu {profileName} – „Odśwież”, aby je uwzględnić.</p>
      )}
      {it.thesis && (
        <div className="rounded-lg border border-blue-200/70 bg-white/70 p-2.5 dark:border-blue-400/20 dark:bg-white/5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-semibold text-stone-600 dark:text-stone-300">Twoja teza vs wyniki</span>
            {THESIS[it.thesis.status] && <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold tracking-wide uppercase ${THESIS[it.thesis.status].cls}`}>{THESIS[it.thesis.status].label}</span>}
          </div>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {it.thesis.points.map((d) => (
              <li key={d}>{d}</li>
            ))}
          </ul>
        </div>
      )}
      {it.summary && <p>{it.summary}</p>}
      {it.continuity && (
        <div className="rounded-lg border border-violet-200/70 bg-white/70 p-2.5 dark:border-violet-400/20 dark:bg-white/5">
          <div className="flex items-center gap-1 text-[11px] font-semibold text-violet-700 dark:text-violet-300">
            <History size={12} /> Na tle poprzednich kwartałów · realizacja zapowiedzi zarządu
          </div>
          <p className="mt-0.5">{it.continuity}</p>
        </div>
      )}
      {it.drivers?.length > 0 && (
        <div>
          <div className="text-[11px] font-semibold text-stone-500 dark:text-stone-400">Co napędziło wynik</div>
          <ul className="mt-0.5 list-disc space-y-0.5 pl-4">
            {it.drivers.map((d) => (
              <li key={d}>{d}</li>
            ))}
          </ul>
        </div>
      )}
      {it.quality && (
        <div>
          <div className="text-[11px] font-semibold text-stone-500 dark:text-stone-400">Jakość wyniku</div>
          <p>{it.quality}</p>
        </div>
      )}
      {it.takeaway && (
        <p className="rounded-lg bg-white/70 px-2.5 py-2 dark:bg-white/5">
          <strong>Wniosek dla inwestora:</strong> {it.takeaway}
        </p>
      )}
    </section>
  );
}

// Mały wykres jednego KPI z profilu: ostatnia wartość, zmiana r/r (p.p. dla %), słupki w czasie
function KpiChart({ name, periods, color, chrome }) {
  const data = periods.filter((p) => p.metrics?.[name]).map((p) => ({ quarter: p.quarter, value: p.metrics[name].value }));
  const meta = periods.find((p) => p.metrics?.[name])?.metrics[name] || {};
  const last = data[data.length - 1];
  const prev = last ? data.find((d) => d.quarter === prevYearOf(last.quarter)) : null;
  const pct = meta.unit === '%';
  const diff = last && prev && last.value !== null && prev.value !== null ? (pct ? last.value - prev.value : prev.value ? ((last.value - prev.value) / Math.abs(prev.value)) * 100 : null) : null;
  const good = diff === null ? null : meta.lowerIsBetter ? diff < 0 : diff > 0;
  return (
    <div className="min-w-0 rounded-xl border border-stone-200 p-2 dark:border-white/10" aria-label={`KPI ${name}`}>
      <div className="truncate text-[11px] font-semibold text-stone-600 dark:text-stone-300" title={name}>
        {name}
      </div>
      <div className="flex items-baseline justify-between gap-1">
        <span className="text-sm font-semibold tabular">
          {last ? nf(last.value, 1) : '—'}
          {meta.unit && meta.unit !== 'mln PLN' ? <span className="text-[10px] font-normal text-stone-400"> {meta.unit}</span> : null}
        </span>
        {diff !== null && (
          <span className={`text-[10px] font-semibold ${good ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`} title="Zmiana r/r">
            {diff >= 0 ? '+' : ''}
            {nf(diff, 1)}
            {pct ? ' p.p.' : '%'} r/r
          </span>
        )}
      </div>
      <div className="h-16">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 4, right: 0, bottom: 0, left: 0 }}>
            <XAxis dataKey="quarter" hide />
            <Tooltip content={<ChartTooltip formatter={(v) => `${nf(v)}${meta.unit ? ` ${meta.unit}` : ''}`} />} cursor={{ fill: chrome.grid }} />
            <Bar dataKey="value" name={name} fill={color} radius={[3, 3, 0, 0]} maxBarSize={18} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <div className="text-[10px] text-stone-400">
        {data.length ? `${data[0].quarter} – ${last.quarter}` : 'brak danych'}
      </div>
    </div>
  );
}
