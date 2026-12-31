import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRightLeft, CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, Copy, Eraser, History, MessageSquareText, Pencil, Plane, Plus, Recycle, RotateCcw, ShoppingBag, Split, Trash2, X } from 'lucide-react';
import { DAILY_KEY, LOG_LIMIT, PLAN_NOTES_LIMIT, budgetTotals, planChange, readPlanNotes, writePlanNotes, isTransferRow, spendingPace, readBudgetLog, writeBudgetLog, dailyAllowance, defaultFoodRow, demoRows, monthKey, newRowId, readBudget, rowLeft, shiftMonth, writeBudget } from '../lib/budget.js';
import TripsBudget from '../components/budget/TripsBudget.jsx';
import { ReceiptScanner, ReceiptsHistory } from '../components/budget/Receipts.jsx';
import MonthSummary from '../components/budget/MonthSummary.jsx';
import SpendingCharts from '../components/budget/SpendingCharts.jsx';
import { dayCloseFlag, useDayClose } from '../lib/budgetDayClose.js';
import { learnProducts } from '../lib/productLearning.js';
import { useApp } from '../state/AppContext.jsx';
import { aiOn } from '../lib/aiFeatures.js';
import { useExpenseStats } from '../lib/expenseStats.js';
import { habitsCommentFor } from '../lib/budgetAi.js';
import { allocateImpulse, impulseLevel } from '../lib/impulse.js';
import { deleteExpenseEvent, markShoppingDone, openShoppingItems, recordExpense } from '../lib/ownerTracking.js';
import { noteListMatches } from '../lib/receiptMemory.js';
import { COACH_PAUSED } from '../lib/features.js';

