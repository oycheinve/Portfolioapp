import { useEffect, useState } from 'react';
import { CalendarCheck, Check, ChevronRight, X } from 'lucide-react';
import { Card } from '../ui.jsx';

// „Zamknięcie miesiąca” – 5-minutowa checklista (0 tokenów AI). Na Pulpicie pojawia się sama od 1. dnia miesiąca
// (do 10. dnia), znika po odhaczeniu wszystkich kroków albo ukryciu; zawsze dostępna w Ustawieniach → Majątek
// i konta. Stan per miesiąc: `wealth-app-month-close-v1` (urządzenie + konto w Supabase, synchronizacja ustawień).
export const MONTH_CLOSE_KEY = 'wealth-app-month-close-v1';
const MONTHS = ['styczeń', 'luty', 'marzec', 'kwiecień', 'maj', 'czerwiec', 'lipiec', 'sierpień', 'wrzesień', 'październik', 'listopad', 'grudzień'];
export const CLOSE_STEPS = [
  { id: 'xtb', label: 'Wgraj raport / transakcje XTB', to: 'settings/cash' },
  { id: 'balances', label: 'Zaktualizuj salda KO / obligacji / PPK', to: 'settings/imports' },
  { id: 'budget', label: 'Skopiuj szablon budżetu na nowy miesiąc', to: 'budget' },
  { id: 'summary', label: 'Sprawdź podsumowanie minionego miesiąca', to: 'budget' },
];
const monthId = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
function read() {
  try {
    const v = JSON.parse(localStorage.getItem(MONTH_CLOSE_KEY) || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}
function write(all) {
  try {
    // tylko ostatnie 12 miesięcy
    const keep = Object.fromEntries(Object.entries(all).sort((a, b) => b[0].localeCompare(a[0])).slice(0, 12));
    localStorage.setItem(MONTH_CLOSE_KEY, JSON.stringify(keep));
    window.dispatchEvent(new CustomEvent('wealth-app-prefs-changed', { detail: { key: MONTH_CLOSE_KEY } }));
  } catch {
    // brak localStorage
  }
}

// auto – wariant Pulpitu (sam się chowa); bez auto – zawsze widoczna (Ustawienia)
export default function MonthCloseCard({ onNavigate, auto = false }) {
  const month = monthId();
  const [all, setAll] = useState(read);
  useEffect(() => {
    const on = (e) => (!e.detail?.key || e.detail.key === MONTH_CLOSE_KEY) && setAll(read());
    window.addEventListener('wealth-app-prefs-changed', on);
    return () => window.removeEventListener('wealth-app-prefs-changed', on);
  }, []);
  const cur = all[month] || {};
  const steps = cur.steps || {};
  const done = CLOSE_STEPS.filter((s) => steps[s.id]).length;
  const complete = done === CLOSE_STEPS.length;
  if (auto && (new Date().getDate() > 10 || cur.dismissed || complete)) return null;
  const save = (patch) => {
    const next = { ...all, [month]: { ...cur, ...patch } };
    setAll(next);
    write(next);
  };
  const toggle = (id) => save({ steps: { ...steps, [id]: !steps[id] }, ...(CLOSE_STEPS.every((s) => (s.id === id ? !steps[id] : steps[s.id])) ? { completedAt: new Date().toISOString() } : {}) });
  const prev = new Date();
  prev.setDate(0);
  return (
    <Card
      collapsible
      defaultOpen
      storageKey={`fintrack-month-close-${month}`}
      title="Zamknięcie miesiąca"
      subtitle={`${MONTHS[prev.getMonth()]} ${prev.getFullYear()} · 5 minut, 4 kroki`}
      summary={`${done}/${CLOSE_STEPS.length}${complete ? ' · gotowe ✓' : ''}`}
      icon={CalendarCheck}
      actions={
        auto ? (
          <button type="button" onClick={() => save({ dismissed: true })} className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-stone-400 hover:bg-stone-100 dark:hover:bg-white/5" aria-label="Ukryj checklistę w tym miesiącu" title="Ukryj (dostępna w Ustawieniach → Majątek i konta)">
            <X size={16} />
          </button>
        ) : null
      }
    >
      <ol className="space-y-1.5" aria-label="Kroki zamknięcia miesiąca">
        {CLOSE_STEPS.map((s, i) => (
          <li key={s.id} className="flex items-center gap-2">
            <button type="button" onClick={() => toggle(s.id)} aria-pressed={!!steps[s.id]} aria-label={`${steps[s.id] ? 'Cofnij' : 'Odhacz'}: ${s.label}`} className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border text-[11px] font-semibold ${steps[s.id] ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-stone-300 text-stone-400 dark:border-white/20'}`}>
              {steps[s.id] ? <Check size={13} /> : i + 1}
            </button>
            <span className={`min-w-0 flex-1 text-sm ${steps[s.id] ? 'text-stone-400 line-through' : ''}`}>{s.label}</span>
            <button type="button" onClick={() => onNavigate?.(s.to)} className="inline-flex shrink-0 items-center gap-0.5 rounded-md px-2 py-1 text-xs font-semibold text-blue-700 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-500/10">
              Otwórz <ChevronRight size={13} />
            </button>
          </li>
        ))}
      </ol>
      {complete && <p className="mt-2 text-xs text-emerald-700 dark:text-emerald-400">Miesiąc zamknięty – dobra robota! Karta zniknie z Pulpitu.</p>}
    </Card>
  );
}
