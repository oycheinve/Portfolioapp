// Zaliczenia (tylko właściciel; schowane pod przyciskiem w Celach): przedmioty z liczbą kolokwiów, progiem zaliczenia
// i punktami dopisywanymi po kolei. Dane w ustawieniach konta (settings.studyGrades) – synchronizowane jak reszta stanu.
import { useState } from 'react';
import { CheckCircle2, GraduationCap, Pencil, Plus, Trash2 } from 'lucide-react';
import { useApp } from '../../state/AppContext.jsx';
import { formatNumber, uid } from '../../lib/format.js';
import { Button, Card, Field, IconButton, Input, Modal } from '../ui.jsx';

const num = (v) => {
  const n = Number(String(v ?? '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
};
const filled = (v) => v !== '' && v !== null && v !== undefined;
const pts = (v) => formatNumber(v, 2);

// Suma, brakujące punkty i średnia potrzebna na pozostałych kolokwiach
export function courseStatus(c) {
  const scores = (c.scores || []).slice(0, c.tests);
  const done = scores.filter(filled);
  const sum = done.reduce((s, v) => s + num(v), 0);
  const left = Math.max(0, c.tests - done.length);
  const missing = Math.max(0, num(c.threshold) - sum);
  const passed = num(c.threshold) > 0 && sum >= num(c.threshold);
  const perTest = left > 0 ? missing / left : null;
  const impossible = !passed && num(c.maxPerTest) > 0 && (left === 0 || perTest > num(c.maxPerTest));
  return { sum, left, missing, passed, perTest, impossible, max: num(c.maxPerTest) > 0 ? num(c.maxPerTest) * c.tests : null };
}

export default function StudyGradesCard({ embedded = false }) {
  const { state, actions } = useApp();
  const courses = state.settings.studyGrades?.courses || [];
  const [form, setForm] = useState(null);
  const save = (list) => actions.updateSettings({ studyGrades: { ...(state.settings.studyGrades || {}), courses: list } });
  const setScore = (c, i, v) => {
    const scores = [...(c.scores || [])];
    while (scores.length < c.tests) scores.push('');
    scores[i] = v === '' ? '' : v;
    save(courses.map((x) => (x.id === c.id ? { ...x, scores } : x)));
  };
  const submit = () => {
    const item = { ...form, name: form.name.trim(), tests: Math.max(1, Math.min(20, Math.round(num(form.tests)) || 1)), threshold: num(form.threshold), maxPerTest: filled(form.maxPerTest) ? num(form.maxPerTest) : '' };
    save(form.id ? courses.map((x) => (x.id === form.id ? item : x)) : [...courses, { ...item, id: uid('zal'), scores: [] }]);
    setForm(null);
  };

  const addBtn = (
    <Button size="sm" icon={Plus} onClick={() => setForm({ name: '', tests: 2, threshold: '', maxPerTest: '' })}>
      Przedmiot
    </Button>
  );
  const Wrap = embedded ? EmbeddedWrap : CardWrap; // stałe komponenty – pola punktów nie tracą fokusu
  return (
    <Wrap addBtn={addBtn}>
      {courses.length === 0 ? (
        <p className="px-4 py-5 text-center text-sm text-stone-500">Dodaj przedmiot: liczba kolokwiów i próg zaliczenia, potem dopisujesz punkty.</p>
      ) : (
        <ul className="divide-y divide-stone-100 dark:divide-white/5">
          {courses.map((c) => {
            const s = courseStatus(c);
            const pct = num(c.threshold) > 0 ? Math.min(1, s.sum / num(c.threshold)) : 0;
            return (
              <li key={c.id} className="px-4 py-3 sm:px-5">
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">{c.name}</span>
                  {s.passed && <CheckCircle2 size={15} className="text-emerald-600 dark:text-emerald-400" aria-label="Zaliczone" />}
                  <span className="text-sm font-semibold tabular">
                    {pts(s.sum)} / {pts(num(c.threshold))} pkt
                  </span>
                  <IconButton icon={Pencil} label={`Edytuj: ${c.name}`} onClick={() => setForm({ ...c })} />
                  <IconButton icon={Trash2} label={`Usuń: ${c.name}`} onClick={() => window.confirm(`Usunąć „${c.name}”?`) && save(courses.filter((x) => x.id !== c.id))} className="hover:text-red-600" />
                </div>
                <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-stone-100 dark:bg-white/5">
                  <div className="h-full rounded-full" style={{ width: `${pct * 100}%`, background: s.passed ? '#0ca30c' : s.impossible ? '#dc2626' : '#2a78d6' }} />
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {Array.from({ length: c.tests }, (_, i) => (
                    <label key={i} className="flex items-center gap-1 text-[11px] text-stone-500">
                      K{i + 1}
                      <input
                        inputMode="decimal"
                        value={c.scores?.[i] ?? ''}
                        onChange={(e) => setScore(c, i, e.target.value.replace(/[^\d.,]/g, ''))}
                        placeholder="–"
                        aria-label={`${c.name}: kolokwium ${i + 1} (punkty)`}
                        className="h-8 w-14 rounded-lg border border-stone-200 bg-white px-1.5 text-center text-sm tabular text-stone-900 outline-none focus:border-blue-500 dark:border-white/10 dark:bg-neutral-800 dark:text-stone-100"
                      />
                    </label>
                  ))}
                </div>
                <div className={`mt-1.5 text-xs ${s.passed ? 'text-emerald-700 dark:text-emerald-400' : s.impossible ? 'text-red-600 dark:text-red-400' : 'text-stone-500 dark:text-stone-400'}`}>
                  {s.passed
                    ? `Zaliczone${s.sum > num(c.threshold) ? ` · ${pts(s.sum - num(c.threshold))} pkt zapasu` : ''}`
                    : s.left === 0
                      ? `Brakuje ${pts(s.missing)} pkt – wszystkie kolokwia wpisane`
                      : `Brakuje ${pts(s.missing)} pkt · ${s.left === 1 ? 'na ostatnim kolokwium' : `średnio ${pts(s.perTest)} pkt na każdym z ${s.left} pozostałych`}${s.impossible ? ' – więcej niż maksimum' : ''}`}
                  {s.max ? ` · maks. ${pts(s.max)} pkt` : ''}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <Modal
        open={!!form}
        onClose={() => setForm(null)}
        title={form?.id ? 'Edytuj przedmiot' : 'Nowy przedmiot'}
        footer={
          <>
            <Button onClick={() => setForm(null)}>Anuluj</Button>
            <Button variant="primary" onClick={submit} disabled={!form?.name?.trim() || !(num(form?.threshold) > 0)}>
              Zapisz
            </Button>
          </>
        }
      >
        {form && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Przedmiot" className="col-span-2">
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="np. Analiza matematyczna" autoFocus />
            </Field>
            <Field label="Liczba kolokwiów">
              <Input type="number" inputMode="numeric" min="1" max="20" value={form.tests} onChange={(e) => setForm({ ...form, tests: e.target.value })} />
            </Field>
            <Field label="Próg zaliczenia (pkt)">
              <Input inputMode="decimal" value={form.threshold} onChange={(e) => setForm({ ...form, threshold: e.target.value })} placeholder="np. 51" />
            </Field>
            <Field label="Maks. pkt z kolokwium" hint="opcjonalnie – ostrzeżenie, gdy próg jest nieosiągalny" className="col-span-2">
              <Input inputMode="decimal" value={form.maxPerTest ?? ''} onChange={(e) => setForm({ ...form, maxPerTest: e.target.value })} placeholder="np. 50" />
            </Field>
          </div>
        )}
      </Modal>
    </Wrap>
  );
}

function EmbeddedWrap({ children, addBtn }) {
  return (
    <div className="-mx-5 -mt-2">
      <div className="flex items-center justify-between gap-2 px-5 pb-2">
        <span className="text-xs text-stone-500 dark:text-stone-400">Widoczne tylko dla Ciebie</span>
        {addBtn}
      </div>
      {children}
    </div>
  );
}

function CardWrap({ children, addBtn }) {
  return (
    <Card title="Zaliczenia" subtitle="Punkty z kolokwiów i próg zaliczenia – widoczne tylko dla Ciebie" icon={GraduationCap} actions={addBtn} bodyClassName="p-0 sm:p-0">
      {children}
    </Card>
  );
}
