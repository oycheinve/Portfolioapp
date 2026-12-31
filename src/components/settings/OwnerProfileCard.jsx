import { useEffect, useState } from 'react';
import { UserRound } from 'lucide-react';
import { loadProfile, ownerApi, saveProfile, useOwner } from '../../lib/owner.js';
import { formatDate, formatPLN } from '../../lib/format.js';
import { Card, Field, Input } from '../ui.jsx';
import OwnerCalendarSection from './OwnerCalendarSection.jsx';
import { COACH_PAUSED } from '../../lib/features.js';

const area = 'w-full min-w-0 rounded-lg border border-stone-200 bg-white px-3 py-2 text-sm outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/30 dark:border-white/10 dark:bg-neutral-800';
const TEXT_MAX = 6000;
const num = (v) => (v === null || v === undefined || v === '' ? '' : v);

// Rozruch Trenera: 21 dni obserwacji → 7 dni nauki → aktywny (liczone na serwerze, bez zapytań AI)
function coachLabel(p) {
  if (!p?.observationStartedAt) return 'Trener: obserwacja wystartuje po pierwszym zapisie profilu (28-dniowy rozruch).';
  if (p.coachPhase === 'observing') {
    const day = Math.max(1, Math.round((Date.now() - new Date(`${p.observationStartedAt}T00:00:00`).getTime()) / 86400000) + 1);
    return `Trener: obserwacja – dzień ${Math.min(21, day)} z 21 (od ${formatDate(p.observationStartedAt)}), potem 7 dni nauki.`;
  }
  if (p.coachPhase === 'learning') return `Trener: nauka – dzień ${p.learningDay} z 7 (od ${formatDate(p.learningStartedAt)}).`;
  return 'Trener: aktywny (rozruch zakończony).';
}

// Ustawienia → „Mój Profil i Strategia” – tylko właściciel aplikacji (sekcja ukryta dla innych kont; serwer zwraca 403).
// Zarobki netto i koszty życia – jedno źródło prawdy dla Poduszki (runway), PPK i FIRE.
export default function OwnerProfileCard() {
  const owner = useOwner();
  const p = owner.profile || {};
  // Lokalny szkic pól tekstowych (płynne pisanie), zapis z opóźnieniem
  const [draft, setDraft] = useState({});
  useEffect(() => {
    if (owner.isOwner && !owner.profile && owner.status === 'idle') loadProfile();
  }, [owner.isOwner, owner.profile, owner.status]);
  if (!owner.isOwner) return null;
  const val = (k) => (k in draft ? draft[k] : p[k]);
  const change = (k, v) => {
    setDraft((d) => ({ ...d, [k]: v }));
    saveProfile({ [k]: v });
  };
  const numChange = (k, v) => change(k, v === '' ? null : Math.max(0, Number(v)));
  const income = Number(val('monthlyNetIncome')) || 0;
  const costs = Number(val('monthlyLivingCosts')) || 0;
  const rate = income > 0 && costs > 0 ? (income - costs) / income : null;
  const status = { loading: 'Wczytywanie…', saving: 'Zapisywanie…', saved: 'Zapisano', error: `Błąd: ${owner.error}` }[owner.status] || '';
  const text = (k, label, hint, rows = 3) => (
    <Field label={label} hint={hint}>
      <textarea rows={rows} maxLength={TEXT_MAX} value={val(k) || ''} onChange={(e) => change(k, e.target.value)} aria-label={label} className={area} />
    </Field>
  );
  return (
    <Card
      collapsible
      defaultOpen
      storageKey="fintrack-owner-profile-open"
      title="Mój Profil i Strategia"
      subtitle="Tylko Ty · zapis na Twoim koncie (Supabase) – kontekst dla Trenera i AI"
      summary={[income ? `${formatPLN(income)} netto` : '', costs ? `koszty ${formatPLN(costs)}` : ''].filter(Boolean).join(' · ') || 'uzupełnij profil'}
      icon={UserRound}
    >
      <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Wiek">
            <Input type="number" inputMode="numeric" min="0" max="120" value={num(val('age'))} onChange={(e) => numChange('age', e.target.value)} aria-label="Wiek" />
          </Field>
          <Field label="Zarobki netto / mies. (zł)">
            <Input type="number" inputMode="decimal" min="0" step="100" value={num(val('monthlyNetIncome'))} onChange={(e) => numChange('monthlyNetIncome', e.target.value)} aria-label="Zarobki netto miesięcznie" />
          </Field>
          <Field label="Koszty życia / mies. (zł)" hint="średnio">
            <Input type="number" inputMode="decimal" min="0" step="100" value={num(val('monthlyLivingCosts'))} onChange={(e) => numChange('monthlyLivingCosts', e.target.value)} aria-label="Koszty życia miesięcznie" />
          </Field>
        </div>
        <p className="text-[11px] text-stone-500 dark:text-stone-400">
          Jedno źródło prawdy: koszty życia liczą runway w Poduszce i kapitał FIRE, zarobki netto – stopę oszczędności (FIRE) i udział wpłat PPK.
          {rate !== null ? ` Stopa oszczędności: ${Math.round(rate * 100)}% (${formatPLN(income - costs)} / mies.).` : ''}
        </p>
        {text('mainGoal', 'Główny cel – do czego dążę', null, 2)}
        {text('strategy', 'Strategia finansowa i inwestycyjna', 'np. podział majątku, horyzont, zasady kupna / sprzedaży')}
        {text('habitsContext', 'Nawyki i prokrastynacja – kontekst', 'co działa, co przeszkadza, pory dnia, wyzwalacze')}
        {text('budgetRules', 'Zasady mojego budżetu i wyjątki dla AI', 'reguły stylu życia – AI nie traktuje ich jako błędów ani przekroczeń', 5)}
        <OwnerCalendarSection />
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-stone-100 pt-2 text-[11px] text-stone-500 dark:border-white/5 dark:text-stone-400">
          <span>
            {!COACH_PAUSED && coachLabel(p)}
            {!COACH_PAUSED && p.observationStartedAt && p.coachPhase === 'observing' && (
              <button
                type="button"
                onClick={async () => {
                  if (!window.confirm('Rozpocząć 7-dniową naukę Trenera już teraz (bez czekania na koniec obserwacji)?')) return;
                  const r = await ownerApi('coach-start', { method: 'POST', body: {} });
                  if (r.status === 200) loadProfile();
                  else window.alert(r.body?.error || `Błąd ${r.status}`);
                }}
                className="ml-2 font-semibold text-stone-400 underline decoration-dotted hover:text-violet-600"
              >
                Rozpocznij 7-dniową naukę wcześniej
              </button>
            )}
          </span>
          <span className={owner.status === 'error' ? 'text-red-600 dark:text-red-400' : ''} role="status">
            {status}
          </span>
        </div>
      </div>
    </Card>
  );
}
