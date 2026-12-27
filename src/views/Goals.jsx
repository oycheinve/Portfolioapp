import { useEffect, useMemo, useState } from 'react';
import { Archive, CalendarCheck, CheckCircle2, GraduationCap, Lock, Minus, Pencil, Plus, Repeat, Target, Trash2, Unlock, Zap } from 'lucide-react';
import { useApp } from '../state/AppContext.jsx';
import { GOAL_CATEGORIES, GOAL_SOURCES, VALUE_SOURCES, autoGoalValue, goalAccountLabel, goalDirection, goalsSummary, yearStartValue } from '../lib/goals.js';
import { ACCOUNT_TYPES } from '../lib/constants.js';
import { seriesColor } from '../lib/colors.js';
import { formatNumber, formatPercent } from '../lib/format.js';
import { Badge, Button, Card, EmptyState, Field, IconButton, Input, Modal, Select } from '../components/ui.jsx';
import Ring from '../components/goals/Ring.jsx';
import MilestonesCard from '../components/goals/MilestonesCard.jsx';
import YearReviewModal from '../components/goals/YearReviewModal.jsx';
import { reopenYear } from '../lib/goalsRollover.js';
import { useOwner } from '../lib/owner.js';
import StudyGradesCard from '../components/goals/StudyGradesCard.jsx';

function fmtValue(v, unit) {
  const digits = unit === 'zł' ? 0 : 2;
  return `${formatNumber(v, digits)}${unit ? ` ${unit}` : ''}`;
}