const MONTHS = ['Styczeń', 'Luty', 'Marzec', 'Kwiecień', 'Maj', 'Czerwiec', 'Lipiec', 'Sierpień', 'Wrzesień', 'Październik', 'Listopad', 'Grudzień'];
const monthName = (key) => {
  const [y, m] = key.split('-').map(Number);
  return `${MONTHS[m - 1]} ${y}`;
};
// Format jak w arkuszu: zawsze dwa miejsca po przecinku i spacja tysięcy („2 300,00 zł”)
const NF = (() => {
  try {
    return new Intl.NumberFormat('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: 'always' });
  } catch {
    return new Intl.NumberFormat('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
})();
const zl = (v) => `${NF.format(Number(v) || 0).replace(/\u00a0|\u202f/g, ' ')} zł`;
// Pole w trybie edycji: widoczna delikatna ramka, wyraźna przy fokusie
const editInput =
  'h-8 w-full min-w-0 rounded border border-stone-200 bg-white px-1.5 outline-none focus:border-[#1f3864] focus:ring-1 focus:ring-[#1f3864]/30 dark:border-white/10 dark:bg-neutral-800 dark:focus:border-blue-400';
const leftTone = (v) => (v < -0.004 ? 'text-red-600 dark:text-red-400' : '');

// Budżet miesięczny – minimalistyczna tabela wzorowana na arkuszu: Kategoria, Planowany Budżet,
// Kwota Wydana, Pozostało (plan − wydane) i wiersz RAZEM. Podgląd (szybkie zakupy, limit dzienny) i tryb „Edytuj”
// (nazwy, kwoty, dodawanie i usuwanie kategorii).
// Rodzaj budżetu – trwały wybór (domyślnie miesięczny): zapisany per użytkownik na urządzeniu i w chmurze (ui_prefs),
// aktywny do czasu ponownej zmiany. Zgodność: wcześniejszy klucz `fintrack-budget-mode` (tylko urządzenie).
const MODE_KEY = 'wealth-app-budget-mode';
const OLD_MODE_KEY = 'fintrack-budget-mode';
const readMode = () => {
  try {
    const v = localStorage.getItem(MODE_KEY) ?? localStorage.getItem(OLD_MODE_KEY);
    return v === 'trips' ? 'trips' : 'monthly'; // dawny „Budżet 2 (BETA)” → budżet miesięczny
  } catch {
    return 'monthly';
  }
};

// Budżet: rozwijana lista „Budżet Miesięczny / Budżet Wakacyjny” (BETA – wiele wyjazdów)
export default function BudgetView() {
  const [mode, setModeState] = useState(readMode);
  const setMode = (m) => {
    setModeState(m);
    try {
      localStorage.setItem(MODE_KEY, m);
      localStorage.removeItem(OLD_MODE_KEY);
      window.dispatchEvent(new CustomEvent('wealth-app-prefs-changed', { detail: { key: MODE_KEY } }));
    } catch {
      // brak localStorage
    }
  };
  const Icon = mode === 'trips' ? Plane : CalendarDays;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <label title="Wybór zapamiętany – obowiązuje do ponownej zmiany" className="relative inline-flex h-9 items-center rounded-full border border-blue-600 bg-blue-600 pr-2 pl-3.5 text-white shadow-sm focus-within:ring-2 focus-within:ring-blue-500/40 dark:border-blue-500 dark:bg-blue-500 dark:text-neutral-950">
          <Icon size={16} className="pointer-events-none shrink-0" />
          <select value={mode} onChange={(e) => setMode(e.target.value)} aria-label="Rodzaj budżetu" className="h-full cursor-pointer appearance-none bg-transparent pr-6 pl-2 text-sm font-semibold outline-none [&>option]:text-neutral-900">
            <option value="monthly">Budżet Miesięczny</option>
            <option value="trips">Budżet Wakacyjny</option>
          </select>
          <ChevronDown size={16} className="pointer-events-none absolute right-3 shrink-0" />
        </label>
      </div>
      {mode === 'trips' ? (
        <section className="min-w-0 rounded-xl border border-stone-200 bg-white p-3 shadow-sm sm:p-5 dark:border-white/10 dark:bg-neutral-900">
          <TripsBudget />
        </section>
      ) : (
        <MonthlyBudget />
      )}
    </div>
  );
}

// Osobna kategoria „Wydatki z oszczędności”: wydatek wpisany w „Dodaj zakup” pomniejsza saldo konta
// oszczędnościowego (wypłata), a nie budżet miesięczny – poza RAZEM i statystykami; wpisy w dzienniku miesiąca
const SAVINGS_ID = '__savings';
const SAVINGS_NAME = 'Z oszczędności';
const SAVINGS_ACC_KEY = 'wealth-app-budget-savings-account';
const readSavingsAcc = () => {
  try {
    return localStorage.getItem(SAVINGS_ACC_KEY) || '';
  } catch {
    return '';
  }
};

function MonthlyBudget() {
  const { state: app, actions: appActions } = useApp(); // Ustawienia → Funkcje AI; konta oszczędnościowe (transfery)
  // Statystyki wydatków (właściciel albo włączone w Ustawieniach): tag „zmienna / z góry”, zachcianki, komentarz AI
  const { on: statsOn, isOwner } = useExpenseStats();
  // Komentarz nad wykresami: właściciel – Trener (foodChartsInsight z raportu tygodnia); inni ze statystykami –
  // komentarz do nawyków z miesięcznego podsumowania budżetu (bez dodatkowych zapytań AI)
  const coachInsight = useMemo(() => {
    if (!statsOn || !isOwner || COACH_PAUSED) return null;
    try {
      const v = JSON.parse(localStorage.getItem('fintrack-coach-insight') || 'null');
      if (v?.text && Date.now() - new Date(v.at).getTime() < 9 * 86400000) return { label: 'Trener', text: v.text };
    } catch {
      // brak komentarza Trenera
    }
    return null;
  }, [statsOn, isOwner]);
  const savingsAccounts = useMemo(() => app.accounts.filter((a) => a.type === 'SAVINGS'), [app.accounts]);
  const accountName = (id) => app.accounts.find((a) => a.id === id)?.name || 'konto oszczędnościowe';
  const [savingsAccPref, setSavingsAccPref] = useState(readSavingsAcc);
  // Kategoria „Z oszczędności” – do włączenia w Ustawieniach → Budżet i zakupy → Budżet (domyślnie wyłączona)
  const savingsCategoryOn = app.settings.budgetSavingsCategory === true;
  const savingsAcc = savingsCategoryOn ? savingsAccounts.find((a) => a.id === savingsAccPref) || savingsAccounts[0] || null : null;
  const chooseSavingsAcc = (id) => {
    setSavingsAccPref(id);
    try {
      localStorage.setItem(SAVINGS_ACC_KEY, id);
    } catch {
      // brak localStorage
    }
  };
  const [data, setData] = useState(readBudget);
  const [month, setMonth] = useState(() => monthKey());
  // Nad wykresami: bieżący miesiąc – komentarz Trenera (raport tygodnia); każdy miesiąc – komentarz z jego własnego
  // podsumowania miesiąca (listopad przy listopadzie, nie przy grudniu)
  const foodInsight = useMemo(() => {
    if (!statsOn) return null;
    if (coachInsight && month === monthKey()) return coachInsight;
    const text = habitsCommentFor(month);
    return text ? { label: 'Podsumowanie miesiąca', text } : null;
  }, [statsOn, coachInsight, month]);
  // Aplikacja otwarta w chwili zmiany miesiąca (np. 30.11 → 1.12): widok bieżącego miesiąca przechodzi na nowy
  // (paragony, ostatnie wpisy i liczniki zaczynają od 0); przeglądany starszy miesiąc zostaje bez zmian
  const shownCurrent = useRef(monthKey());
  useEffect(() => {
    const check = () => {
      const now = monthKey();
      if (now === shownCurrent.current) return;
      setMonth((m) => (m === shownCurrent.current ? now : m));
      shownCurrent.current = now;
    };
    const onVis = () => document.visibilityState === 'visible' && check();
    document.addEventListener('visibilitychange', onVis);
    const t = setInterval(check, 60000);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      clearInterval(t);
    };
  }, []);
  const saved = data[month];
  // Miesiąc bez zapisanego budżetu: przykładowe kategorie (zapisywane przy pierwszej zmianie)
  const template = useMemo(() => demoRows(month), [month]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = saved || template;
  const isTemplate = !saved;
  const prevKey = useMemo(() => {
    const keys = Object.keys(data).filter((k) => k < month && data[k]?.length).sort();
    return keys.at(-1) || null;
  }, [data, month]);
  // Tryb edycji: zmiany na kopii wierszy (draft) – „Zapisz” zapisuje miesiąc, „Anuluj” je odrzuca
  const [draft, setDraft] = useState(null);
  const editing = draft !== null;
  const shown = editing ? draft : rows;
  const totals = useMemo(() => budgetTotals(shown), [shown]);

  useEffect(() => {
    writeBudget(data);
  }, [data]);

  // Dziennik zakupów miesiąca (najnowsze na początku)
  const [log, setLog] = useState(readBudgetLog);
  const entries = log[month] || [];
  useEffect(() => {
    writeBudgetLog(log);
  }, [log]);
  // Notatka o jednym produkcie („hot dog”) – AI w tle ocenia ją raz; kwota trafia do bazy cen listy zakupów
  useEffect(() => {
    const t = setTimeout(() => learnProducts(app.settings), 4000);
    return () => clearTimeout(t);
  }, [log]); // eslint-disable-line react-hooks/exhaustive-deps
  const setEntries = (fn) => setLog((l) => ({ ...l, [month]: fn(l[month] || []) }));
  // Skopiowany plan / wyzerowane wydane – po zapisie dziennik miesiąca nie odpowiada już tabeli
  const [resetLog, setResetLog] = useState(false);
  // Zmiany kwot planowanych (zasilenie / przesunięcie między kategoriami) z opcjonalnym komentarzem
  const [planNotes, setPlanNotes] = useState(readPlanNotes);
  useEffect(() => {
    writePlanNotes(planNotes);
  }, [planNotes]);
  const monthNotes = planNotes[month] || [];
  const setMonthNotes = (fn) => setPlanNotes((n) => ({ ...n, [month]: fn(n[month] || []) }));
  const [planComment, setPlanComment] = useState('');
  const [planMoves, setPlanMoves] = useState([]); // transfery / doładowania z panelu w tym „Edytuj”: { from, to, amount } (id)

  const setRows = (next) => setData((d) => ({ ...d, [month]: next }));
  const update = (id, patch) => setDraft((d) => d.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const remove = (id) => setDraft((d) => d.filter((r) => r.id !== id));
  const [fresh, setFresh] = useState(null); // nowy wiersz – kursor od razu w nazwie
  const add = () => {
    const id = newRowId();
    setFresh(id);
    setDraft((d) => [...d, { id, name: '', planned: '', spent: '', type: 'Inne' }]);
  };
  // Plan z poprzedniego miesiąca: kategorie i kwoty planowane, wydane = 0
  const prevPlan = () => (data[prevKey] || []).map((r) => ({ ...r, id: newRowId(), spent: 0 }));
  const copyPrev = () => {
    setDraft(prevPlan());
    setResetLog(true);
  };
  const zeroSpent = () => {
    setDraft((d) => d.map((r) => ({ ...r, spent: 0 })));
    setResetLog(true);
  };
  // Nowy (pusty) miesiąc – skopiowanie planu bez wchodzenia w edycję
  const applyPrevPlan = () => {
    setRows(prevPlan());
    setEntries(() => []);
  };
  const clear = () => setDraft([]);
  // Zmiana planu względem zapisanego miesiąca (przykładowy plan nowego miesiąca – bez opisu zmian)
  // Transfery / doładowania z panelu – dokładnie jak wpisane; pozostałe ręczne zmiany – z porównania kwot
  const describeChange = (next) => {
    const done = planChange(rows, next);
    if (!done || !planMoves.length) return done;
    const nameOf = (id) => String(rows.find((r) => r.id === id)?.name || next.find((r) => r.id === id)?.name || '').trim() || 'bez nazwy';
    const base = planMoves.reduce((acc, m) => acc.map((r) => (r.id === m.from ? { ...r, planned: toNum(r.planned) - m.amount } : r.id === m.to ? { ...r, planned: toNum(r.planned) + m.amount } : r)), rows);
    return { total: done.total, moves: [...planMoves.map((m) => ({ from: m.from ? nameOf(m.from) : null, to: nameOf(m.to), amount: m.amount })), ...(planChange(base, next)?.moves || [])] };
  };
  const change = useMemo(() => (editing && !isTemplate ? describeChange(draft) : null), [editing, isTemplate, rows, draft, planMoves]); // eslint-disable-line react-hooks/exhaustive-deps
  // Zmiana kwot planowanych wymaga komentarza (min. 3 znaki) – bez niego „Zapisz” jest nieaktywne
  const needComment = !!change && planComment.trim().length < 3;
  const startEdit = () => {
    setFresh(null);
    setResetLog(false);
    setPlanComment('');
    setPlanMoves([]);
    setDraft(rows.map((r) => ({ ...r })));
  };
  const cancelEdit = () => {
    setResetLog(false);
    setDraft(null);
  };
  // Zapis: puste wiersze (bez nazwy i kwot) pomijane; szablon zapisywany tylko przy faktycznej zmianie
  const save = () => {
    if (needComment) return;
    const next = draft.filter((r) => String(r.name || '').trim() || toNum(r.planned) || toNum(r.spent));
    if (!isTemplate || JSON.stringify(next) !== JSON.stringify(rows)) setRows(next);
    if (resetLog) setEntries(() => []);
    const done = !isTemplate && describeChange(next);
    if (done) {
      const note = planComment.trim().slice(0, 160);
      setMonthNotes((list) => [{ id: newRowId(), at: new Date().toISOString(), total: done.total, moves: done.moves.slice(0, 12), ...(note ? { note } : {}) }, ...list].slice(0, PLAN_NOTES_LIMIT));
    }
    setPlanMoves([]);
    setPlanComment('');
    setResetLog(false);
    setDraft(null);
  };
  // Szybki zakup: kwota dopisywana do „Kwoty Wydanej” wybranej kategorii
  // parts: [{ id, amount }] – jeden zakup lub paragon podzielony na kilka kategorii; każda część osobnym wpisem
  // w dzienniku (osobno do cofnięcia). Zgodność: addPurchase(id, kwota, notatka).
  // extra – dodatkowe pola wpisu w dzienniku (tylko właściciel: zachcianka, id zdarzenia); dla innych kont brak
  const addPurchase = (idOrParts, amountArg, note = '', extra = null) => {
    const parts = (Array.isArray(idOrParts) ? idOrParts : [{ id: idOrParts, amount: amountArg }])
      .map((p) => ({ ...p, amount: Math.round(Number(p.amount) * 100) / 100 }))
      .filter((p) => p.amount !== 0 && Number.isFinite(p.amount) && (rows.some((r) => r.id === p.id) || (p.id === SAVINGS_ID && savingsAcc)));
    if (!parts.length) return null;
    const add = {};
    for (const p of parts) add[p.id] = (add[p.id] || 0) + p.amount;
    // Kwota ujemna (zwrot / korekta) pomniejsza „wydane” – nie poniżej zera
    const next = rows.map((r) => (add[r.id] ? { ...r, spent: Math.max(0, Math.round((toNum(r.spent) + add[r.id]) * 100) / 100) } : r));
    setRows(next);
    const at = new Date().toISOString();
    const text = String(note || '').trim().slice(0, 80);
    // Kategoria powiązana z kontem oszczędnościowym: wypłata (domyślnie) albo wpłata na tym koncie – data w obrębie
    // miesiąca budżetu (nie w przyszłości); id przepływu w dzienniku – cofnięcie wpisu usuwa też operację na koncie
    const today = new Date().toISOString().slice(0, 10);
    const [yy, mm] = month.split('-').map(Number);
    const monthEnd = `${month}-${String(new Date(yy, mm, 0).getDate()).padStart(2, '0')}`;
    const flowDate = today.slice(0, 7) === month ? today : today < `${month}-01` ? today : monthEnd;
    const cashflowFor = (p) => {
      // korekta (kwota ujemna) – operacja w przeciwnym kierunku na kwotę dodatnią
      if (p.id === SAVINGS_ID) return appActions.upsert('cashflows', { date: flowDate, accountId: savingsAcc.id, type: p.amount < 0 ? 'DEPOSIT' : 'WITHDRAWAL', amount: Math.abs(p.amount), note: `Wydatek z oszczędności${text ? `: ${text}` : ''}`.slice(0, 120), source: 'budget' }).id;
      const row = rows.find((r) => r.id === p.id);
      if (!isTransferRow(row) || !app.accounts.some((a) => a.id === row.savings.accountId)) return null;
      const dirIn = (row.savings.dir === 'in') !== p.amount < 0;
      const flow = appActions.upsert('cashflows', { date: flowDate, accountId: row.savings.accountId, type: dirIn ? 'DEPOSIT' : 'WITHDRAWAL', amount: Math.abs(p.amount), note: `Budżet: ${row.name}${text ? ` – ${text}` : ''}`.slice(0, 120), source: 'budget' });
      return flow.id;
    };
    const fresh = parts.map((p) => {
      const cashflowId = cashflowFor(p);
      const name = p.id === SAVINGS_ID ? SAVINGS_NAME : rows.find((r) => r.id === p.id).name;
      return { id: newRowId(), rowId: p.id, name, amount: p.amount, note: text, at, ...(cashflowId ? { cashflowId } : {}), ...((typeof extra === 'function' ? extra(p) : extra) || {}) };
    });
    setEntries((list) => [...fresh.reverse(), ...list].slice(0, LOG_LIMIT));
    const main = next.find((r) => r.id === parts[0].id);
    const moved = fresh.filter((e) => e.cashflowId).length;
    const partName = (id) => (id === SAVINGS_ID ? SAVINGS_NAME : next.find((r) => r.id === id).name);
    return { name: partName(parts[0].id), left: main ? toNum(main.planned) - toNum(main.spent) : null, ...(moved ? { transfer: true, account: savingsAcc?.name || '' } : {}), parts: parts.map((p) => ({ name: partName(p.id), amount: p.amount })) };
  };
  // Korekta kwoty wydanej kategorii (edycja zapisanego paragonu z tego miesiąca)
  const [receiptsVer, setReceiptsVer] = useState(0);
  // Zmiana zapisywana też w dzienniku jako „Korekta paragonu” (data paragonu) – wykresy wydatków liczą z dziennika,
  // więc bez tego po edycji paragonu pokazywały starą kwotę; korektę można cofnąć w „Ostatnich wpisach”
  const adjustSpent = (rowId, delta, info = {}) => {
    setData((d) => ({ ...d, [month]: (d[month] || []).map((r) => (r.id === rowId ? { ...r, spent: Math.max(0, Math.round((toNum(r.spent) + delta) * 100) / 100) } : r)) }));
    const row = rows.find((r) => r.id === rowId);
    if (!row) return;
    const day = String(info.date || '');
    const at = day.slice(0, 7) === month ? new Date(`${day}T12:00:00`).toISOString() : new Date().toISOString();
    const shop = String(info.shop || '').trim();
    setEntries((list) => [{ id: newRowId(), rowId, name: row.name, amount: Math.round(delta * 100) / 100, note: `Korekta paragonu${shop ? `: ${shop}` : ''}`.slice(0, 80), at, correction: true }, ...list].slice(0, LOG_LIMIT));
  };
  // Cofnięcie wpisu: kwota odjęta z „Kwoty Wydanej” kategorii (nie poniżej zera), wpis usunięty z dziennika
  const undoPurchase = (entryId) => {
    const entry = entries.find((e) => e.id === entryId);
    if (!entry) return;
    if (rows.some((r) => r.id === entry.rowId)) {
      setRows(rows.map((r) => (r.id === entry.rowId ? { ...r, spent: Math.max(0, Math.round((toNum(r.spent) - entry.amount) * 100) / 100) } : r)));
    }
    if (entry.cashflowId) appActions.remove('cashflows', entry.cashflowId); // operacja na koncie oszczędnościowym
    // Właściciel: cofnięcie ostatniej części wydatku / paragonu usuwa też jego zdarzenie (zachcianki, lista zakupów)
    if (entry.eventId && !entries.some((e) => e.id !== entryId && e.eventId === entry.eventId)) deleteExpenseEvent(entry.eventId);
    setEntries((list) => list.filter((e) => e.id !== entryId));
  };

  const savingsSpent = Math.round(entries.filter((e) => e.rowId === SAVINGS_ID).reduce((sum, e) => sum + (Number(e.amount) || 0), 0) * 100) / 100;
  // Tryb „Edytuj”: transfer między kategoriami / doładowanie kategorii – zmienia kwoty planowane w edytowanej kopii
  // (bez liczenia w głowie), a wymagany komentarz trafia do komentarza zmiany; „Zapisz” zapisuje wpis w „Zmianach planu”
  const applyPlanMove = ({ from, to, amount, note }) => {
    const r2 = (v) => Math.round(v * 100) / 100;
    setDraft((d) => d.map((r) => (r.id === from ? { ...r, planned: r2(toNum(r.planned) - amount) } : r.id === to ? { ...r, planned: r2(toNum(r.planned) + amount) } : r)));
    setPlanMoves((m) => [...m, { from, to, amount }]);
    setPlanComment((c) => (c.trim() ? `${c.trim()}; ${note}` : note).slice(0, 160));
  };
  const purchaseRows = savingsAcc ? [...rows, { id: SAVINGS_ID, name: SAVINGS_NAME }] : rows;
  const showSavingsRow = !!savingsAcc && !editing;

  const onReceiptSave = (receipt, parts) => {
    // Właściciel: notatka paragonu (shortNote) i zachcianki w dzienniku; zwykłe konta – jak dotąd
    const label = receipt.ownerStats ? String(receipt.shortNote || receipt.shop || '').trim() : receipt.shop;
    const res = addPurchase(parts, null, `Paragon${label ? `: ${label}` : ''}${receipt.halved > 0 ? ' (½ – podział 50/50)' : ''}`, receipt.ownerStats
        ? (p) => {
            const b = receipt.ownerStats.byRow?.[p.id] || { impulse: 0, list: 0 };
            const list = receipt.ownerStats.countInStats ? Math.min(b.list, p.amount) : 0;
            return { eventId: receipt.id, impulse: b.impulse > 0, impulseAmount: Math.min(b.impulse, p.amount), ...(receipt.ownerStats.countInStats ? { listAmount: list, offListAmount: Math.round((p.amount - list) * 100) / 100 } : {}) };
          }
        : null);
    setReceiptsVer((v) => v + 1);
    return res;
  };

  const navBtn = 'inline-flex h-8 w-8 items-center justify-center rounded-md text-stone-500 hover:bg-stone-100 disabled:opacity-40 disabled:hover:bg-transparent dark:text-stone-400 dark:hover:bg-white/5';
  const linkBtn = 'inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-white/5';

  return (
    <section className="min-w-0 rounded-xl border border-stone-200 bg-white p-3 shadow-sm sm:p-5 dark:border-white/10 dark:bg-neutral-900">
      {/* Nagłówek: miesiąc ze strzałkami w jednym wierszu (pole miesiąca pod nazwą – dotknięcie otwiera wybór) */}
      <div className="mb-2 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[11px] font-semibold tracking-wide text-stone-500 uppercase dark:text-stone-400">Budżet na:{editing && <span className="ml-1.5 text-amber-700 normal-case dark:text-amber-400">tryb edycji</span>}</div>
          <div className="-ml-1.5 flex items-center">
            <button type="button" className={navBtn} disabled={editing} onClick={() => setMonth(shiftMonth(month, -1))} aria-label="Poprzedni miesiąc" title="Poprzedni miesiąc">
              <ChevronLeft size={18} />
            </button>
            <label className="relative min-w-0 cursor-pointer">
              <h2 className="text-base font-bold whitespace-nowrap text-[#1f3864] sm:text-xl dark:text-blue-300">{monthName(month)}</h2>
              <input
                type="month"
                value={month}
                disabled={editing}
                onChange={(e) => e.target.value && setMonth(e.target.value)}
                aria-label="Miesiąc budżetu"
                className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-default"
              />
            </label>
            <button type="button" className={navBtn} disabled={editing} onClick={() => setMonth(shiftMonth(month, 1))} aria-label="Następny miesiąc" title="Następny miesiąc">
              <ChevronRight size={18} />
            </button>
          </div>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1.5">
          <div className="flex items-center gap-1.5">
            {editing && (
              <button type="button" onClick={cancelEdit} className="inline-flex h-8 items-center gap-1 rounded-full px-3 text-xs font-semibold text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-white/5">
                <X size={14} /> Anuluj
              </button>
            )}
            <button
              type="button"
              onClick={editing ? save : startEdit}
              aria-pressed={editing}
              disabled={editing && needComment}
              title={editing && needComment ? 'Dodaj komentarz do zmiany planu' : undefined}
              className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-semibold shadow-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                editing ? 'bg-[#1f3864] text-white hover:bg-[#2a4a80] dark:bg-blue-500 dark:hover:bg-blue-400' : 'border border-stone-200 bg-white text-[#1f3864] hover:bg-stone-50 dark:border-white/10 dark:bg-neutral-800 dark:text-blue-200 dark:hover:bg-neutral-700'
              }`}
            >
              {editing ? <Check size={14} /> : <Pencil size={14} />} {editing ? 'Zapisz' : 'Edytuj'}
            </button>
          </div>
          {/* Paragony (BETA): skan / wgranie zdjęcia → weryfikacja albo zapis automatyczny → wydatki rozdzielone
              wyłącznie na kategorie tego budżetu (podział na kilka kategorii = osobne wpisy do cofnięcia) */}
          {!editing && rows.length > 0 && aiOn(app.settings, 'receipts') && (
            <ReceiptScanner
              rows={rows}
              month={month}
              onSave={onReceiptSave}
            />
          )}
        </div>
      </div>
      {/* Miniony miesiąc: podsumowanie od AI (archiwum; generowane automatycznie w nowym miesiącu) */}
      {month < monthKey() && !editing && saved?.length > 0 && aiOn(app.settings, 'budgetSummary') && (
        <div className="mb-3">
          <MonthSummary key={month} month={month} label={monthName(month)} />
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full table-fixed border-collapse text-xs sm:text-sm">
          <colgroup>
            <col />
            <col className="w-[23%] sm:w-[19%]" />
            <col className="w-[21%] sm:w-[17%]" />
            <col className="w-[23%] sm:w-[17%]" />
            {editing && <col className="w-7 sm:w-9" />}
          </colgroup>
          <thead>
            <tr className="bg-[#1f3864] text-white dark:bg-[#22355e]">
              <th className="px-2 py-1.5 text-center font-semibold">Kategoria</th>
              <th className="px-2 py-1.5 text-center font-semibold">Plan</th>
              <th className="px-2 py-1.5 text-center font-semibold">Wydano</th>
              <th className="px-2 py-1.5 text-center font-semibold">Zostało</th>
              {editing && <th aria-label="Usuń" />}
            </tr>
          </thead>
          <tbody className="tabular">
            {/* Pierwszy wiersz: „Z oszczędności” – suma wydatków z konta oszczędnościowego w miesiącu; osobny byt, poza RAZEM */}
            {showSavingsRow && (
              <tr className="border-b border-stone-200 dark:border-white/10" aria-label="Z oszczędności">
                <td className="px-2 py-1 leading-snug break-words sm:py-1.5">
                  Z oszczędności
                  {savingsAccounts.length > 1 && (
                    <select value={savingsAcc.id} onChange={(e) => chooseSavingsAcc(e.target.value)} aria-label="Konto dla wydatków z oszczędności" className="mt-0.5 block h-6 w-full min-w-0 rounded border border-stone-200 bg-transparent px-1 text-[10px] text-stone-500 dark:border-white/10 dark:text-stone-400">
                      {savingsAccounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                  )}
                </td>
                <td className="border-l border-stone-200 px-2 py-1 text-right text-stone-400 sm:py-1.5 dark:border-white/10">—</td>
                <td className="border-l border-stone-200 px-2 py-1 text-right whitespace-nowrap sm:py-1.5 dark:border-white/10">{zl(savingsSpent)}</td>
                <td className="border-l border-stone-200 px-2 py-1 text-right text-stone-400 sm:py-1.5 dark:border-white/10">—</td>
              </tr>
            )}
            {shown.map((r, i) => {
              const left = rowLeft(r);
              return (
                <tr key={r.id} className={`border-b border-stone-200 dark:border-white/10 ${(i + (showSavingsRow ? 1 : 0)) % 2 ? 'bg-stone-50 dark:bg-white/[0.03]' : ''}`}>
                  {editing ? (
                    <>
                      <td className="px-0.5 py-0.5">
                        <input autoFocus={r.id === fresh} className={editInput} value={r.name} placeholder="Nazwa kategorii" onChange={(e) => update(r.id, { name: e.target.value })} aria-label={`Kategoria: ${r.name || 'nowa'}`} />
                        {/* Tylko właściciel: kategoria zmienna / rozliczana z góry (np. Pociągi) – bez sztywnego limitu ze średniej */}
                        {statsOn && !isTransferRow(r) && (
                          <button
                            type="button"
                            onClick={() => update(r.id, { variable: r.variable ? undefined : true })}
                            aria-pressed={!!r.variable}
                            title="Kwota zmienna / opłacana z góry (np. bilety) – bez sugestii sztywnego limitu ze średniej 3 miesięcy"
                            className={`mt-0.5 inline-flex h-5 items-center rounded-full border px-1.5 text-[10px] ${r.variable ? 'border-sky-500 bg-sky-50 text-sky-800 dark:border-sky-400 dark:bg-sky-500/10 dark:text-sky-200' : 'border-stone-200 text-stone-400 dark:border-white/10'}`}
                          >
                            {r.variable ? '✓ zmienna / z góry' : 'zmienna / z góry?'}
                          </button>
                        )}
                        {isTransferRow(r) && (
                          <select
                            value={isTransferRow(r) ? `${r.savings.dir === 'in' ? 'in' : 'out'}|${r.savings.accountId}` : ''}
                            onChange={(e) => {
                              const [dir, accountId] = e.target.value.split('|');
                              update(r.id, { savings: accountId ? { accountId, dir } : undefined });
                            }}
                            aria-label={`Powiązanie z kontem oszczędnościowym: ${r.name || 'nowa'}`}
                            title="Kategoria powiązana z kontem oszczędnościowym – wpisy zmieniają stan konta i nie liczą się do wydatków"
                            className="mt-0.5 h-6 w-full min-w-0 rounded border border-stone-200 bg-white px-1 text-[10px] text-stone-600 dark:border-white/10 dark:bg-neutral-800 dark:text-stone-300"
                          >
                            <option value="">Wydatek (bez konta)</option>
                            {savingsAccounts.map((a) => (
                              <option key={`out${a.id}`} value={`out|${a.id}`}>
                                🏦 − z konta: {a.name}
                              </option>
                            ))}
                            {savingsAccounts.map((a) => (
                              <option key={`in${a.id}`} value={`in|${a.id}`}>
                                🏦 + na konto: {a.name}
                              </option>
                            ))}
                          </select>
                        )}
                      </td>
                      <td className="border-l border-stone-200 px-0.5 py-0.5 dark:border-white/10">
                        <AmountInput value={r.planned} onChange={(v) => update(r.id, { planned: v })} label={`Planowany budżet: ${r.name}`} />
                      </td>
                      <td className="border-l border-stone-200 px-0.5 py-0.5 dark:border-white/10">
                        <AmountInput value={r.spent} onChange={(v) => update(r.id, { spent: v })} label={`Kwota wydana: ${r.name}`} />
                      </td>
                    </>
                  ) : (
                    <>
                      <td className="px-2 py-1 leading-snug break-words [hyphens:auto] sm:py-1.5">
                        {r.name || <span className="text-stone-400">bez nazwy</span>}
                      </td>
                      <td className="border-l border-stone-200 px-2 py-1 text-right whitespace-nowrap sm:py-1.5 dark:border-white/10">{zl(toNum(r.planned))}</td>
                      <td className="border-l border-stone-200 px-2 py-1 text-right whitespace-nowrap sm:py-1.5 dark:border-white/10">{zl(toNum(r.spent))}</td>
                    </>
                  )}
                  <td className={`border-l border-stone-200 px-2 py-0.5 text-right whitespace-nowrap dark:border-white/10 ${leftTone(left)}`}>{zl(left)}</td>
                  {editing && (
                    <td className="py-0.5 text-center">
                      <button
                        type="button"
                        onClick={() => remove(r.id)}
                        aria-label={`Usuń kategorię ${r.name}`}
                        title="Usuń"
                        className="inline-flex h-7 w-7 items-center justify-center rounded text-stone-400 hover:bg-red-50 hover:text-red-600 dark:text-stone-500 dark:hover:bg-red-500/10"
                      >
                        <Trash2 size={14} />
                      </button>
                    </td>
                  )}
                </tr>
              );
            })}
            {shown.length === 0 && (
              <tr>
                <td colSpan={editing ? 5 : 4} className="px-2 py-4 text-center text-stone-500">
                  {editing ? 'Brak kategorii – dodaj pierwszą poniżej.' : 'Brak kategorii – kliknij „Edytuj”, aby je dodać.'}
                </td>
              </tr>
            )}
          </tbody>
          <tfoot className="tabular">
            <tr className="border-t-2 border-[#1f3864] bg-[#dce6f2] font-bold text-[#1f3864] dark:border-blue-400 dark:bg-blue-500/10 dark:text-blue-200">
              <td className="px-2 py-1.5">RAZEM</td>
              <td className="px-2 py-1.5 text-right whitespace-nowrap">{zl(totals.planned)}</td>
              <td className="px-2 py-1.5 text-right whitespace-nowrap">{zl(totals.spent)}</td>
              <td className={`px-2 py-1.5 text-right whitespace-nowrap ${totals.left < -0.004 ? 'text-red-600 dark:text-red-400' : ''}`}>{zl(totals.left)}</td>
              {editing && <td />}
            </tr>
          </tfoot>
        </table>
      </div>

      {editing ? (
        <div className="mt-2 flex flex-wrap items-center gap-1">
          <button type="button" className={linkBtn} onClick={add}>
            <Plus size={14} /> Dodaj kategorię
          </button>
          {prevKey && (
            <button type="button" className={linkBtn} onClick={copyPrev} title={`Kategorie i kwoty planowane z: ${monthName(prevKey)} (wydane = 0,00 zł)`}>
              <Copy size={14} /> Kopiuj plan z poprzedniego miesiąca
            </button>
          )}
          {draft.some((r) => toNum(r.spent) !== 0) && (
            <button type="button" className={linkBtn} onClick={zeroSpent} title="Kwota wydana = 0,00 zł we wszystkich kategoriach">
              <RotateCcw size={14} /> Wyzeruj wydane
            </button>
          )}
          {draft.length > 0 && (
            <button type="button" className={linkBtn} onClick={clear}>
              <Eraser size={14} /> Wyczyść
            </button>
          )}
          <span className="ml-auto text-[11px] text-stone-400">„Zapisz” w prawym górnym rogu zapisuje zmiany</span>
          <PlanMovePanel rows={draft} onApply={applyPlanMove} />
          {change && (
            <div className="mt-1 w-full rounded-lg border border-blue-200 bg-blue-50/60 px-3 py-2 dark:border-blue-500/30 dark:bg-blue-500/10">
              <ChangeSummary change={change} />
              <input
                value={planComment}
                onChange={(e) => setPlanComment(e.target.value)}
                maxLength={160}
                placeholder="Komentarz do zmiany (wymagany), np. premia, przesunięcie na prezent"
                aria-label="Komentarz do zmiany planu"
                aria-invalid={needComment}
                className={`${editInput} mt-1.5 text-base sm:text-xs ${needComment ? 'ring-1 ring-amber-400 dark:ring-amber-500/60' : ''}`}
              />
              {needComment && <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-300">Dodaj komentarz, by zapisać zmianę planu.</p>}
            </div>
          )}
          {monthNotes.length > 0 && (
            <div className="w-full">
              <PlanChanges notes={monthNotes} onEdit={(id, note) => setMonthNotes((list) => list.map((n) => (n.id === id ? { ...n, note } : n)))} onRemove={(id) => setMonthNotes((list) => list.filter((n) => n.id !== id))} />
            </div>
          )}
        </div>
      ) : (
        <>
          {isTemplate && prevKey && (
            <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-blue-200 bg-blue-50/60 px-3 py-2 text-xs text-[#1f3864] dark:border-blue-500/30 dark:bg-blue-500/10 dark:text-blue-200">
              <span className="min-w-0 flex-1">Nowy miesiąc bez planu – przenieść kategorie i kwoty planowane z: {monthName(prevKey)}?</span>
              <button type="button" onClick={applyPrevPlan} className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[#1f3864] px-3 font-semibold text-white hover:bg-[#2a4a80] dark:bg-blue-500 dark:text-neutral-950 dark:hover:bg-blue-400">
                <Copy size={14} /> Kopiuj plan z poprzedniego miesiąca
              </button>
            </div>
          )}
          <PurchasePanel rows={purchaseRows} onAdd={addPurchase} log={log} />
          {/* Paragony: skan → weryfikacja / zapis automatyczny → wydatek; historia z edycją (samouczenie kategorii) */}
          <div className="mt-3">
            <ReceiptsHistory key={receiptsVer} rows={rows} month={month} onAdjust={adjustSpent} />
          </div>
          <RecentEntries entries={entries} rows={rows} onUndo={undoPurchase} />
          <DailyTile rows={rows} month={month} savingsSpent={savingsSpent} entries={entries} />
          {/* Wykresy wydatków (lokalnie, 0 tokenów AI) – zwinięte; u właściciela nad nimi komentarz Trenera z raportu tygodnia */}
          {!isTemplate && <SpendingCharts rows={rows} month={month} log={log} insight={foodInsight} />}
          <p className="mt-2 text-right text-[11px] text-stone-400">
            {isTemplate ? 'Przykładowe kategorie – zmień je w trybie „Edytuj”' : 'Zapis w tej przeglądarce i kopii zapasowej'}
          </p>
        </>
      )}
    </section>
  );
}

// Tryb „Edytuj” budżetu: transfer środków między kategoriami (z → do) albo doładowanie jednej kategorii dodatkowymi
// środkami – zmienia kwoty planowane (jak ręczna zmiana w „Edytuj”, która zostaje) i zapisuje komentarz
function PlanMovePanel({ rows, onApply }) {
  const options = rows.filter((r) => String(r.name || '').trim());
  const [mode, setMode] = useState(null); // null | 'move' | 'topup'
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [msg, setMsg] = useState(null);
  if (options.length === 0) return null;
  const fromRow = options.find((r) => r.id === from);
  const toRow = options.find((r) => r.id === to);
  const value = Math.round(toNum(amount) * 100) / 100;
  const avail = fromRow ? toNum(fromRow.planned) : 0;
  const error =
    mode === 'move' && from && to && from === to ? 'Wybierz dwie różne kategorie' : mode === 'move' && fromRow && value > avail + 0.004 ? `W „${fromRow.name}” zaplanowano tylko ${zl(avail)}` : '';
  const ready = (mode === 'topup' || fromRow) && toRow && value > 0 && note.trim().length >= 3 && !error;
  const pick = (m) => {
    setMode((cur) => (cur === m ? null : m));
    setMsg(null);
  };
  const submit = (e) => {
    e.preventDefault();
    if (!ready) return;
    onApply({ from: mode === 'move' ? from : null, to, amount: value, note: note.trim() });
    setMsg(`${mode === 'move' ? `Przesunięto ${zl(value)}: ${fromRow.name} → ${toRow.name}` : `Doładowano ${toRow.name} o ${zl(value)}`} – „Zapisz”, by zatwierdzić`);
    setAmount('');
    setNote('');
    setMode(null);
  };
  const pill = (m, label, Icon) => (
    <button
      type="button"
      onClick={() => pick(m)}
      aria-pressed={mode === m}
      className={`inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold ${mode === m ? 'border-[#1f3864] bg-[#1f3864] text-white dark:border-blue-400 dark:bg-blue-500 dark:text-neutral-950' : 'border-stone-200 text-[#1f3864] hover:bg-stone-50 dark:border-white/10 dark:text-blue-300 dark:hover:bg-white/5'}`}
    >
      <Icon size={14} /> {label}
    </button>
  );
  const select = (val, set, label, exclude) => (
    <select value={val} onChange={(e) => set(e.target.value)} aria-label={label} className={`${fieldCls} w-full`}>
      <option value="">{label}…</option>
      {options.filter((r) => r.id !== exclude).map((r) => (
        <option key={r.id} value={r.id}>
          {r.name}
        </option>
      ))}
    </select>
  );
  return (
    <div className="mt-1 w-full">
      <div className="flex flex-wrap items-center gap-2">
        {pill('move', 'Transfer środków', ArrowRightLeft)}
        {pill('topup', 'Doładuj kategorię', Plus)}
        {msg && !mode && <span className="text-xs text-emerald-700 dark:text-emerald-400" role="status">{msg}</span>}
      </div>
      {mode && (
        <form onSubmit={submit} className="mt-2 grid grid-cols-2 gap-2 rounded-lg border border-stone-200 bg-stone-50 p-3 dark:border-white/10 dark:bg-white/[0.03]" aria-label={mode === 'move' ? 'Transfer środków między kategoriami' : 'Doładowanie kategorii'}>
          {mode === 'move' ? (
            <>
              {select(from, setFrom, 'Z kategorii', to)}
              {select(to, setTo, 'Do kategorii', from)}
            </>
          ) : (
            <div className="col-span-2">{select(to, setTo, 'Kategoria')}</div>
          )}
          <input value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d,.]/g, ''))} inputMode="decimal" placeholder="Kwota" aria-label={mode === 'move' ? 'Kwota transferu' : 'Kwota doładowania'} className={`${fieldCls} col-span-2 text-base sm:col-span-1 sm:text-sm`} />
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={160}
            placeholder={mode === 'move' ? 'Komentarz (wymagany), np. prezent dla mamy' : 'Komentarz (wymagany), np. premia, zwrot'}
            aria-label="Komentarz do zmiany planu (wymagany)"
            className={`${fieldCls} col-span-2 text-base sm:col-span-1 sm:text-sm`}
          />
          {error && <p className="col-span-2 text-xs text-red-600 dark:text-red-400">{error}</p>}
          <button type="submit" disabled={!ready} className="col-span-2 inline-flex h-10 items-center justify-center gap-1.5 rounded-md bg-[#1f3864] px-4 text-sm font-semibold text-white hover:bg-[#2a4a80] disabled:opacity-50 dark:bg-blue-500 dark:text-neutral-950 dark:hover:bg-blue-400">
            <Check size={16} /> {mode === 'move' ? 'Przesuń' : 'Doładuj'}
          </button>
        </form>
      )}
    </div>
  );
}

const toNum = (v) => {
  const n = Number(String(v ?? '').replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
};

// Pole kwoty w trybie edycji (przecinek dziesiętny, zaznaczenie całości po wejściu)
function AmountInput({ value, onChange, label }) {
  return (
    <input
      className={`${editInput} text-right`}
      value={String(value ?? '').replace('.', ',')}
      inputMode="decimal"
      placeholder="0,00"
      onChange={(e) => onChange(e.target.value.replace(/[^\d,.\-]/g, ''))}
      onFocus={(e) => e.target.select()}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      aria-label={label}
    />
  );
}

const FOOD_DEFAULT = /jedzeni/i;
const fieldCls = 'h-10 min-w-0 rounded-md border border-stone-200 bg-white px-2 text-sm outline-none focus:border-[#1f3864] focus:ring-1 focus:ring-[#1f3864]/30 disabled:opacity-60 dark:border-white/10 dark:bg-neutral-800';
// Kwota: cyfry, przecinek / kropka i minus na początku (zwrot / korekta pomniejsza „wydane”)
const cleanAmount = (v) => v.replace(/[−–]/g, '-').replace(/[^\d,.-]/g, '').replace(/(?!^)-/g, '');

// signed – przycisk „±” (klawiatura numeryczna w telefonie często nie ma minusa): kwota ujemna = zwrot / korekta
function AmountField({ value, onChange, label, className = '', signed = false }) {
  const negative = String(value || '').startsWith('-');
  return (
    <label className={`flex h-10 items-center rounded-md border bg-white pr-2 focus-within:ring-1 dark:bg-neutral-800 ${negative ? 'border-amber-400 focus-within:border-amber-500 focus-within:ring-amber-400/30 dark:border-amber-400/50' : 'border-stone-200 focus-within:border-[#1f3864] focus-within:ring-[#1f3864]/30 dark:border-white/10'} ${className}`}>
      <span className="sr-only">{label}</span>
      {signed && (
        <button
          type="button"
          onClick={(e) => {
            e.preventDefault();
            onChange(negative ? String(value).slice(1) : `-${value || ''}`);
          }}
          title={negative ? 'Zwrot / korekta – dotknij, aby zmienić na wydatek' : 'Zmień na zwrot / korektę (kwota ujemna)'}
          aria-label="Zmień znak kwoty (zwrot / korekta)"
          aria-pressed={negative}
          className={`ml-1 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-sm font-semibold ${negative ? 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300' : 'text-stone-400 hover:bg-stone-100 dark:hover:bg-white/5'}`}
        >
          ±
        </button>
      )}
      <input value={value} onChange={(e) => onChange(cleanAmount(e.target.value))} inputMode="decimal" placeholder="0,00" aria-label={label} className="h-full min-w-0 flex-1 bg-transparent px-2 text-right text-sm tabular outline-none" />
      <span className="text-sm text-stone-500">zł</span>
    </label>
  );
}

// Szybki zakup: kategoria (domyślnie „Jedzenie…”), kwota paragonu, notatka; „Podziel zakup” – części paragonu do innych
// kategorii, odejmowane od kwoty głównej (podsumowanie na żywo, suma części ≤ kwota paragonu)
function PurchasePanel({ rows, onAdd, log = null }) {
  const options = rows.filter((r) => String(r.name || '').trim());
  const [categoryId, setCategoryId] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  // Statystyki wydatków (właściciel albo włączone w Ustawieniach): przełącznik „Zachcianka”, zdarzenia wydatków;
  // notatka wymagana – właściciel zawsze, inni wg ustawienia
  const { on: isOwner, requireNote } = useExpenseStats();
  const { actions } = useApp();
  // Zachcianka: 'none' | 'partial' | 'full'; null – podpowiedź ze słownika (dopóki nie wybrano ręcznie)
  const [impulseMode, setImpulseMode] = useState(null);
  const [impulsePart, setImpulsePart] = useState('');
  const [impulseNote, setImpulseNote] = useState('');
  const [msg, setMsg] = useState(null);
  const [split, setSplit] = useState(null); // null – bez podziału; [{ key, id, amount }]
  // Kwota ujemna: „Zwrot kaucji” – notatka niewymagana, w statystykach odejmowana od napojów
  const [depositFlag, setDepositFlag] = useState(false);
  const fallback = (options.find((r) => FOOD_DEFAULT.test(r.name)) || options[0])?.id || '';
  const selected = options.some((r) => r.id === categoryId) ? categoryId : fallback;
  const mainName = options.find((r) => r.id === selected)?.name || '';
  const total = toNum(amount);
  const extra = (split || []).filter((p) => toNum(p.amount) > 0 && options.some((r) => r.id === p.id));
  const extraSum = Math.round(extra.reduce((s, p) => s + toNum(p.amount), 0) * 100) / 100;
  const remainder = Math.round((total - extraSum) * 100) / 100;
  const over = extra.length > 0 && extraSum > total + 0.004;
  // Słownik zachcianek (0 tokenów): podpowiedź z notatki i nazwy kategorii, dopóki nie przełączono ręcznie
  // Słownik (0 tokenów): same słowa zachcianek → Całość, z innymi produktami → Częściowo; kategoria bez notatki – jak notatka
  const hinted = isOwner ? (note.trim() ? impulseLevel(note) : impulseLevel(mainName)) : 'none';
  const mode = impulseMode ?? hinted;
  const partAmount = toNum(impulsePart);
  const partError = isOwner && mode === 'partial' && total > 0 ? (!(partAmount > 0) ? 'Wpisz kwotę zachcianki większą od 0' : partAmount > total + 0.004 ? `Kwota zachcianki nie może przekraczać kwoty wydatku (${zl(total)})` : '') : '';
  const deposit = depositFlag && total < 0;
  const impulseTotal = !isOwner || total <= 0 || mode === 'none' ? 0 : mode === 'full' ? total : partError ? 0 : Math.round(partAmount * 100) / 100;

  useEffect(() => {
    if (!msg) return undefined;
    const t = setTimeout(() => setMsg(null), 4500);
    return () => clearTimeout(t);
  }, [msg]);

  const otherId = (taken) => (options.find((r) => r.id !== selected && !taken.includes(r.id)) || options.find((r) => r.id !== selected) || options[0])?.id || '';
  const addSplitRow = () => setSplit((list) => [...(list || []), { key: newRowId(), id: otherId((list || []).map((p) => p.id)), amount: '' }]);
  const toggleSplit = () => (split ? setSplit(null) : setSplit([{ key: newRowId(), id: otherId([]), amount: '' }]));
  const updateSplit = (key, patch) => setSplit((list) => list.map((p) => (p.key === key ? { ...p, ...patch } : p)));
  const removeSplit = (key) => setSplit((list) => {
    const next = list.filter((p) => p.key !== key);
    return next.length ? next : null;
  });

  const submit = (e) => {
    e.preventDefault();
    if (!selected) return setMsg({ error: true, text: 'Najpierw dodaj kategorię w tabeli.' });
    if (!total) return setMsg({ error: true, text: 'Wpisz kwotę zakupu (z minusem – zwrot / korekta).' });
    if (total < 0 && extra.length) return setMsg({ error: true, text: 'Korektę (kwotę ujemną) wpisz bez podziału na kategorie.' });
    if (over) return setMsg({ error: true, text: `Suma podziału (${zl(extraSum)}) przekracza kwotę paragonu (${zl(total)}).` });
    if (requireNote && !deposit && !note.trim()) return setMsg({ error: true, text: 'Dodaj krótką notatkę – np. co i gdzie kupione.' });
    const parts = [{ id: selected, amount: remainder }, ...extra.map((p) => ({ id: p.id, amount: toNum(p.amount) }))];
    const eventId = isOwner ? `ev${newRowId()}` : '';
    if (partError && mode === 'partial') return setMsg({ error: true, text: partError });
    // Kwota zachcianki rozdzielona na części zakupu (najpierw kategoria główna) – suma części bez zmian
    const shares = allocateImpulse(parts, impulseTotal);
    const iNote = mode === 'partial' ? impulseNote.trim().slice(0, 80) : '';
    const used = new Set();
    const noteText = deposit ? `Zwrot kaucji${note.trim() ? ` – ${note.trim()}` : ''}` : note;
    const res = onAdd(parts, null, noteText, isOwner ? (p) => {
      // dopasowanie części (addPurchase zaokrągla kwoty i pomija zerowe) – każda część tylko raz
      const i = parts.findIndex((x, k) => !used.has(k) && x.id === p.id && Math.abs(Math.round(Number(x.amount) * 100) / 100 - p.amount) < 0.005);
      if (i >= 0) used.add(i);
      const v = shares[i] || 0;
      return { eventId, impulse: v > 0, impulseAmount: v, ...(iNote && v > 0 ? { impulseNote: iNote } : {}), ...(deposit ? { deposit: true } : {}) };
    } : deposit ? { deposit: true } : null);
    if (!res) return undefined;
    if (isOwner) {
      recordExpense({
        id: eventId,
        kind: 'manual',
        category: res.parts.map((p) => p.name).join(', '),
        amount: total,
        note: String(noteText).trim().slice(0, 80),
        isImpulse: impulseTotal > 0,
        impulseAmount: impulseTotal,
        ...(iNote ? { impulseNote: iNote } : {}),
        // Pozycje jak w paragonie: przy „Częściowo” osobno część zachcianki (z „Co było zachcianką?”) i potrzeby
        items: res.parts.flatMap((p, i) => {
          const v = shares[i] || 0;
          const rest = Math.round((p.amount - v) * 100) / 100;
          return [...(v > 0 ? [{ name: iNote || note.trim(), amount: v, category: p.name, isImpulse: true }] : []), ...(rest > 0 ? [{ name: note.trim(), amount: rest, category: p.name, isImpulse: false }] : [])];
        }),
      });
    }
    // Lista zakupów: produkty z notatki, których zapomniano odhaczyć – odhaczane same (jak przy paragonie)
    if (isOwner && !deposit && total > 0 && note.trim()) {
      const text = note.trim();
      openShoppingItems()
        .then(async ({ items, store }) => {
          const hit = noteListMatches(text, items.filter((x) => !x.done));
          const n = await markShoppingDone(store, hit.map((x) => x.id));
          if (n) actions.notify(`Lista zakupów: odhaczono ${hit.slice(0, 4).map((x) => `„${x.title}”`).join(', ')}${hit.length > 4 ? ` i ${hit.length - 4} więcej` : ''} z notatki zakupu`, 'success');
        })
        .catch(() => {});
    }
    setAmount('');
    setNote('');
    setImpulseMode(null);
    setImpulsePart('');
    setImpulseNote('');
    setSplit(null);
    setDepositFlag(false);
    setMsg({
      error: false,
      text: deposit ? `Zwrot kaucji ${zl(total)} w „${res.name}”${res.left !== null ? ` · pozostało ${zl(res.left)}` : ''}` : total < 0 ? `Korekta ${zl(total)} w „${res.name}”${res.left !== null ? ` · pozostało ${zl(res.left)}` : ''}` : `${res.parts.length > 1 ? `Dodano ${zl(total)}: ${res.parts.map((p) => `${p.name} ${zl(p.amount)}`).join(' · ')}` : `Dodano ${zl(total)} do „${res.name}”${res.left !== null ? ` · pozostało ${zl(res.left)}` : ''}`}${res.transfer ? ` · odjęto z konta ${res.account ? `„${res.account}”` : 'oszczędnościowego'} (poza budżetem miesięcznym)` : ''}`,
    });
    return undefined;
  };

  return (
    <form onSubmit={submit} className="mt-3 rounded-lg border border-stone-200 bg-stone-50 p-3 dark:border-white/10 dark:bg-white/[0.03]" aria-label="Dodaj zakup">
      <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold tracking-wide text-[#1f3864] uppercase dark:text-blue-300">
        <ShoppingBag size={14} /> Dodaj zakup
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)_7.5rem] gap-2 sm:grid-cols-[minmax(0,1fr)_9rem_auto]">
        <select value={selected} onChange={(e) => setCategoryId(e.target.value)} disabled={options.length === 0} aria-label="Kategoria zakupu" className={fieldCls}>
          {options.length === 0 && <option value="">Brak kategorii</option>}
          {options.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
        <AmountField value={amount} onChange={setAmount} label="Kwota zakupu (z minusem – zwrot / korekta)" signed />
        <button
          type="submit"
          disabled={options.length === 0}
          className="order-2 col-span-2 inline-flex h-10 items-center justify-center gap-1.5 rounded-md bg-[#1f3864] px-4 text-sm font-semibold text-white hover:bg-[#2a4a80] disabled:opacity-50 sm:order-1 sm:col-span-1 dark:bg-blue-500 dark:text-neutral-950 dark:hover:bg-blue-400"
        >
          <Plus size={16} /> Dodaj do wydanych
        </button>
        <div className="order-1 col-span-2 space-y-2 sm:order-2 sm:col-span-3">
          {total < 0 && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setDepositFlag((v) => !v)}
                aria-pressed={deposit}
                title="Zwrot kaucji za butelki / puszki – bez notatki; w statystykach odejmowany od wydatków na napoje"
                className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs font-semibold ${deposit ? 'border-emerald-500 bg-emerald-50 text-emerald-800 dark:border-emerald-400 dark:bg-emerald-500/10 dark:text-emerald-200' : 'border-stone-300 text-stone-500 hover:bg-white dark:border-white/20 dark:text-stone-400 dark:hover:bg-white/5'}`}
              >
                <Recycle size={13} /> {deposit ? '✓ Zwrot kaucji' : 'Zwrot kaucji?'}
              </button>
            </div>
          )}
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={80}
            placeholder={deposit ? 'Notatka (opcjonalnie), np. Biedronka' : requireNote ? 'Notatka (wymagana), np. Biedronka – obiad' : 'Notatka (opcjonalnie), np. Biedronka'}
            aria-label="Notatka do zakupu"
            aria-required={requireNote && !deposit}
            className="h-9 w-full min-w-0 rounded-md border border-stone-200 bg-white px-2 text-sm outline-none focus:border-[#1f3864] focus:ring-1 focus:ring-[#1f3864]/30 dark:border-white/10 dark:bg-neutral-800"
          />
          {isOwner && (
            <div className="flex flex-wrap items-center gap-1.5" aria-label="Zachcianka">
              {/* Zachcianka: Nie / Częściowo / Całość (podpowiedź ze słownika, zawsze do zmiany) */}
              <span className="ml-auto inline-flex shrink-0 items-center gap-1.5">
                <span className="text-[11px] font-semibold text-stone-500">Zachcianka{impulseMode === null && hinted !== 'none' ? ' · podp.' : ''}</span>
                <span className="inline-flex rounded-full border border-stone-200 bg-white p-0.5 dark:border-white/10 dark:bg-neutral-800" role="radiogroup" aria-label="Zachcianka">
                  {[
                    ['none', 'Nie'],
                    ['partial', 'Częściowo'],
                    ['full', 'Całość'],
                  ].map(([v, l]) => (
                    <button key={v} type="button" role="radio" aria-checked={mode === v} onClick={() => setImpulseMode(v)} className={`h-6 rounded-full px-2 text-[11px] font-semibold ${mode === v ? (v === 'none' ? 'bg-stone-200 text-stone-800 dark:bg-white/15 dark:text-stone-100' : 'bg-pink-500 text-white dark:bg-pink-400 dark:text-neutral-950') : 'text-stone-500 dark:text-stone-400'}`}>
                      {l}
                    </button>
                  ))}
                </span>
              </span>
            </div>
          )}
          {isOwner && mode === 'partial' && (
            <div className="space-y-1" aria-label="Zachcianka częściowa">
              <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-2">
                <input value={impulsePart} onChange={(e) => setImpulsePart(e.target.value)} inputMode="decimal" placeholder="Kwota zach." aria-label="Kwota zachcianki (zł)" aria-invalid={!!partError} className={`h-8 min-w-0 rounded-md border bg-white px-2 text-sm dark:bg-neutral-800 ${partError && impulsePart ? 'border-red-400' : 'border-stone-200 dark:border-white/10'}`} />
                <input value={impulseNote} onChange={(e) => setImpulseNote(e.target.value)} maxLength={80} placeholder="Co było zachcianką? (opcjonalnie)" aria-label="Co było zachcianką?" className="h-8 min-w-0 rounded-md border border-stone-200 bg-white px-2 text-sm dark:border-white/10 dark:bg-neutral-800" />
              </div>
              <p className={`text-[11px] tabular ${partError && impulsePart ? 'text-red-600 dark:text-red-400' : 'text-stone-500 dark:text-stone-400'}`} role="status">
                {partError && impulsePart ? partError : total > 0 ? `Potrzeby: ${zl(Math.max(0, total - (partAmount || 0)))} · Zachcianka: ${zl(partAmount || 0)}` : 'Najpierw wpisz kwotę wydatku'}
              </p>
            </div>
          )}
          <button
            type="button"
            onClick={toggleSplit}
            disabled={options.length < 2}
            aria-expanded={!!split}
            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-dashed border-stone-300 px-3 text-xs font-semibold text-[#1f3864] hover:bg-white disabled:opacity-50 dark:border-white/20 dark:text-blue-300 dark:hover:bg-white/5"
          >
            <Split size={14} /> {split ? 'Anuluj podział' : 'Podziel zakup'}
          </button>
          {split && (
            <div className="space-y-2 rounded-md border border-stone-200 bg-white p-2 dark:border-white/10 dark:bg-neutral-900" aria-label="Podział zakupu">
              {split.map((p, i) => (
                <div key={p.key} className="grid grid-cols-[minmax(0,1fr)_6.5rem_auto] gap-2">
                  <select value={p.id} onChange={(e) => updateSplit(p.key, { id: e.target.value })} aria-label={`Kategoria części ${i + 1}`} className={fieldCls}>
                    {options.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                  <AmountField value={p.amount} onChange={(v) => updateSplit(p.key, { amount: v })} label={`Kwota części ${i + 1}`} />
                  <button type="button" onClick={() => removeSplit(p.key)} aria-label={`Usuń część ${i + 1}`} className="inline-flex h-10 w-8 items-center justify-center rounded-md text-stone-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-500/10">
                    <X size={14} />
                  </button>
                </div>
              ))}
              <button type="button" onClick={addSplitRow} className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-white/5">
                <Plus size={14} /> Dodaj kolejną kategorię
              </button>
              <p role="status" className={`text-xs tabular ${over ? 'font-semibold text-red-600 dark:text-red-400' : 'text-stone-600 dark:text-stone-300'}`}>
                {over
                  ? `Suma części ${zl(extraSum)} przekracza kwotę paragonu ${zl(total)} o ${zl(extraSum - total)}.`
                  : `W kategorii głównej (${mainName}) zostanie: ${zl(remainder)} (${zl(total)} − ${zl(extraSum)})`}
              </p>
            </div>
          )}
        </div>
      </div>
      {msg && (
        <p role="status" className={`mt-2 flex items-center gap-1.5 text-xs ${msg.error ? 'text-red-600 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'}`}>
          {!msg.error && <Check size={14} />} {msg.text}
        </p>
      )}
    </form>
  );
}

const RECENT_KEY = 'wealth-app-budget-recent-open';
const atLabel = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

// Ostatnie wpisy z „Dodaj zakup” (10 najnowszych w miesiącu), domyślnie zwinięte; × cofa wpis
function RecentEntries({ entries, rows, onUndo }) {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(RECENT_KEY) === '1';
    } catch {
      return false;
    }
  });
  const toggle = () => {
    setOpen((o) => {
      try {
        localStorage.setItem(RECENT_KEY, o ? '0' : '1');
      } catch {
        // brak localStorage
      }
      return !o;
    });
  };
  const names = Object.fromEntries(rows.map((r) => [r.id, r.name]));
  const shown = entries.slice(0, 10);
  return (
    <div className="mt-2 rounded-lg border border-stone-200 dark:border-white/10">
      <button type="button" onClick={toggle} aria-expanded={open} className="flex w-full items-center gap-1.5 px-3 py-2 text-left text-xs font-semibold tracking-wide text-[#1f3864] uppercase dark:text-blue-300">
        <History size={14} /> Ostatnie wpisy
        <span className="font-normal normal-case text-stone-500 dark:text-stone-400">({entries.length})</span>
        <ChevronDown size={16} className={`ml-auto text-stone-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <ul className="border-t border-stone-200 dark:border-white/10">
          {shown.length === 0 && <li className="px-3 py-2 text-xs text-stone-500">Brak wpisów w tym miesiącu – dodane zakupy pojawią się tutaj.</li>}
          {shown.map((e) => (
            <li key={e.id} className="flex items-center gap-2 border-b border-stone-100 px-3 py-1.5 text-xs last:border-0 dark:border-white/5">
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium text-stone-700 dark:text-stone-200">
                  {names[e.rowId] || e.name}
                  {e.note && <span className="font-normal text-stone-500 dark:text-stone-400"> · {e.note}</span>}
                </span>
                <span className="block text-[11px] text-stone-400">{atLabel(e.at)}</span>
              </span>
              <span className="shrink-0 font-semibold tabular">{zl(e.amount)}</span>
              <button
                type="button"
                onClick={() => onUndo(e.id)}
                aria-label={`Cofnij wpis ${zl(e.amount)} – ${names[e.rowId] || e.name}`}
                title="Cofnij wpis (odejmij od wydanych)"
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-stone-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-500/10"
              >
                <X size={14} />
              </button>
            </li>
          ))}
          {entries.length > shown.length && <li className="px-3 py-1.5 text-[11px] text-stone-400">+ {entries.length - shown.length} starszych wpisów</li>}
        </ul>
      )}
    </div>
  );
}

