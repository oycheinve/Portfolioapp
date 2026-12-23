import { useEffect, useState } from 'react';
import { Brain, Loader2, MessageCircleQuestion, Pencil, Sparkles, Trash2 } from 'lucide-react';
import { ownerApi, useOwner } from '../lib/owner.js';
import { notifyTask, trackTask } from '../lib/bgTasks.js';
import { Card } from '../components/ui.jsx';

export const INSIGHT_KEY = 'fintrack-coach-insight'; // komentarz do wykresów Jedzenia z ostatniego raportu (Budżet)
const KIND_LABEL = { lesson: 'Lekcja', profile: 'Profil Pamięci', report: 'Raport', insight: 'Wniosek', intervention: 'Interwencja', note: 'Notatka' };
const btn = 'inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold disabled:opacity-50';
const saveInsight = (report) => {
  try {
    if (report?.foodChartsInsight) localStorage.setItem(INSIGHT_KEY, JSON.stringify({ text: report.foodChartsInsight, at: report.createdAt || new Date().toISOString() }));
  } catch {
    // bez zapamiętania
  }
};

// Raport / pytanie do Trenera trwają po wyjściu z widoku (stan w module, nie w komponencie): po powrocie – „w toku”
// i wynik; gdy skończy się poza Trenerem – komunikat. Raport i tak zapisuje się na serwerze (owner_ai_memory).
let pendingJob = null; // { kind: 'report' | 'ask', promise }
let lastAnswer = '';
let viewers = 0;
function coachJob(kind, label, fn, doneText) {
  const finish = trackTask('coach', label);
  const promise = fn()
    .then((v) => {
      if (!viewers) notifyTask(doneText, 'success');
      return v;
    })
    .finally(() => {
      finish();
      if (pendingJob?.promise === promise) pendingJob = null;
    });
  pendingJob = { kind, promise };
  return promise;
}

function Bar({ value, max }) {
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-stone-100 dark:bg-white/10">
      <div className="h-full rounded-full bg-violet-500" style={{ width: `${Math.min(100, (value / Math.max(1, max)) * 100)}%` }} />
    </div>
  );
}
const Points = ({ title, items, tone }) =>
  items?.length ? (
    <div>
      <div className={`text-[11px] font-semibold tracking-wide uppercase ${tone}`}>{title}</div>
      <ul className="mt-1 space-y-1 text-sm">
        {items.map((t) => (
          <li key={t} className="flex gap-2">
            <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-current opacity-50" />
            <span>{t}</span>
          </li>
        ))}
      </ul>
    </div>
  ) : null;