export default function GoalsView() {
  const { state, actions, isDark } = useApp();

  // Uzupełnienie wartości startowej w starszych celach (wyznacza kierunek „auto”): liczniki roczne startują od 0,
  // cele wartościowe i ręczne – od obecnej wartości (docelowa niższa = cel „w dół”)
  useEffect(() => {
    const counters = new Set(['DEPOSITS', 'DIVIDENDS', 'PASSIVE', 'IKE_LIMIT', 'IKZE_LIMIT']);
    for (const g of state.goals) {
      if (g.status === 'ARCHIVED' || g.startValue !== undefined) continue;
      const startValue = counters.has(g.source) ? 0 : g.source && g.source !== 'MANUAL' ? autoGoalValue(state, g) : Number(g.current) || 0;
      actions.upsert('goals', { ...g, startValue });
    }
  }, [state.goals]); // eslint-disable-line react-hooks/exhaustive-deps
  // Cele wartościowe na przyszły rok: oczekują na 1 stycznia (także utworzone wcześniej); po Nowym Roku start = stan z 1.01
  useEffect(() => {
    const y = new Date().getFullYear();
    for (const g of state.goals) {
      if (g.status === 'ARCHIVED' || !VALUE_SOURCES.has(g.source)) continue;
      if (Number(g.year) > y && !g.startPending) actions.upsert('goals', { ...g, startPending: true });
      else if (Number(g.year) <= y && g.startPending) actions.upsert('goals', { ...g, startPending: false, startValue: yearStartValue(state, g) });
    }
  }, [state.goals]); // eslint-disable-line react-hooks/exhaustive-deps
  const currentYear = new Date().getFullYear();
  const [year, setYear] = useState(currentYear);
  const [form, setForm] = useState(null);
  const [toDelete, setToDelete] = useState(null);
  const { isOwner } = useOwner();
  const [studyOpen, setStudyOpen] = useState(false);
  const summary = useMemo(() => goalsSummary(state, year), [state, year]);
  const [review, setReview] = useState(null);
  // Zakładka kategorii (zapamiętana na urządzeniu): „Wszystkie” albo jedna kategoria
  const [tab, setTabState] = useState(() => {
    try {
      return localStorage.getItem('fintrack-goals-tab') || 'FINANCIAL'; // domyślnie pierwsza kategoria (mniej przewijania)
    } catch {
      return 'FINANCIAL';
    }
  });
  const setTab = (t) => {
    setTabState(t);
    try {
      localStorage.setItem('fintrack-goals-tab', t);
    } catch {
      // brak localStorage
    }
  };
  const tabId = summary.byCategory.some((c) => c.id === tab) ? tab : 'ALL';
  const yearGoals = state.goals.filter((g) => Number(g.year) === year);
  const openGoals = yearGoals.filter((g) => g.status !== 'ARCHIVED');
  const closed = yearGoals.length > 0 && openGoals.length === 0;
  const goalById = Object.fromEntries(state.goals.map((g) => [g.id, g]));
  const reopen = () => {
    for (const u of reopenYear(state, year)) actions.upsert('goals', u);
    actions.updateSettings({ goalsReview: { reviewedYears: (state.settings.goalsReview?.reviewedYears || []).filter((y) => y !== year) } });
    actions.notify(`Otworzono ponownie cele ${year}`, 'info');
  };
  const years = useMemo(() => {
    const set = new Set([currentYear, currentYear + 1, ...state.goals.map((g) => Number(g.year))]);
    return [...set].sort((a, b) => b - a);
  }, [state.goals, currentYear]);

  const bump = (goal, dir) => {
    const step = Number(goal.step) || 1;
    actions.upsert('goals', { ...goal, current: Math.max(0, Math.round(((Number(goal.current) || 0) + dir * step) * 100) / 100) });
  };
  const setCurrent = (goal, value) => actions.upsert('goals', { ...goal, current: value === '' ? 0 : Math.max(0, Number(value)) });

  const newGoal = (category = 'FINANCIAL') => setForm({ year, category, name: '', target: '', current: 0, unit: '', step: 1, source: 'MANUAL' });
  const save = () => {
    const src = GOAL_SOURCES[form.source];
    const target = Number(form.target) || 0;
    const current = Number(form.current) || 0;
    // Wartość na starcie celu (zapamiętywana przy utworzeniu albo zmianie wartości docelowej) – wyznacza kierunek „auto”
    const prev = form.id ? state.goals.find((g) => g.id === form.id) : null;
    const keepStart = prev && prev.startValue !== undefined && Number(prev.target) === target && prev.source === form.source && (prev.accountRef || '') === (form.accountRef || '');
    const startValue = keepStart ? prev.startValue : form.source && form.source !== 'MANUAL' ? autoGoalValue(state, { ...form, year: Number(form.year) }) : current;
    actions.upsert('goals', {
      ...form,
      startPending: VALUE_SOURCES.has(form.source) && Number(form.year) > new Date().getFullYear() ? true : keepStart ? !!prev.startPending : false,
      name: form.name.trim(),
      year: Number(form.year),
      target,
      current,
      startValue,
      direction: form.direction || 'AUTO',
      step: Number(form.step) || 1,
      unit: form.unit || src?.unit || '',
    });
    actions.notify(form.id ? 'Zapisano cel' : 'Dodano cel', 'success');
    setForm(null);
  };

  const ringColor = summary.overall >= 1 ? '#0ca30c' : seriesColor(0, isDark);

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Kamienie milowe – automatyczne, z danych portfela */}
      <MilestonesCard />
      {/* Wskaźnik zbiorczy – kompaktowy pasek: pierścień, wynik, rok i akcje */}
      <section className="rounded-2xl border border-stone-200 bg-white p-3 shadow-sm sm:p-4 dark:border-white/10 dark:bg-neutral-900">
        <div className="flex items-center gap-3">
          <div className="relative shrink-0">
            <Ring value={summary.overall} size={64} stroke={7} color={ringColor} track={isDark ? '#2c2c2a' : '#ecebe6'} label={`Postęp celów ${Math.round(summary.overall * 100)}%`} />
            <div className="absolute inset-0 flex items-center justify-center">
              <span className="text-sm font-bold tabular">{formatPercent(summary.overall, { digits: 0 })}</span>
            </div>
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400">
              <Target size={13} /> Cele roczne
              <Select value={year} onChange={(e) => setYear(Number(e.target.value))} className="!h-7 w-auto !px-1.5 !py-0 text-xs" aria-label="Rok celów">
                {years.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </Select>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-base font-semibold">
              Osiągnięte: {summary.done} z {summary.total}
              {closed && (
                <Badge tone="neutral">
                  <Lock size={11} /> rok zamknięty
                </Badge>
              )}
            </div>
          </div>
          {isOwner && <IconButton icon={GraduationCap} label="Zaliczenia" onClick={() => setStudyOpen(true)} className="h-9 w-9 border border-stone-200 dark:border-white/10" />}
          <Button variant="primary" icon={Plus} onClick={() => newGoal(tabId === 'ALL' ? undefined : tabId)} aria-label="Nowy cel">
            <span className="hidden sm:inline">Nowy cel</span>
          </Button>
        </div>
        {(openGoals.length > 0 && year <= currentYear) || closed ? (
          <div className="mt-2 flex flex-wrap justify-end gap-2">
            {openGoals.length > 0 && year <= currentYear && (
              <Button size="sm" icon={CalendarCheck} onClick={() => setReview(year)} title="Podsumowanie roku i kreator przenoszenia celów">
                Zamknij rok {year}
              </Button>
            )}
            {closed && (
              <Button size="sm" variant="ghost" icon={Unlock} onClick={reopen}>
                Otwórz ponownie
              </Button>
            )}
          </div>
        ) : null}
        {/* Zakładki kategorii – szybkie przeskakiwanie zamiast przewijania; postęp każdej kategorii w zakładce */}
        <div className="mt-3 grid grid-cols-2 gap-1.5 sm:grid-cols-4" role="tablist" aria-label="Kategorie celów">
          {[{ id: 'ALL', label: 'Wszystkie', done: summary.done, rows: { length: summary.total }, pct: summary.overall, slot: 0 }, ...summary.byCategory].map((c) => {
            const on = tabId === c.id;
            return (
              <button key={c.id} type="button" role="tab" aria-selected={on} onClick={() => setTab(c.id)} className={`min-w-0 rounded-xl border px-2.5 py-2 text-left transition-colors ${on ? 'border-blue-500 bg-blue-50 dark:border-blue-400/60 dark:bg-blue-500/10' : 'border-stone-200 hover:bg-stone-50 dark:border-white/10 dark:hover:bg-white/[0.03]'}`}>
                <div className="flex items-baseline justify-between gap-1 text-xs">
                  <span className="truncate font-semibold">{c.label}</span>
                  <span className="shrink-0 text-[10px] text-stone-500 tabular">
                    {c.done}/{c.rows.length}
                  </span>
                </div>
                <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-stone-200 dark:bg-white/10">
                  <div className="h-full rounded-full transition-all" style={{ width: `${c.pct * 100}%`, background: seriesColor(c.slot, isDark) }} />
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {summary.total === 0 ? (
        <Card>
          <EmptyState icon={Target} title={`Brak celów na ${year}`} description="Dodaj cele finansowe, rozwojowe i inne – postęp policzy się automatycznie." action={<Button variant="primary" icon={Plus} onClick={() => newGoal()}>Dodaj cel</Button>} />
        </Card>
      ) : (
        <div className={`grid items-start gap-4 sm:gap-6 ${tabId === 'ALL' ? 'xl:grid-cols-3' : ''}`}>
          {summary.byCategory.filter((c) => tabId === 'ALL' || c.id === tabId).map((c) => (
            <Card
              key={c.id}
              title={c.label}
              subtitle={`${c.rows.length} ${c.rows.length === 1 ? 'cel' : 'celów'} · ${formatPercent(c.pct, { digits: 0 })}`}
              icon={Target}
              actions={<IconButton icon={Plus} label={`Dodaj cel: ${c.label}`} onClick={() => newGoal(c.id)} />}
              bodyClassName="p-0 sm:p-0"
            >
              {c.rows.length === 0 ? (
                <p className="px-5 py-6 text-center text-sm text-stone-500">Brak celów w tej kategorii.</p>
              ) : (
                <ul className="divide-y divide-stone-100 dark:divide-white/5">
                  {c.rows.map(({ goal, current, target, start, pct, capped, done, pending }) => {
                    const archived = goal.status === 'ARCHIVED';
                    const auto = goal.source && goal.source !== 'MANUAL' && !archived;
                    return (
                      <li key={goal.id} className="px-4 py-2.5 sm:px-5">
                        <div className="flex items-start gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-sm font-medium">{goal.name}</span>
                              {done && <CheckCircle2 size={15} className="text-emerald-600 dark:text-emerald-400" aria-label="Osiągnięty" />}
                              {archived && <Badge tone={done ? 'green' : 'amber'}>{done ? 'Sukces' : 'Niezrealizowane'}</Badge>}
                              {archived && goal.rolledTo && goalById[goal.rolledTo] && (
                                <Badge tone="blue">
                                  <Repeat size={10} /> przeniesiony na {goalById[goal.rolledTo].year}
                                </Badge>
                              )}
                              {archived && !goal.rolledTo && (
                                <Badge>
                                  <Archive size={10} /> archiwum
                                </Badge>
                              )}
                              {goal.rolledFrom && !archived && <Badge tone="blue">z {Number(goal.year) - 1}</Badge>}
                            </div>
                            <div className="text-xs text-stone-500 tabular dark:text-stone-400">
                              {goalDirection(goal) === 'DOWN' ? (
                                <>
                                  ↓ spadek do {fmtValue(target, goal.unit)} · teraz {fmtValue(current, goal.unit)}
                                  {pending ? ` · liczony od 1.01.${goal.year}` : goal.startValue !== undefined && ` · start ${fmtValue(Number(goal.startValue), goal.unit)}`}
                                </>
                              ) : (
                                <>
                                  {fmtValue(current, goal.unit)} z {fmtValue(target, goal.unit)}
                                  {pending ? ` · liczony od 1.01.${goal.year}` : start > 0 && ` · start ${fmtValue(start, goal.unit)} (0%)`}
                                </>
                              )}
                            </div>
                            {auto && (
                              <Badge tone="violet" className="mt-1">
                                <Zap size={10} /> auto: {goal.source === 'ACCOUNT_VALUE' ? `wartość: ${goalAccountLabel(state, goal.accountRef)}` : GOAL_SOURCES[goal.source]?.label.toLowerCase()}
                              </Badge>
                            )}
                          </div>
                          <div className="flex shrink-0 items-start gap-0.5">
                            <span className={`mr-1 text-base font-bold tabular ${done ? 'text-emerald-700 dark:text-emerald-400' : pct < 0 ? 'text-red-600 dark:text-red-400' : ''}`}>{formatPercent(pct, { digits: 0 })}</span>
                            {!archived && <IconButton icon={Pencil} label="Edytuj cel" onClick={() => setForm({ ...goal })} className="h-7 w-7" />}
                            <IconButton icon={Trash2} label="Usuń cel" onClick={() => setToDelete(goal)} className="h-7 w-7 hover:text-red-600" />
                          </div>
                        </div>
                        <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-stone-100 dark:bg-white/5">
                          {/* Postęp ujemny (wynik poniżej startu) – czerwony pasek „w tył” */}
                          <div className="h-full rounded-full transition-all" style={{ width: `${(pct < 0 ? Math.min(1, -pct) : capped) * 100}%`, background: done ? '#0ca30c' : pct < 0 ? (isDark ? '#f87171' : '#dc2626') : seriesColor(c.slot, isDark) }} />
                        </div>
                        {!auto && !archived && (
                        <div className="mt-2 flex items-center gap-1">
                            <>
                              <button type="button" aria-label="Zmniejsz" onClick={() => bump(goal, -1)} className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-stone-200 hover:bg-stone-100 dark:border-white/10 dark:hover:bg-white/5">
                                <Minus size={14} />
                              </button>
                              <input
                                type="number"
                                min="0"
                                step={goal.step || 1}
                                value={goal.current ?? 0}
                                onChange={(e) => setCurrent(goal, e.target.value)}
                                aria-label={`Aktualna wartość: ${goal.name}`}
                                className="h-8 w-20 rounded-lg border border-stone-200 bg-white px-2 text-center text-sm tabular outline-none focus:border-blue-500 dark:border-white/10 dark:bg-neutral-800"
                              />
                              <button type="button" aria-label="Zwiększ" onClick={() => bump(goal, 1)} className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-stone-200 hover:bg-stone-100 dark:border-white/10 dark:hover:bg-white/5">
                                <Plus size={14} />
                              </button>
                            </>
                        </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </Card>
          ))}
        </div>
      )}

      {/* Zaliczenia – tylko właściciel: przycisk obok „Nowy cel” otwiera okno */}
      <Modal open={isOwner && studyOpen} onClose={() => setStudyOpen(false)} title="Zaliczenia">
        <StudyGradesCard embedded />
      </Modal>

      <Modal
        open={!!form}
        onClose={() => setForm(null)}
        title={form?.id ? 'Edytuj cel' : 'Nowy cel roczny'}
        footer={
          <>
            <Button onClick={() => setForm(null)}>Anuluj</Button>
            <Button variant="primary" onClick={save} disabled={!form?.name?.trim() || !(Number(form?.target) > 0)}>
              Zapisz
            </Button>
          </>
        }
      >
        {form && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Nazwa celu" className="col-span-2">
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="np. Przeczytać 5 książek" autoFocus />
            </Field>
            <Field label="Kategoria">
              <Select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
                {Object.values(GOAL_CATEGORIES).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Rok">
              <Input type="number" value={form.year} onChange={(e) => setForm({ ...form, year: e.target.value })} />
            </Field>
            <Field label="Postęp liczony" className="col-span-2" hint={form.source !== 'MANUAL' ? 'Wartość aktualna pobierana automatycznie z danych portfela' : 'Aktualizujesz przyciskami + / − lub wpisując wartość'}>
              <Select
                value={form.source}
                onChange={(e) => {
                  const src = GOAL_SOURCES[e.target.value];
                  const accountRef = e.target.value === 'ACCOUNT_VALUE' ? form.accountRef || state.accounts.find((a) => a.type === 'IKE')?.id || state.accounts[0]?.id : form.accountRef;
                  setForm({ ...form, source: e.target.value, accountRef, unit: src?.unit || form.unit, step: src?.unit === 'zł' ? 100 : form.step });
                }}
              >
                {Object.values(GOAL_SOURCES).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </Select>
            </Field>
            {form.source === 'ACCOUNT_VALUE' && (
              <Field label="Konto" className="col-span-2" hint="Wartość konta (akcje, ETF, obligacje i gotówka) – postęp i odhaczenie aktualizują się same po wpłatach i zmianach kursów">
                <Select value={form.accountRef || ''} onChange={(e) => setForm({ ...form, accountRef: e.target.value })}>
                  {state.accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({ACCOUNT_TYPES[a.type]?.label || a.type})
                    </option>
                  ))}
                  {[...new Set(state.accounts.map((a) => a.type))]
                    .filter((t) => state.accounts.filter((a) => a.type === t).length > 1)
                    .map((t) => (
                      <option key={`type:${t}`} value={`type:${t}`}>
                        Wszystkie konta {ACCOUNT_TYPES[t]?.label || t}
                      </option>
                    ))}
                </Select>
              </Field>
            )}
            <Field label="Wartość docelowa (Y)" hint="Postęp rośnie od stanu w chwili ustawienia celu (ten stan = 0%)">
              <Input type="number" min="0" value={form.target} onChange={(e) => setForm({ ...form, target: e.target.value })} />
            </Field>
            <Field label="Kierunek celu" hint="Auto: gdy wartość docelowa jest niższa niż obecna, cel polega na zmniejszeniu wartości">
              <Select value={form.direction || 'AUTO'} onChange={(e) => setForm({ ...form, direction: e.target.value })}>
                <option value="AUTO">Automatycznie</option>
                <option value="UP">Wzrost do wartości docelowej</option>
                <option value="DOWN">Spadek do wartości docelowej</option>
              </Select>
            </Field>
            <Field label="Jednostka">
              <Input value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} placeholder="np. książek, zł, km" />
            </Field>
            {form.source === 'MANUAL' && (
              <>
                <Field label="Wartość aktualna (X)">
                  <Input type="number" min="0" value={form.current} onChange={(e) => setForm({ ...form, current: e.target.value })} />
                </Field>
                <Field label="Krok przycisków + / −">
                  <Input type="number" min="0.01" step="any" value={form.step} onChange={(e) => setForm({ ...form, step: e.target.value })} />
                </Field>
              </>
            )}
          </div>
        )}
      </Modal>

      {review && (
        <YearReviewModal
          year={review}
          onClose={(toYear) => {
            setReview(null);
            if (toYear) setYear(toYear);
          }}
        />
      )}

      <Modal
        open={!!toDelete}
        onClose={() => setToDelete(null)}
        title="Usunąć cel?"
        footer={
          <>
            <Button onClick={() => setToDelete(null)}>Anuluj</Button>
            <Button
              variant="danger"
              icon={Trash2}
              onClick={() => {
                actions.remove('goals', toDelete.id);
                setToDelete(null);
              }}
            >
              Usuń
            </Button>
          </>
        }
      >
        <p className="text-sm text-stone-600 dark:text-stone-300">„{toDelete?.name}” zostanie usunięty.</p>
      </Modal>
    </div>
  );
}