// Opis zmiany planu: zasilenie / zmniejszenie łącznego budżetu i przesunięcia między kategoriami
function ChangeSummary({ change, compact = false }) {
  const t = change.total;
  const head = t > 0.004 ? `Zasilenie budżetu +${zl(t)}` : t < -0.004 ? `Zmniejszenie budżetu −${zl(-t)}` : 'Przesunięcie w ramach budżetu';
  const tone = t > 0.004 ? 'text-emerald-700 dark:text-emerald-400' : t < -0.004 ? 'text-amber-700 dark:text-amber-400' : 'text-[#1f3864] dark:text-blue-300';
  const moves = change.moves || [];
  return (
    <div className="text-xs">
      <span className={`inline-flex items-center gap-1 font-semibold ${tone}`}>
        <ArrowRightLeft size={13} /> {head}
      </span>
      <ul className={`mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-stone-600 dark:text-stone-300 ${compact ? 'text-[11px]' : ''}`}>
        {moves.map((m, i) => (
          <li key={i} className="tabular">
            {m.from && m.to ? `${m.from} → ${m.to}` : m.to ? `+ ${m.to} (dodatkowe środki)` : `− ${m.from} (zdjęte z budżetu)`} <span className="font-semibold">{zl(m.amount)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// Historia zmian planu w miesiącu (zwinięta); komentarz można dopisać lub poprawić później
const PLAN_OPEN_KEY = 'wealth-app-budget-plan-changes-open';
function PlanChanges({ notes, onEdit, onRemove }) {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(PLAN_OPEN_KEY) === '1';
    } catch {
      return false;
    }
  });
  const toggle = () =>
    setOpen((o) => {
      try {
        localStorage.setItem(PLAN_OPEN_KEY, o ? '0' : '1');
      } catch {
        // brak localStorage
      }
      return !o;
    });
  const [edit, setEdit] = useState(null); // { id, text }
  const commit = () => {
    if (edit) onEdit(edit.id, edit.text.trim().slice(0, 160) || undefined);
    setEdit(null);
  };
  return (
    <div className="mt-2 rounded-lg border border-stone-200 dark:border-white/10">
      <button type="button" onClick={toggle} aria-expanded={open} className="flex w-full items-center gap-1.5 px-3 py-2 text-left text-xs font-semibold tracking-wide text-[#1f3864] uppercase dark:text-blue-300">
        <ArrowRightLeft size={14} /> Zmiany planu
        <span className="font-normal normal-case text-stone-500 dark:text-stone-400">({notes.length})</span>
        <ChevronDown size={16} className={`ml-auto text-stone-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <ul className="border-t border-stone-200 dark:border-white/10">
          {notes.map((n) => (
            <li key={n.id} className="flex items-start gap-2 border-b border-stone-100 px-3 py-1.5 last:border-0 dark:border-white/5">
              <div className="min-w-0 flex-1">
                <ChangeSummary change={n} compact />
                {edit?.id === n.id ? (
                  <input
                    autoFocus
                    value={edit.text}
                    maxLength={160}
                    onChange={(e) => setEdit({ id: n.id, text: e.target.value })}
                    onBlur={commit}
                    onKeyDown={(e) => (e.key === 'Enter' ? commit() : e.key === 'Escape' && setEdit(null))}
                    placeholder="Komentarz do zmiany"
                    aria-label="Komentarz do zmiany planu"
                    className={`${editInput} mt-1 text-base sm:text-xs`}
                  />
                ) : (
                  <button type="button" onClick={() => setEdit({ id: n.id, text: n.note || '' })} className="mt-0.5 flex max-w-full items-start gap-1 text-left text-xs" title="Edytuj komentarz">
                    <MessageSquareText size={13} className="mt-px shrink-0 text-stone-400" />
                    {n.note ? <span className="break-words text-stone-700 dark:text-stone-200">{n.note}</span> : <span className="text-stone-400">Dodaj komentarz</span>}
                  </button>
                )}
                <span className="block text-[11px] text-stone-400">{atLabel(n.at)}</span>
              </div>
              <button
                type="button"
                onClick={() => onRemove(n.id)}
                aria-label="Usuń wpis z historii zmian planu"
                title="Usuń z historii (plan bez zmian)"
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-stone-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-500/10"
              >
                <X size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const plDays = (n) => (n === 1 ? 'dzień' : 'dni');

// Kafelek dzienny: ile dni zostało do końca miesiąca i ile średnio można wydawać dziennie na jedzenie
// Wynik miesiąca („Na co dzień”): kwoty wydane w kategoriach inwestycyjnych (typ „Inwestycje” albo nazwa, np.
// Inwestycje, S&P 500, ETF, IKE / IKZE, akcje, obligacje) minus wydatki „Z oszczędności” – na plusie zysk, na minusie strata
const INVEST_RE = /inwest|s\s*&\s*p|sp\s?500|\betf|\bik(e|ze)\b|akcj|obligac/i;
const isInvestRow = (r) => !isTransferRow(r) && (r.type === 'Inwestycje' || INVEST_RE.test(String(r.name || '')));

function DailyTile({ rows, month, savingsSpent = 0, entries = [] }) {
  const named = rows.filter((r) => String(r.name || '').trim());
  const [pick, setPickState] = useState(() => {
    try {
      return localStorage.getItem(DAILY_KEY) || '';
    } catch {
      return '';
    }
  });
  const setPick = (name) => {
    setPickState(name);
    try {
      localStorage.setItem(DAILY_KEY, name);
    } catch {
      // brak localStorage – wybór nie zostanie zapamiętany
    }
  };
  const row = named.find((r) => r.name === pick) || defaultFoodRow(rows);
  // Wydane dzisiaj (bieżący miesiąc): wpisy z „Dodaj zakup” i paragonów z dzisiejszą datą – bez „Z oszczędności”
  // i kategorii-transferów; osobno kwota w wybranej kategorii
  const todayLocal = new Date().toLocaleDateString('sv');
  const transferIds = new Set(rows.filter(isTransferRow).map((r) => r.id));
  const todayEntries = month === monthKey() ? entries.filter((e) => e && e.rowId !== '__savings' && !transferIds.has(e.rowId) && e.at && new Date(e.at).toLocaleDateString('sv') === todayLocal) : [];
  const todayTotal = Math.round(todayEntries.reduce((sum, e) => sum + (Number(e.amount) || 0), 0) * 100) / 100;
  const todayRow = row ? Math.round(todayEntries.filter((e) => e.rowId === row.id).reduce((sum, e) => sum + (Number(e.amount) || 0), 0) * 100) / 100 : 0;
  const investRows = named.filter(isInvestRow);
  const result = Math.round((investRows.reduce((sum, r) => sum + toNum(r.spent), 0) - savingsSpent) * 100) / 100;
  // Dzień zamknięty: dzisiejsze zadanie „Spisać wydatki” (tytuł z „wydatk…”) odhaczone w Zadaniach – średnia od jutra,
  // prognoza z dzisiejszym dniem jako pełnym (wspólny stan z wykresami wydatków)
  const { cloud } = useApp();
  const dayClose = useDayClose(cloud?.enabled ? cloud.user?.id : null, month === monthKey());
  const pace = spendingPace(row, month, new Date(), entries, { minDays: 1, closedToday: dayCloseFlag(dayClose) });
  if (!row) return null;
  const closedToday = !!dayClose?.closed;
  const d = dailyAllowance(row, month, new Date(), { closedToday });
  const over = d.left < -0.004;
  return (
    <div className="mt-3 rounded-lg border border-stone-200 p-3 dark:border-white/10" role="region" aria-label="Statystyka dzienna">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-[#1f3864] uppercase dark:text-blue-300">
          <CalendarDays size={14} /> Na co dzień
        </span>
        <select
          value={row.name}
          onChange={(e) => setPick(e.target.value)}
          aria-label="Kategoria do statystyki dziennej"
          className="h-8 max-w-[60%] rounded-md border border-stone-200 bg-white px-2 text-xs outline-none focus:border-[#1f3864] dark:border-white/10 dark:bg-neutral-800"
        >
          {named.map((r) => (
            <option key={r.id} value={r.name}>
              {r.name}
            </option>
          ))}
        </select>
      </div>
      {d.past ? (
        <p className="text-sm">
          Miesiąc zakończony – w kategorii <strong>{row.name}</strong> {over ? 'przekroczono plan o ' : 'zostało '}
          <strong className={over ? 'text-red-600 dark:text-red-400' : ''}>{zl(Math.abs(d.left))}</strong>.
        </p>
      ) : closedToday && d.daysLeft === 0 ? (
        <p className="text-sm">Dzień zamknięty – to był ostatni dzień miesiąca. W kategorii „{row.name}” {over ? 'przekroczono plan o ' : 'zostało '}<strong className={over ? 'text-red-600 dark:text-red-400' : ''}>{zl(Math.abs(d.left))}</strong>.</p>
      ) : over ? (
        <p className="text-sm">
          Do końca miesiąca {d.daysLeft === 1 ? 'pozostał' : 'pozostało'} <strong>{d.daysLeft} {plDays(d.daysLeft)}</strong>. Budżet na „{row.name}” jest już przekroczony o{' '}
          <strong className="text-red-600 dark:text-red-400">{zl(-d.left)}</strong>.
        </p>
      ) : (
        <p className="text-sm leading-relaxed">
          Do końca miesiąca {d.daysLeft === 1 ? 'pozostał' : 'pozostało'} <strong>{d.daysLeft} {plDays(d.daysLeft)}</strong>. Na „{row.name}” możesz wydawać średnio{' '}
          <strong className="text-lg text-[#1f3864] tabular dark:text-blue-300">{zl(d.perDay)}</strong> dziennie{closedToday ? ' od jutra' : ''}.
        </p>
      )}
      {closedToday && (
        <p className="mt-1 inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-800 dark:bg-emerald-500/10 dark:text-emerald-300" aria-label="Dzień zamknięty">
          ✓ Dzień zamknięty – „{dayClose.title}” odhaczone: średnia od jutra, prognozy z dzisiejszym dniem
        </p>
      )}
      {month === monthKey() && (
        <p className="mt-1.5 text-sm tabular" aria-label="Wydane dzisiaj">
          Dzisiaj wydano: <strong>{zl(todayTotal)}</strong>
          {todayTotal > 0 && todayRow !== todayTotal && <span className="text-xs text-stone-500 dark:text-stone-400"> (w tym „{row.name}” {zl(todayRow)})</span>}
          {todayTotal === 0 && <span className="text-xs text-stone-400"> – brak wpisów</span>}
        </p>
      )}
      <p className="mt-1 text-[11px] text-stone-500 tabular dark:text-stone-400">
        Pozostało {zl(d.left)} z {zl(d.planned)} · plan na cały miesiąc to średnio {zl(d.planPerDay)} dziennie ({d.daysInMonth} dni)
      </p>
      {pace && (
        <p className={`mt-1 text-[11px] tabular ${pace.over ? 'text-amber-700 dark:text-amber-400' : 'text-stone-500 dark:text-stone-400'}`} aria-label="Tempo wydatków">
          {pace.over ? '⚠️ ' : ''}
          {pace.mode === 'pace' ? `${pace.early ? 'Wstępnie: p' : 'P'}rzy obecnym tempie wydasz na „${row.name}” ok. ${zl(pace.projected)}` : `Prognoza na koniec miesiąca dla „${row.name}”: ${zl(pace.projected)}`}
          {pace.planned > 0 ? (pace.over ? ` – o ${zl(pace.diff)} ponad plan` : pace.mode === 'pace' ? ` – w planie (${zl(pace.planned)})` : toNum(row.spent) >= pace.planned - 0.004 ? ' – opłacone zgodnie z planem' : ` – opłata stała / jednorazowa (plan ${zl(pace.planned)})`) : ''}
        </p>
      )}
      {(investRows.length > 0 || savingsSpent > 0) && (
        <p className="mt-1.5 text-[11px] text-stone-400 tabular dark:text-stone-500" aria-label="Wynik miesiąca" title={`${investRows.length ? investRows.map((r) => `${r.name} ${zl(toNum(r.spent))}`).join(' + ') : 'Inwestycje 0,00 zł'}${savingsSpent > 0 ? ` − Z oszczędności ${zl(savingsSpent)}` : ''}`}>
          {result >= 0 ? 'Zysk miesięczny' : 'Strata miesięczna'}:{' '}
          <span className={result >= 0 ? 'text-emerald-600/80 dark:text-emerald-400/70' : 'text-red-500/80 dark:text-red-400/70'}>
            {result >= 0 ? '+' : '−'}
            {zl(Math.abs(result))}
          </span>
        </p>
      )}
    </div>
  );
}
