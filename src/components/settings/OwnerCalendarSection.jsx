import { useEffect, useRef, useState } from 'react';
import { CalendarDays, Loader2, RefreshCw } from 'lucide-react';
import { TASKS_RELOAD_EVENT, ownerApi } from '../../lib/owner.js';
import { Field, Input } from '../ui.jsx';

const area = 'w-full min-w-0 rounded-lg border border-stone-200 bg-white px-3 py-2 text-sm outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/30 dark:border-white/10 dark:bg-neutral-800';

const ago = (iso) => {
  if (!iso) return 'jeszcze nie';
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  return min < 1 ? 'przed chwilą' : min < 60 ? `${min} min temu` : min < 1440 ? `${Math.round(min / 60)} h temu` : new Date(iso).toLocaleDateString('pl-PL');
};

// Liczba podpiętych źródeł i wynik ostatniej synchronizacji (bez adresów), np. „źródła 2/2 OK”, „źródła 1/2 – błąd”
const sourcesText = (info) => {
  const s = info.stats?.sources;
  const total = info.sourceCount || s?.total || 0;
  if (!total) return '';
  if (!s || s.total !== total) return ` · źródła: ${total}`;
  return ` · źródła ${s.ok}/${s.total}${s.ok === s.total ? ' OK' : ' – błąd'}`;
};

// „Mój Profil i Strategia” → Kalendarz (iCal) – tylko właściciel (komponent renderowany wewnątrz OwnerProfileCard).
// Adres kalendarza jest wyłącznie w zmiennej serwera GOOGLE_CALENDAR_ICS_URL – tutaj tylko stan i kontekst parsera.
export default function OwnerCalendarSection() {
  const [info, setInfo] = useState(null);
  const [ctx, setCtx] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const timer = useRef(null);
  const load = () =>
    ownerApi('calendar').then((r) => {
      if (r.status !== 200) return setInfo({ error: r.body?.error || `Błąd ${r.status}` });
      setInfo(r.body);
      setCtx((c) => c || r.body.context);
    });
  useEffect(() => {
    load().catch(() => setInfo({ error: 'Brak połączenia z serwerem' }));
    return () => clearTimeout(timer.current);
  }, []);
  const change = (k, v) => {
    const next = { ...ctx, [k]: v };
    setCtx(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      ownerApi('calendar', { method: 'PUT', body: { context: next } }).then((r) => setMsg(r.status === 200 ? 'Zapisano' : r.body?.error || `Błąd ${r.status}`));
    }, 800);
  };
  const sync = async () => {
    setBusy(true);
    setMsg('');
    try {
      const r = await ownerApi('calendar-sync', { method: 'POST', body: { force: true } });
      const b = r.body || {};
      if (r.status !== 200) setMsg(b.error || `Błąd ${r.status}`);
      else if (!b.configured) setMsg('Brak GOOGLE_CALENDAR_ICS_URLS / GOOGLE_CALENDAR_ICS_URL na serwerze');
      else if (b.setup?.length) setMsg(`Uruchom supabase/${b.setup[0].split(' ')[0]} w Supabase`);
      else if (!b.ok) setMsg(`Nie udało się: ${b.error}`);
      else setMsg(`${b.partial ? `Częściowo (${b.sources?.ok}/${b.sources?.total})` : 'OK'} · ${b.events} wydarzeń · zadania: +${b.created || 0} / zmienione ${b.updated || 0} / usunięte ${b.removed || 0}`);
      if (b.tasksChanged) window.dispatchEvent(new CustomEvent(TASKS_RELOAD_EVENT));
      await load();
    } finally {
      setBusy(false);
    }
  };
  if (!info) return null;
  const status = info.error
    ? info.error
    : !info.configured
      ? 'Nieskonfigurowany – dodaj GOOGLE_CALENDAR_ICS_URLS (adresy po przecinku) albo GOOGLE_CALENDAR_ICS_URL w Vercelu (Settings → Environment Variables).'
      : info.setup?.length
        ? 'Uruchom supabase/owner_calendar.sql w Supabase (SQL Editor).'
        : `Synchronizacja: ${ago(info.syncedAt)} · ${info.events || 0} wydarzeń${sourcesText(info)}${(info.status === 'error' || info.status === 'partial') && info.error ? ` · ostatnio błąd: ${info.error}` : ''}`;
  return (
    <details className="group rounded-lg border border-stone-200 px-3 py-2 dark:border-white/10">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-semibold">
        <CalendarDays size={15} className="text-violet-600 dark:text-violet-400" />
        Kalendarz (iCal) dla Trenera
        <span className="ml-auto truncate text-[11px] font-normal text-stone-500 dark:text-stone-400">{info.configured ? (info.today ? `dziś: ${{ trip: 'wyjazd', deadline: 'termin', heavy: 'ciężki dzień', normal: 'zwykły dzień' }[info.today]}` : 'połączony') : 'wyłączony'}</span>
      </summary>
      <div className="mt-2 space-y-2">
        <p className="text-[11px] text-stone-500 dark:text-stone-400">{status}</p>
        {info.upcoming?.length > 0 && (
          <ul className="space-y-0.5 text-[11px] text-stone-600 dark:text-stone-300">
            {info.upcoming.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        )}
        <p className="text-[11px] text-stone-500 dark:text-stone-400">
          Prefiks w tytule wydarzenia: <b>„! ”</b> – zadanie dzienne, <b>„T: ”</b> – zadanie tygodniowe. Reszta wydarzeń to tylko kontekst obciążenia i wyjazdów.
        </p>
        {ctx && (
          <>
            <div className="grid gap-2 sm:grid-cols-2">
              <Field label="Miasto bazowe">
                <Input value={ctx.baseCity || ''} maxLength={60} onChange={(e) => change('baseCity', e.target.value)} aria-label="Miasto bazowe" />
              </Field>
              <Field label="Słowa nawyku nauki" hint="w nazwie zadania dziennego">
                <Input value={ctx.studyKeywords || ''} maxLength={400} onChange={(e) => change('studyKeywords', e.target.value)} aria-label="Słowa nawyku nauki" />
              </Field>
            </div>
            <Field label="Miejsca / wyjazdy w trybie luźnym" hint="jedno w linii: miejsce = opis">
              <textarea rows={2} maxLength={1500} value={ctx.relaxedPlaces || ''} onChange={(e) => change('relaxedPlaces', e.target.value)} aria-label="Miejsca w trybie luźnym" className={area} />
            </Field>
            <Field label="Słowa wysokiego obciążenia / deadlinów" hint="po przecinku">
              <Input value={ctx.heavyKeywords || ''} maxLength={800} onChange={(e) => change('heavyKeywords', e.target.value)} aria-label="Słowa obciążenia" />
            </Field>
          </>
        )}
        <div className="flex items-center justify-between gap-2">
          <span className="min-w-0 truncate text-[11px] text-stone-500 dark:text-stone-400" role="status">
            {msg}
          </span>
          <button type="button" onClick={sync} disabled={busy || !info.configured} className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-stone-200 px-2.5 py-1.5 text-xs font-semibold disabled:opacity-50 dark:border-white/10">
            {busy ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />} Synchronizuj
          </button>
        </div>
      </div>
    </details>
  );
}