// Trener (#/coach) – tylko właściciel: rozruch (obserwacja → nauka → aktywny), raport tygodnia w trybie delt,
// dopytanie o raport i panel „Co o mnie wiesz?” (edycja / usuwanie wniosków z owner_ai_memory)
export default function CoachView() {
  const { isOwner } = useOwner();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [memory, setMemory] = useState(null);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState(lastAnswer);
  const [edit, setEdit] = useState(null); // { id, content }

  const load = async () => {
    const r = await ownerApi('coach');
    if (r.status !== 200) throw new Error(r.body?.error || `HTTP ${r.status}`);
    setData(r.body);
    if (r.body.report) saveInsight(r.body.report);
    const m = await ownerApi('memory');
    if (m.status === 200) setMemory(m.body.memory);
  };
  useEffect(() => {
    if (!isOwner) return;
    // Przy otwarciu: krok rozruchu (serwer pilnuje 24 h i progu limitu AI), potem stan
    viewers += 1;
    ownerApi('coach-tick', { method: 'POST', body: {} })
      .then((r) => (r.body?.report || r.body?.latestReport) && saveInsight(r.body.report || r.body.latestReport))
      .catch(() => {})
      .finally(() => load().catch((e) => setError(e.message)));
    // Raport / pytanie rozpoczęte przed wyjściem z widoku – dołączenie do niego
    if (pendingJob) {
      const job = pendingJob;
      setBusy(job.kind);
      job.promise
        .then(() => (job.kind === 'ask' ? setAnswer(lastAnswer) : load()))
        .catch((e) => setError(e.message))
        .finally(() => setBusy(''));
    }
    return () => {
      viewers -= 1;
    };
  }, [isOwner]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!isOwner) return null;

  const run = async (label, fn) => {
    setBusy(label);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy('');
    }
  };
  const generate = () =>
    run('report', async () => {
      await coachJob(
        'report',
        'Raport Trenera',
        async () => {
          const r = await ownerApi('coach-report', { method: 'POST', body: {} });
          if (r.status !== 200) throw new Error(r.body?.error || `HTTP ${r.status}`);
          saveInsight(r.body.report);
        },
        '🧭 Raport tygodnia gotowy – Trener',
      );
      await load();
    });
  const ask = () =>
    run('ask', async () => {
      const q = question;
      await coachJob(
        'ask',
        'Odpowiedź Trenera',
        async () => {
          const r = await ownerApi('coach-ask', { method: 'POST', body: { question: q } });
          if (r.status !== 200) throw new Error(r.body?.error || `HTTP ${r.status}`);
          lastAnswer = r.body.answer;
        },
        '🧭 Trener odpowiedział na Twoje pytanie – Trener',
      );
      setAnswer(lastAnswer);
    });
  const saveEdit = () =>
    run('memory', async () => {
      const r = await ownerApi('memory', { method: 'PUT', body: edit });
      if (r.status !== 200) throw new Error(r.body?.error || `HTTP ${r.status}`);
      setEdit(null);
      await load();
    });
  const remove = (id) =>
    window.confirm('Usunąć ten wniosek z pamięci Trenera?') &&
    run('memory', async () => {
      await ownerApi('memory', { method: 'DELETE', query: `&id=${encodeURIComponent(id)}` });
      await load();
    });

  if (!data) {
    return error ? (
      <Card title="Osobisty Trener" subtitle="Konfiguracja bazy" icon={Brain}>
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">{error}</p>
        <button type="button" onClick={() => (setError(''), load().catch((e) => setError(e.message)))} className={`${btn} mt-3 border border-stone-200 dark:border-white/10`}>
          Spróbuj ponownie
        </button>
      </Card>
    ) : (
      <p className="flex items-center gap-2 p-4 text-sm text-stone-500">
        <Loader2 size={16} className="animate-spin" /> Trener zbiera dane…
      </p>
    );
  }
  const r = data.report;
  return (
    <div className="space-y-3">
      <Card title="Osobisty Trener" subtitle="Finanse i nawyki – na podstawie Twoich danych z Supabase" icon={Brain}>
        {data.setup?.length > 0 && <p className="mb-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">Do pełnego działania uruchom w Supabase: {data.setup.map((f) => `supabase/${f}`).join(', ')}. Obserwacja i tak trwa.</p>}
        {data.phase === 'none' && <p className="text-sm text-stone-600 dark:text-stone-300">{data.message}</p>}
        {data.phase === 'observing' && (
          <div className="space-y-2">
            <div className="flex justify-between text-sm">
              <span>Zbieranie danych bazowych</span>
              <span className="tabular font-semibold">dzień {Math.min(data.observationDay, data.observationDays)}/{data.observationDays}</span>
            </div>
            <Bar value={data.observationDay} max={data.observationDays} />
            <p className="text-[11px] text-stone-500 dark:text-stone-400">
              Cicha obserwacja bez AI. Potem 7 dni nauki (jedna mała paczka dziennie). Próbka: {data.sample.notes}/15 wydatków z notatkami, {data.sample.logSpanDays}/14 dni zadań{data.observationDay > data.observationDays && !data.sample.ok ? ' – obserwacja wydłuża się do zebrania próbki' : ''}.
            </p>
          </div>
        )}
        {data.phase === 'learning' && (
          <div className="space-y-2">
            <div className="flex justify-between text-sm">
              <span>Powolna nauka</span>
              <span className="tabular font-semibold">dzień {data.learningDay}/7</span>
            </div>
            <Bar value={data.learningDay} max={7} />
            <p className="text-[11px] text-stone-500 dark:text-stone-400">Najwyżej jedno lekkie zapytanie dziennie (przy otwarciu aplikacji). Wnioski – w „Co o mnie wiesz?”.</p>
          </div>
        )}
        {data.phase === 'active' && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-stone-600 dark:text-stone-300">Pełny tryb. Raport tygodnia generuje się sam w niedzielę wieczorem.</p>
            <button type="button" onClick={generate} disabled={!!busy} className={`${btn} bg-violet-600 text-white hover:bg-violet-700 dark:bg-violet-500 dark:text-neutral-950`}>
              {busy === 'report' ? <Loader2 size={15} className="animate-spin" /> : <Sparkles size={15} />} Generuj raport tygodnia
            </button>
          </div>
        )}
        {error && <p className="mt-2 text-xs text-red-600 dark:text-red-400">{error}</p>}
      </Card>

      {r && (
        <Card title="Raport tygodnia" subtitle={r.createdAt ? new Date(r.createdAt).toLocaleString('pl-PL') : ''} icon={Sparkles}>
          <div className="space-y-3">
            <Points title="Co poszło dobrze" items={r.wentWell} tone="text-emerald-700 dark:text-emerald-400" />
            <Points title="Gdzie uciekła kasa / dyscyplina" items={r.leaks} tone="text-red-600 dark:text-red-400" />
            <Points title="Korekty na kolejny tydzień" items={r.adjustments} tone="text-blue-700 dark:text-blue-400" />
            {r.challenge && <p className="rounded-lg border-l-4 border-violet-500 bg-violet-50 px-3 py-2 text-sm font-semibold dark:bg-violet-500/10">🎯 {r.challenge}</p>}
            {r.calendarTip && <p className="rounded-lg border-l-4 border-sky-500 bg-sky-50 px-3 py-2 text-sm dark:bg-sky-500/10">🗓️ {r.calendarTip}</p>}
          </div>
          <div className="mt-3 flex gap-2 border-t border-stone-100 pt-3 dark:border-white/5">
            <input value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={500} placeholder="Dopytaj o ten raport / strategię…" aria-label="Pytanie do Trenera" className="h-9 min-w-0 flex-1 rounded-lg border border-stone-200 bg-white px-2 text-sm dark:border-white/10 dark:bg-neutral-800" />
            <button type="button" onClick={ask} disabled={!question.trim() || !!busy} className={`${btn} border border-stone-200 dark:border-white/10`} aria-label="Wyślij pytanie">
              {busy === 'ask' ? <Loader2 size={15} className="animate-spin" /> : <MessageCircleQuestion size={15} />}
            </button>
          </div>
          {answer && <p className="mt-2 rounded-lg bg-stone-50 px-3 py-2 text-sm dark:bg-white/[0.04]">{answer}</p>}
        </Card>
      )}

      <Card collapsible defaultOpen={false} storageKey="fintrack-coach-memory" title="Co o mnie wiesz?" subtitle="Pamięć Trenera – edytuj lub usuń dowolny wniosek" icon={Brain} summary={`${(memory || []).length} wpisów`}>
        {!memory?.length && <p className="text-xs text-stone-500">Pamięć jest pusta – wypełni się w czasie nauki.</p>}
        <ul className="divide-y divide-stone-100 dark:divide-white/5">
          {(memory || []).map((m) => (
            <li key={m.id} className="py-2">
              <div className="flex items-center justify-between gap-2 text-[11px] text-stone-500">
                <span>
                  {KIND_LABEL[m.kind] || m.kind}
                  {m.topic ? ` · ${m.topic}` : ''} · {m.day}
                </span>
                <span className="flex gap-1">
                  <button type="button" onClick={() => setEdit({ id: m.id, content: m.content })} className="inline-flex h-7 w-7 items-center justify-center rounded text-stone-400 hover:text-blue-600" aria-label="Edytuj wniosek">
                    <Pencil size={13} />
                  </button>
                  <button type="button" onClick={() => remove(m.id)} className="inline-flex h-7 w-7 items-center justify-center rounded text-stone-400 hover:text-red-600" aria-label="Usuń wniosek">
                    <Trash2 size={13} />
                  </button>
                </span>
              </div>
              {edit?.id === m.id ? (
                <div className="mt-1 space-y-1">
                  <textarea rows={4} value={edit.content} onChange={(e) => setEdit({ ...edit, content: e.target.value })} maxLength={4000} aria-label="Treść wniosku" className="w-full rounded-lg border border-stone-200 bg-white px-2 py-1 text-sm dark:border-white/10 dark:bg-neutral-800" />
                  <div className="flex justify-end gap-2">
                    <button type="button" onClick={() => setEdit(null)} className="text-xs text-stone-500">
                      Anuluj
                    </button>
                    <button type="button" onClick={saveEdit} className="text-xs font-semibold text-blue-700 dark:text-blue-400">
                      Zapisz
                    </button>
                  </div>
                </div>
              ) : (
                <p className="mt-0.5 text-sm whitespace-pre-line">{m.content}</p>
              )}
            </li>
          ))}
        </ul>
      </Card>

      <Card collapsible defaultOpen={false} storageKey="fintrack-coach-pill" title="Co widzi Trener (liczby)" subtitle="Zanonimizowana pigułka danych – 0 tokenów" icon={Brain}>
        <pre className="max-h-80 overflow-auto rounded-lg bg-stone-50 p-2 text-[10px] leading-snug dark:bg-white/[0.04]">{JSON.stringify(data.pill, null, 1)}</pre>
      </Card>
    </div>
  );
}
