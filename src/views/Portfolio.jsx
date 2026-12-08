import { useMemo, useState } from 'react';
import { ArrowLeftRight, ChevronDown, ChevronRight, ChevronUp, Coins, History, Info, LineChart, MinusSquare, Pencil, PlusSquare, SlidersHorizontal, Table2, TrendingDown } from 'lucide-react';
import { useApp } from '../state/AppContext.jsx';
import { PORTFOLIO_CATEGORIES, buildPortfolioRows, groupRows } from '../lib/portfolioTable.js';
import { ACCOUNT_TYPES } from '../lib/constants.js';
import { formatDate, formatMoney, formatNumber, formatPLN, formatPercent, signClass } from '../lib/format.js';
import { Card, Dropdown, EmptyState, Modal, Segmented } from '../components/ui.jsx';
import { DividendsModal, InstrumentEditModal, PriceChartModal, ShortsModal } from '../components/portfolio/RowModals.jsx';
import { aiOn } from '../lib/aiFeatures.js';
import WeeklyReviewCard from '../components/dashboard/WeeklyReviewCard.jsx';
import { useHeldShorts } from '../lib/shortsClient.js';
import { shortPct } from '../lib/shorts.js';

const PREFS_KEY = 'wealth-app-portfolio-filters';
const VIEW_KEY = 'wealth-app-portfolio-mobile-view';

function readMobileView() {
  try {
    return localStorage.getItem(VIEW_KEY) === 'cards' ? 'cards' : 'table';
  } catch {
    return 'table';
  }
}

// Liczby w tabeli jak we wzorcu: kropka dziesiętna, spacja tysięcy („1 397.20”), jednostka w nagłówku kolumny
const dotFormatter = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const unitFormatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 });
const fmt2 = (v) => (Number.isFinite(v) ? dotFormatter.format(v).replace(/,/g, ' ') : '—');
const pct2 = (v) => (Number.isFinite(v) ? fmt2(v * 100) : '—');
// Bez zbędnych zer na końcu: „88.9”, „0”, „117.81”
const trim = (text) => (text.includes('.') ? text.replace(/\.?0+$/, '') : text);
const pctTrim = (v) => (Number.isFinite(v) ? trim(pct2(v)) : '—');
const units = (v) => (Number.isFinite(v) ? unitFormatter.format(v).replace(/,/g, ' ') : '—');
// Nagłówek sekcji: kwoty z przecinkiem bez separatora tysięcy („5545,86”, „6800”), procenty jak we wzorcu
const hAmount = (v) => trim((Number(v) || 0).toFixed(2)).replace('.', ',');
const hPctComma = (v) => `${trim(((Number(v) || 0) * 100).toFixed(2)).replace('.', ',')}%`;
const hPctDot = (v) => `${trim(((Number(v) || 0) * 100).toFixed(2))}%`;

function readPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) || 'null');
    // Wolne środki kont inwestycyjnych były dawniej w kategorii „Konta gotówkowe” – zapisany filtr przenosi się na obie
    if (Array.isArray(p?.categories) && p.categories.includes('CASH') && !p.categories.includes('FREE_CASH') && !p.freeCashV2) p.categories = [...p.categories, 'FREE_CASH'];
    // Nowa kategoria „Surowce i krypto” (BETA) – w zapisanym filtrze domyślnie widoczna
    if (Array.isArray(p?.categories) && !p.altV1 && !p.categories.includes('ALT')) p.categories = [...p.categories, 'ALT'];
    return p;
  } catch {
    return null;
  }
}

// Okres inwestycji w dniach od pierwszego zakupu / wpłaty
export function holdingDays(since, today = new Date()) {
  if (!since) return null;
  const [y, m, d] = since.split('-').map(Number);
  const start = new Date(y, m - 1, d);
  const end = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.max(0, Math.round((end - start) / 86400000));
}

// Średni okres inwestycji ważony wartością pozycji
function weightedDays(rows) {
  let w = 0;
  let s = 0;
  for (const r of rows) {
    const d = holdingDays(r.since);
    if (d === null || !(r.value > 0)) continue;
    w += r.value;
    s += r.value * d;
  }
  return w > 0 ? Math.round(s / w) : null;
}

function CheckRow({ checked, onChange, label, color, count }) {
  return (
    <label className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm hover:bg-stone-100 dark:hover:bg-white/5">
      <input type="checkbox" className="h-4 w-4 accent-blue-600" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {color && <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: color }} />}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count !== undefined && <span className="text-xs text-stone-400 tabular">{count}</span>}
    </label>
  );
}

function Signed({ value, kind = 'pln', digits = 2 }) {
  if (value === null || value === undefined || !Number.isFinite(value)) return <span className="text-stone-400">—</span>;
  return <span className={signClass(value)}>{kind === 'pct' ? formatPercent(value, { sign: true, digits }) : formatPLN(value, { sign: true })}</span>;
}

// Wartość z kolorem i strzałką (jak w tabeli wzorcowej): ^ 1.99 / v -7.72
function Arrowed({ value, trimZeros = false }) {
  if (value === null || value === undefined || !Number.isFinite(value)) return <span className="text-stone-400">—</span>;
  const Icon = value > 0 ? ChevronUp : value < 0 ? ChevronDown : null;
  return (
    <span className={`inline-flex w-full items-center justify-between gap-1 ${signClass(value)}`}>
      <span className="w-3">{Icon && <Icon size={13} strokeWidth={2.5} />}</span>
      <span>{trimZeros ? pctTrim(value) : pct2(value)}</span>
    </span>
  );
}

// Kolorowa liczba w nagłówku sekcji
function Colored({ value, children }) {
  return <span className={value > 0 ? 'text-emerald-600 dark:text-emerald-400' : value < 0 ? 'text-red-600 dark:text-red-400' : ''}>{children}</span>;
}

const COLS = [
  { key: 'name', label: 'Walor' },
  { key: 'ops', label: 'Operacje' },
  { key: 'day', label: 'Zmiana dzienna* [%]' },
  { key: 'qty', label: 'Liczba jednostek' },
  { key: 'avg', label: 'Śr. cena zakupu [PLN]' },
  { key: 'price', label: 'Cena aktualna [PLN]' },
  { key: 'period', label: 'Okres inwestycji' },
  { key: 'value', label: 'Wartość waloru [PLN]' },
  { key: 'share', label: 'Udział w wartości portfela [%]' },
  { key: 'rate', label: 'Stopa zwrotu [%]' },
  { key: 'gain', label: 'Zysk [PLN]' },
];

const cell = 'border-l border-stone-200 px-2 py-1 text-right whitespace-nowrap dark:border-white/10';

function sectionCost(g) {
  return g.rows.reduce((sum, r) => sum + (Number(r.cost) || 0), 0);
}

// Pełny opis sekcji (podpowiedź po najechaniu): „Akcje GPW (9), wartość: …, zysk: …, wartość zakupu: …, zysk dzienny: …, zwrot: …”
function sectionTitle(g) {
  return `${g.label} (${g.rows.length}), wartość: ${hAmount(g.value)}, zysk: ${hAmount(g.gain)}, wartość zakupu: ${hAmount(sectionCost(g))}, zysk dzienny: ${hAmount(g.dayChange)}, zwrot: ${hPctComma(g.gainPct)}, zmiana dzienna: ${hPctDot(g.dayPct)}, udział: ${hPctDot(g.share)}`;
}

export default function PortfolioView({ onNavigate }) {
  const { state } = useApp();
  const rows = useMemo(() => buildPortfolioRows(state), [state]);
  const saved = useMemo(readPrefs, []);
  const allCats = PORTFOLIO_CATEGORIES.map((c) => c.id);
  const allAccs = state.accounts.map((a) => a.id);
  const [categories, setCategories] = useState(() => (saved?.categories || allCats).filter((c) => allCats.includes(c)));
  const [hiddenAccounts, setHiddenAccounts] = useState(() => saved?.hiddenAccounts || []);
  const [collapsed, setCollapsed] = useState(() => saved?.collapsed || {});
  // Uproszczona tabela (Filtruj portfel → „Uproszczona wersja”): 4 kolumny mieszczące się na ekranie telefonu
  const [simple, setSimple] = useState(() => !!saved?.simple);
  const [menuFor, setMenuFor] = useState(null);
  const [opsFor, setOpsFor] = useState(null);
  // Telefon: tabela przewijana w poziomie (przypięta kolumna „Walor”) albo karty
  const [mobileView, setMobileViewState] = useState(readMobileView);
  const setMobileView = (v) => {
    setMobileViewState(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
      window.dispatchEvent(new CustomEvent('wealth-app-prefs-changed', { detail: { key: VIEW_KEY } }));
    } catch {
      // brak localStorage – wybór widoku nie zostanie zapamiętany
    }
  };
  const [divFor, setDivFor] = useState(null);
  const [shortsFor, setShortsFor] = useState(null);
  const [chartFor, setChartFor] = useState(null);
  const [editInst, setEditInst] = useState(null);

  const accounts = allAccs.filter((id) => !hiddenAccounts.includes(id));
  const data = useMemo(() => groupRows(rows, { categories, accounts }), [rows, categories, accounts]);
  const present = new Set(rows.map((r) => r.category));
  const counts = Object.fromEntries(PORTFOLIO_CATEGORIES.map((c) => [c.id, rows.filter((r) => r.category === c.id).length]));
  const presentCats = PORTFOLIO_CATEGORIES.filter((c) => present.has(c.id));
  const activeFilters = presentCats.filter((c) => !categories.includes(c.id)).length + hiddenAccounts.length;
  const visibleRows = data.groups.flatMap((g) => g.rows);
  const totalDays = weightedDays(visibleRows);
  // „Cały Portfel” jak fundusz: jednostka startuje od 100 zł i rośnie o prostą stopę zwrotu
  // (zysk / koszt zakupu widocznych pozycji – bez zawyżeń przy dużych wpłatach na końcu okresu)
  const fundReturn = data.gainPct;
  const unitPrice = 100 * (1 + fundReturn);
  const fundUnits = unitPrice > 0 ? data.total / unitPrice : null;
  const shorts = useHeldShorts(state); // krótkie pozycje KNF ≥ 0,5% na spółkach z portfela (ikona z czerwoną kropką)
  // Rejestr KNF obejmuje tylko akcje z GPW – ikona przy spółkach notowanych w Warszawie
  const gpwStock = useMemo(() => {
    const out = {};
    for (const i of state.instruments || []) {
      const sym = String(i.yahooSymbol || '').toUpperCase();
      if (i.kind !== 'ETF' && !/^ETF/i.test(i.ticker || '') && (sym ? sym.endsWith('.WA') : String(i.currency || 'PLN') === 'PLN')) out[i.id] = true;
    }
    return out;
  }, [state.instruments]);
  const multiAccount = useMemo(() => {
    const seen = {};
    for (const r of rows) if (r.instrumentId) seen[r.instrumentId] = (seen[r.instrumentId] || 0) + 1;
    return seen;
  }, [rows]);

  const persist = (patch) => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ categories, hiddenAccounts, collapsed, simple, freeCashV2: true, altV1: true, ...patch }));
      // Zgłoszenie zmiany do synchronizacji z chmurą – bez tego przy kolejnym uruchomieniu wracało stare ustawienie z chmury
      window.dispatchEvent(new CustomEvent('wealth-app-prefs-changed', { detail: { key: PREFS_KEY } }));
    } catch {
      // brak localStorage – filtr nie zostanie zapamiętany
    }
  };
  const apply = (cats, hidden) => {
    setCategories(cats);
    setHiddenAccounts(hidden);
    persist({ categories: cats, hiddenAccounts: hidden });
  };
  const toggleCat = (id, on) => apply(on ? [...new Set([...categories, id])] : categories.filter((c) => c !== id), hiddenAccounts);
  const toggleAcc = (id, on) => apply(categories, on ? hiddenAccounts.filter((x) => x !== id) : [...hiddenAccounts, id]);
  const allOn = activeFilters === 0;

  const setCollapsedAll = (next) => {
    setCollapsed(next);
    persist({ collapsed: next });
  };
  const toggleSection = (id) => setCollapsedAll({ ...collapsed, [id]: !collapsed[id] });
  const allCollapsed = data.groups.length > 0 && data.groups.every((g) => collapsed[g.id]);

  // Edycja po kliknięciu nazwy (bez ikony ołówka): walor → okno edycji, wolne środki → ustawienia kont
  const onEditRow = (r) => (r.instrumentId ? () => setEditInst(r.instrumentId) : r.account && onNavigate ? () => onNavigate('settings/accounts') : null);

  return (
    <div className="space-y-3">
      {/* Pasek: filtr · zwijanie sekcji · widok (telefon) */}
      <div className="flex flex-wrap items-center gap-1.5">
        <Dropdown label="Filtruj portfel" icon={SlidersHorizontal} badge={activeFilters || null}>
          <div className="space-y-3">
            <div className="flex flex-wrap gap-1.5">
              {[
                { label: 'Wszystko', cats: allCats },
                { label: 'Akcje i ETF', cats: ['STOCK_PL', 'STOCK_FOREIGN', 'ETF_PL', 'ETF_FOREIGN'] },
                { label: 'Portfel inwestycyjny', cats: ['STOCK_PL', 'STOCK_FOREIGN', 'ETF_PL', 'ETF_FOREIGN', 'FREE_CASH'] },
                { label: 'Poduszka finansowa', cats: ['BONDS', 'CASH'] },
              ].map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => apply(p.cats, [])}
                  className="rounded-full border border-stone-200 px-3 py-1 text-xs font-medium hover:bg-stone-100 dark:border-white/10 dark:hover:bg-white/5"
                >
                  {p.label}
                </button>
              ))}
            </div>
            <div>
              <div className="mb-1 px-2 text-[11px] font-semibold tracking-wide text-stone-500 uppercase">Kategorie</div>
              {presentCats.map((c) => (
                <CheckRow key={c.id} checked={categories.includes(c.id)} onChange={(v) => toggleCat(c.id, v)} label={c.label} count={counts[c.id]} />
              ))}
            </div>
            <div className="border-t border-stone-100 pt-2 dark:border-white/5">
              <div className="mb-1 px-2 text-[11px] font-semibold tracking-wide text-stone-500 uppercase">Konta</div>
              {state.accounts.map((a) => (
                <CheckRow key={a.id} checked={!hiddenAccounts.includes(a.id)} onChange={(v) => toggleAcc(a.id, v)} label={a.name} color={ACCOUNT_TYPES[a.type]?.color} />
              ))}
            </div>
            <div className="border-t border-stone-100 pt-2 dark:border-white/5">
              <CheckRow
                checked={simple}
                onChange={(v) => {
                  setSimple(v);
                  persist({ simple: v });
                }}
                label="Uproszczona wersja (bez przewijania)"
              />
            </div>
            {!allOn && (
              <button type="button" onClick={() => apply(allCats, [])} className="w-full rounded-lg bg-stone-100 py-2 text-xs font-medium hover:bg-stone-200 dark:bg-white/5 dark:hover:bg-white/10">
                Pokaż wszystko
              </button>
            )}
          </div>
        </Dropdown>
        <button
          type="button"
          onClick={() => setCollapsedAll(allCollapsed ? {} : Object.fromEntries(data.groups.map((g) => [g.id, true])))}
          className="inline-flex h-9 items-center gap-1 rounded-lg px-2 text-sm text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-white/5"
        >
          {allCollapsed ? <ChevronRight size={15} /> : <ChevronDown size={15} />} {allCollapsed ? 'Rozwiń' : 'Zwiń'}
          <span className="hidden sm:inline">sekcje</span>
        </button>
        <div className="ml-auto md:hidden">
          <Segmented
            size="sm"
            value={mobileView}
            onChange={setMobileView}
            ariaLabel="Widok portfela na telefonie"
            options={[
              { value: 'table', label: 'Tabela' },
              { value: 'cards', label: 'Karty' },
            ]}
          />
        </div>
      </div>

      {data.groups.length === 0 ? (
        <Card>
          <EmptyState icon={Table2} title="Nic nie zaznaczono" description="Otwórz „Filtruj portfel” i zaznacz kategorie lub konta." />
        </Card>
      ) : (
        <section className="min-w-0 overflow-hidden rounded-xl border border-stone-300 bg-white shadow-sm dark:border-white/10 dark:bg-neutral-900">
          {/* Tabela – desktop (układ wzorowany na profesjonalnym widoku portfela) */}
          {simple && (
            <div className={mobileView === 'table' ? 'block' : 'hidden md:block'}>
              <SimpleTable data={data} collapsed={collapsed} toggleSection={toggleSection} shorts={shorts} onRow={setMenuFor} />
            </div>
          )}
          <div className={`${simple ? 'hidden' : mobileView === 'table' ? 'block md:block' : 'hidden md:block'} overflow-x-auto overscroll-x-contain`}>
            <table className="w-full min-w-[1040px] border-collapse text-[12px] tabular md:min-w-[1120px] md:text-[13px]">
              <thead>
                <tr className="bg-[#0d1b2e] text-white">
                  {COLS.map((c) => (
                    <th
                      key={c.key}
                      className={`border-l border-white/10 px-2 py-2.5 text-center align-top text-[12px] leading-tight font-bold first:border-l-0 ${c.key === 'name' ? 'sticky left-0 z-10 w-[10.5rem] bg-[#0d1b2e] sm:w-[17rem]' : ''}`}
                    >
                      {c.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {/* Cały Portfel */}
                <tr className="border-b-2 border-stone-300 bg-stone-200 text-[15px] font-semibold dark:border-white/15 dark:bg-neutral-800">
                  <td className="sticky left-0 z-10 bg-stone-200 px-3 py-2 text-left dark:bg-neutral-800">Cały Portfel</td>
                  <td className={cell} />
                  <td className={`${cell} ${signClass(data.dayPct)}`}>{pct2(data.dayPct)}</td>
                  <td className={cell}>
                    <span className="inline-flex items-center gap-1">
                      {units(Math.round((fundUnits ?? 0) * 100) / 100)}
                      <span title="Liczba jednostek portfela = wartość / cena jednostki (portfel liczony jak fundusz, start 100 zł)">
                        <Info size={13} className="text-amber-500" aria-label="Jednostki portfela" />
                      </span>
                    </span>
                  </td>
                  <td className={cell} />
                  <td className={cell} title="Cena jednostki portfela (start = 100)">
                    {fmt2(unitPrice)}
                  </td>
                  <td className={cell} title="Średni okres ważony wartością pozycji (dni)">
                    {totalDays ?? '—'}
                  </td>
                  <td className={cell}>{fmt2(data.total)}</td>
                  <td className={cell}>100</td>
                  <td className={`${cell} ${signClass(fundReturn)}`}>
                    <span className="inline-flex items-center gap-1">
                      {pct2(fundReturn)}
                      <span title="Stopa zwrotu: zysk / koszt zakupu widocznych pozycji (wartość + wypłaty − wpłaty na kapitale zaangażowanym)">
                        <Info size={13} className="text-amber-500" aria-label="Stopa zwrotu ważona czasem" />
                      </span>
                    </span>
                  </td>
                  <td className={`${cell} ${signClass(data.gain)}`}>{fmt2(data.gain)}</td>
                </tr>
              </tbody>
              {data.groups.map((g) => {
                const isOpen = !collapsed[g.id];
                const Toggle = isOpen ? MinusSquare : PlusSquare;
                return (
                  <tbody key={g.id}>
                    {/* Pas sekcji: jedna linia, podsumowania w kolumnach (wartość, udział, stopa, zysk, zmiana dzienna) */}
                    <tr
                      className="cursor-pointer border-y-2 border-stone-300 bg-stone-100 font-semibold hover:bg-stone-200/70 dark:border-white/15 dark:bg-[#232323] dark:hover:bg-[#2a2a2a]"
                      onClick={() => toggleSection(g.id)}
                      title={sectionTitle(g)}
                    >
                      <td className="sticky left-0 z-10 max-w-[10.5rem] bg-stone-100 py-2 pr-2 pl-3 text-left whitespace-nowrap sm:max-w-[17rem] dark:bg-[#232323]">
                        <div className="flex items-center gap-1.5 overflow-hidden">
                          <Toggle size={14} className="shrink-0 text-stone-500" aria-hidden />
                          <span className="truncate text-[12px] md:text-[14px]">
                            {g.label} ({g.rows.length})
                          </span>
                        </div>
                      </td>
                      <td className={cell} />
                      <td className={cell} title={`Zysk dzienny: ${fmt2(g.dayChange)} zł`}>
                        <Arrowed value={g.dayPct} />
                      </td>
                      <td className={cell} />
                      <td className={cell} />
                      <td className={cell} />
                      <td className={cell}>{weightedDays(g.rows) ?? '—'}</td>
                      <td className={cell}>{fmt2(g.value)}</td>
                      <td className={cell}>{pct2(g.share)}</td>
                      <td className={cell}>{g.gainPct !== null && g.gainPct !== undefined ? <Arrowed value={g.gainPct} /> : '—'}</td>
                      <td className={`${cell} ${signClass(g.gain ?? 0)}`}>{fmt2(g.gain ?? 0)}</td>
                    </tr>
                    {isOpen &&
                      g.rows.map((r, idx) => {
                        const days = holdingDays(r.since);
                        const isSecurity = !!r.instrumentId;
                        const stripe = idx % 2 ? 'bg-stone-50 dark:bg-[#1c1c1c]' : 'bg-white dark:bg-neutral-900';
                        return (
                          <tr key={r.id} className={`group border-b border-stone-200 hover:bg-blue-50/60 dark:border-white/5 dark:hover:bg-white/[0.05] ${stripe}`}>
                            <td className={`sticky left-0 z-10 max-w-[10.5rem] py-1.5 pr-2 pl-0 text-left shadow-[2px_0_0_rgba(0,0,0,0.06)] sm:max-w-[17rem] ${stripe} group-hover:bg-blue-50 dark:group-hover:bg-neutral-800`}>
                              <div className="flex items-center gap-2">
                                <span className="h-5 w-[3px] shrink-0" style={{ background: r.account ? ACCOUNT_TYPES[r.account.type]?.color : '#a3a29b' }} />
                                <div
                                  className={`min-w-0 truncate text-[13px] md:text-[14px] ${onEditRow(r) ? 'cursor-pointer hover:text-blue-700 dark:hover:text-blue-300' : ''}`}
                                  title={`${r.sub || ''}${r.account ? ` · ${r.account.name}` : ''}${onEditRow(r) ? ` – kliknij, by ${isSecurity ? 'edytować walor' : 'przejść do ustawień konta'}` : ''}`}
                                  onClick={onEditRow(r) || undefined}
                                >
                                  {isSecurity && r.sub && r.sub.toUpperCase() !== r.name.toUpperCase() ? `${r.sub} (${r.name})` : r.name}
                                  {isSecurity && multiAccount[r.instrumentId] > 1 && <span className="ml-1.5 text-[11px] text-stone-500">· {r.account?.name.split(' – ')[0]}</span>}
                                </div>
                              </div>
                            </td>
                            <td className="border-l border-stone-200 px-1.5 py-1 dark:border-white/10">
                              <RowActions
                                row={r}
                                onHistory={r.ops?.length ? () => setOpsFor(r) : null}
                                onDividends={isSecurity ? () => setDivFor(r) : null}
                                onShorts={isSecurity && gpwStock[r.instrumentId] ? () => setShortsFor(r) : null}
                                shorts={shorts[r.instrumentId]}
                                onChart={isSecurity ? () => setChartFor(r) : null}
                              />
                            </td>
                            <td className={cell}>
                              <Arrowed value={r.dayPct} />
                            </td>
                            <td className={cell}>{r.quantity ? units(r.quantity) : '—'}</td>
                            <td className={cell}>{r.avgPricePLN ? fmt2(r.avgPricePLN) : '—'}</td>
                            <td className={cell} title={r.currency && r.currency !== 'PLN' && r.price ? formatMoney(r.price, r.currency) : undefined}>
                              {r.currentPricePLN ? fmt2(r.currentPricePLN) : '—'}
                            </td>
                            <td className={cell}>{days ?? '—'}</td>
                            <td className={cell}>{fmt2(r.value)}</td>
                            <td className={cell}>{pct2(r.share)}</td>
                            <td className={cell}>{r.gainPct !== null && r.gainPct !== undefined ? <Arrowed value={r.gainPct} trimZeros /> : <span className="text-stone-400">—</span>}</td>
                            <td className={`${cell} ${r.gain !== null && r.gain !== undefined ? signClass(r.gain) : ''}`}>{r.gain !== null && r.gain !== undefined ? fmt2(r.gain) : '—'}</td>
                          </tr>
                        );
                      })}
                  </tbody>
                );
              })}
              <tfoot>
                <tr className="border-t-2 border-stone-300 bg-stone-100 text-[14px] font-semibold italic dark:border-white/15 dark:bg-neutral-800">
                  <td className="sticky left-0 z-10 bg-stone-100 px-3 py-2 text-left dark:bg-neutral-800">Razem ({data.count})</td>
                  <td className={cell} />
                  <td className={`${cell} ${signClass(data.dayPct)}`}>{pct2(data.dayPct)}</td>
                  <td className={cell}>---</td>
                  <td className={cell}>---</td>
                  <td className={cell}>---</td>
                  <td className={cell}>{totalDays ?? '---'}</td>
                  <td className={cell}>{fmt2(data.total)}</td>
                  <td className={cell}>---</td>
                  <td className={`${cell} ${signClass(data.gainPct)}`}>{pct2(data.gainPct)}</td>
                  <td className={`${cell} ${signClass(data.gain)}`}>{fmt2(data.gain)}</td>
                </tr>
              </tfoot>
            </table>
          </div>

          {/* Lista – mobile */}
          <div className={mobileView === 'cards' ? 'md:hidden' : 'hidden'}>
            <div className="flex items-start justify-between gap-3 bg-[#0d1b2e] px-4 py-3 text-white">
              <div>
                <div className="text-sm font-semibold">Cały Portfel</div>
                <div className="text-[11px] text-white/70 tabular">
                  dziś {formatPercent(data.dayPct, { sign: true })} · zwrot {formatPercent(data.gainPct, { sign: true })} · {totalDays ?? '—'} dni
                </div>
              </div>
              <div className="text-right tabular">
                <div className="text-sm font-semibold">{formatPLN(data.total)}</div>
                <div className="text-[11px] text-white/80">{formatPLN(data.gain, { sign: true })}</div>
              </div>
            </div>
            {data.groups.map((g) => {
              const isOpen = !collapsed[g.id];
              const Toggle = isOpen ? MinusSquare : PlusSquare;
              return (
                <div key={g.id} className="border-b border-stone-200 last:border-0 dark:border-white/10">
                  <button type="button" onClick={() => toggleSection(g.id)} title={sectionTitle(g)} className="block w-full bg-stone-100 px-4 py-2 text-left dark:bg-[#232323]">
                    <div className="flex items-center gap-2">
                      <Toggle size={15} className="shrink-0 text-stone-500" />
                      <span className="min-w-0 flex-1 truncate text-sm font-semibold">
                        {g.label} ({g.rows.length})
                      </span>
                      <span className="shrink-0 text-sm font-semibold tabular">{formatPLN(g.value)}</span>
                    </div>
                    <div className="mt-0.5 flex gap-2.5 overflow-hidden pl-6 text-[11px] whitespace-nowrap tabular">
                      <span className={signClass(g.gain ?? 0)}>{formatPLN(g.gain ?? 0, { sign: true })}</span>
                      <span>
                        zwrot <Colored value={g.gainPct}>{formatPercent(g.gainPct ?? 0, { sign: true })}</Colored>
                      </span>
                      <span>
                        dziś <Colored value={g.dayPct}>{formatPercent(g.dayPct, { sign: true })}</Colored>
                      </span>
                      <span className="text-stone-500">udz. {formatPercent(g.share, { digits: 1 })}</span>
                    </div>
                  </button>
                  {isOpen && (
                    <ul className="divide-y divide-stone-100 dark:divide-white/5">
                      {g.rows.map((r) => (
                        <li key={r.id}>
                          <button type="button" onClick={() => r.ops?.length && setOpsFor(r)} className="flex w-full items-start gap-3 px-4 py-2.5 text-left">
                            <span className="mt-0.5 h-8 w-1 shrink-0 rounded" style={{ background: r.account ? ACCOUNT_TYPES[r.account.type]?.color : '#a3a29b' }} />
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-sm font-medium">{r.name}</div>
                              <div className="truncate text-[11px] text-stone-500">
                                {r.quantity && r.avgPricePLN ? `${units(r.quantity)} szt. · ${fmt2(r.avgPricePLN)} → ${fmt2(r.currentPricePLN)} zł · ` : ''}
                                {holdingDays(r.since) === null ? '' : `${holdingDays(r.since)} dni`}
                              </div>
                            </div>
                            <div className="text-right tabular">
                              <div className="text-sm font-semibold">{formatPLN(r.value)}</div>
                              <div className="text-[11px]">
                                <Signed value={r.gain} /> <Signed value={r.gainPct} kind="pct" digits={1} />
                              </div>
                            </div>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
            <div className="flex justify-between bg-stone-100 px-4 py-3 text-sm font-semibold italic tabular dark:bg-neutral-800">
              <span>Razem ({data.count})</span>
              <span>{formatPLN(data.total)}</span>
            </div>
          </div>
        </section>
      )}
      <details className="text-[11px] text-stone-500 dark:text-stone-500">
        <summary className="cursor-pointer select-none hover:text-stone-700 dark:hover:text-stone-300">Objaśnienia kolumn i ikon</summary>
        <p className="mt-1">
        * Zmiana dzienna względem poprzedniego zamknięcia; dla obligacji i oszczędności – odsetki za 1 dzień. Ceny w PLN po bieżącym kursie walut; śr. cena zakupu zawiera prowizje i przewalutowanie. Okres inwestycji w dniach od
        pierwszego zakupu lub wpłaty. Operacje: historia operacji, dywidendy, krótkie pozycje (KNF), notowania; kliknięcie nazwy waloru – edycja; strzałki oznaczają przewalutowanie. Kupno i sprzedaż – w Rejestrze operacji.
        </p>
      </details>

      {/* Przegląd tygodnia (AI) */}
      {aiOn(state.settings, 'weeklyReview') && <WeeklyReviewCard />}

      <Modal open={!!opsFor} onClose={() => setOpsFor(null)} title={`Operacje: ${opsFor?.name || ''}`}>
        {opsFor && (
          <div className="space-y-2">
            <div className="text-xs text-stone-500">
              {opsFor.account?.name || '—'} · {opsFor.ops.length} operacji · w portfelu od {formatDate(opsFor.since)}
            </div>
            <ul className="max-h-[55vh] divide-y divide-stone-100 overflow-y-auto rounded-xl border border-stone-200 dark:divide-white/5 dark:border-white/10">
              {opsFor.ops.map((o, i) => (
                <li key={`${o.date}-${i}`} className="flex items-start gap-3 px-3 py-2 text-sm">
                  <div className="w-20 shrink-0 text-xs text-stone-500 tabular">{formatDate(o.date)}</div>
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">{o.type}</div>
                    <div className="truncate text-[11px] text-stone-500">
                      {o.quantity ? `${formatNumber(o.quantity, 4)} × ${formatMoney(o.price, o.currency || 'PLN')}` : ''}
                      {o.quantity && o.note ? ' · ' : ''}
                      {o.note}
                    </div>
                  </div>
                  <div className={`shrink-0 font-semibold tabular ${signClass(o.amount)}`}>{formatPLN(o.amount, { sign: true })}</div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Modal>

      <DividendsModal row={divFor} onClose={() => setDivFor(null)} />
      <Modal open={!!menuFor} onClose={() => setMenuFor(null)} title={menuFor ? (menuFor.sub && menuFor.instrumentId ? `${menuFor.name} · ${menuFor.sub}` : menuFor.name) : ''}>
        {menuFor && <RowMenu row={menuFor} shorts={shorts[menuFor.instrumentId]} gpw={!!gpwStock[menuFor.instrumentId]} close={() => setMenuFor(null)} open={{ ops: setOpsFor, div: setDivFor, shorts: setShortsFor, chart: setChartFor, edit: (r) => onEditRow(r)?.() }} />}
      </Modal>
      <ShortsModal row={shortsFor} info={shortsFor ? shorts[shortsFor.instrumentId] : null} onClose={() => setShortsFor(null)} />
      <PriceChartModal row={chartFor} onClose={() => setChartFor(null)} />
      <InstrumentEditModal key={editInst || 'none'} instrumentId={editInst} onClose={() => setEditInst(null)} />
    </div>
  );
}

// Puste miejsce zamiast niedostępnej ikony – ikony w kolejnych wierszach stoją w równych kolumnach
function Slot({ show, children }) {
  return show ? children : <span className="inline-block w-[21px]" />;
}

// Pasek ikon przy walorze: historia, dywidendy, krótkie pozycje (KNF), notowania + wskaźnik przewalutowania (edycja – kliknięcie nazwy)
function RowActions({ row, onHistory, onDividends, onShorts, shorts, onChart }) {
  const ops = row.ops || [];
  const hasIncome = ops.some((o) => /Dywidenda|Kupon|Odsetki/.test(o.type));
  const fx = (row.fxFees || 0) > 0;
  const btn = 'relative rounded p-[3px] text-stone-700 hover:bg-stone-200 hover:text-blue-700 dark:text-stone-300 dark:hover:bg-white/10 dark:hover:text-blue-300';
  return (
    <div className="flex items-center gap-px">
      <Slot show={!!onHistory}>
        <button type="button" className={btn} onClick={onHistory} title={`Historia transakcji (${ops.length})`} aria-label={`Historia transakcji ${row.name}`}>
          <History size={15} />
        </button>
      </Slot>
      <Slot show={!!onDividends}>
        <button type="button" className={btn} onClick={onDividends} title={hasIncome ? 'Dywidendy – otrzymane i stopa od kosztu' : 'Dywidendy (brak wypłat)'} aria-label={`Dywidendy ${row.name}`}>
          <Coins size={15} className={hasIncome ? '' : 'opacity-40'} />
          {hasIncome && <span className="absolute top-0.5 right-0.5 h-1.5 w-1.5 rounded-full bg-red-600" />}
        </button>
      </Slot>
      <Slot show={!!onShorts}>
        <button type="button" className={btn} onClick={onShorts} title={shorts ? `Krótkie pozycje (KNF): ${shortPct(shorts.total)}` : 'Krótkie pozycje (KNF) – brak'} aria-label={`Krótkie pozycje ${row.name}`}>
          <TrendingDown size={15} className={shorts ? '' : 'opacity-40'} />
          {shorts && <span className="absolute top-0.5 right-0.5 h-1.5 w-1.5 rounded-full bg-red-600" />}
        </button>
      </Slot>
      <Slot show={!!onChart}>
        <button type="button" className={btn} onClick={onChart} title="Wykres notowań" aria-label={`Wykres ${row.name}`}>
          <LineChart size={15} />
        </button>
      </Slot>
      {fx && <ArrowLeftRight size={12} className="ml-1 text-stone-400" aria-label={`Przewalutowanie ${fmt2(row.fxFees)} zł`} />}
    </div>
  );
}

// ── Uproszczona wersja tabeli (Filtruj portfel → „Uproszczona wersja”): 4 kolumny na szerokość telefonu, bez
// przewijania w poziomie. Walor · Wartość · Zysk (stopa + zł) · Dziś; dotknięcie pozycji – menu akcji.
const SIMPLE_GRID = 'grid grid-cols-[minmax(0,1fr)_4.9rem_4.5rem_3.4rem] items-center gap-x-1.5';
const fmtVal = (v) => (Number.isFinite(v) ? (Math.abs(v) >= 10000 ? fmt2(Math.round(v)).replace(/\.00$/, '') : fmt2(v)) : '—');
const pctSigned = (v) => (Number.isFinite(v) ? `${v > 0 ? '+' : ''}${pct2(v)}%` : '—');

function SimpleTable({ data, collapsed, toggleSection, shorts, onRow }) {
  return (
    <div className="text-[12px] tabular" aria-label="Portfel – wersja uproszczona">
      <div className={`${SIMPLE_GRID} bg-[#0d1b2e] px-3 py-2 text-[11px] font-bold text-white`}>
        <span>Walor</span>
        <span className="text-right">Wartość [zł]</span>
        <span className="text-right">Zysk</span>
        <span className="text-right">Dziś</span>
      </div>
      <div className={`${SIMPLE_GRID} border-b-2 border-stone-300 bg-stone-200 px-3 py-2 font-semibold dark:border-white/15 dark:bg-neutral-800`}>
        <span className="truncate text-[13px]">Cały Portfel</span>
        <span className="text-right">{fmtVal(data.total)}</span>
        <span className="text-right leading-tight">
          <span className={`block ${signClass(data.gainPct)}`}>{pctSigned(data.gainPct)}</span>
          <span className={`block text-[10px] font-normal ${signClass(data.gain)}`}>{fmtVal(data.gain)}</span>
        </span>
        <span className={`text-right ${signClass(data.dayPct)}`}>{pctSigned(data.dayPct)}</span>
      </div>
      {data.groups.map((g) => {
        const isOpen = !collapsed[g.id];
        const Toggle = isOpen ? MinusSquare : PlusSquare;
        return (
          <div key={g.id}>
            <button type="button" onClick={() => toggleSection(g.id)} title={sectionTitle(g)} className={`${SIMPLE_GRID} w-full border-b border-stone-300 bg-stone-100 px-3 py-1.5 text-left font-semibold dark:border-white/15 dark:bg-[#232323]`}>
              <span className="flex min-w-0 items-center gap-1.5">
                <Toggle size={13} className="shrink-0 text-stone-500" aria-hidden />
                <span className="truncate">
                  {g.label} ({g.rows.length})
                </span>
              </span>
              <span className="text-right">{fmtVal(g.value)}</span>
              <span className={`text-right ${signClass(g.gainPct ?? 0)}`}>{g.gainPct !== null && g.gainPct !== undefined ? pctSigned(g.gainPct) : '—'}</span>
              <span className={`text-right ${signClass(g.dayPct)}`}>{pctSigned(g.dayPct)}</span>
            </button>
            {isOpen &&
              g.rows.map((r, idx) => {
                const sec = !!r.instrumentId;
                const hasGain = r.gain !== null && r.gain !== undefined;
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => onRow(r)}
                    className={`${SIMPLE_GRID} w-full border-b border-stone-200 px-3 py-1.5 text-left hover:bg-blue-50/60 dark:border-white/5 dark:hover:bg-white/[0.05] ${idx % 2 ? 'bg-stone-50 dark:bg-[#1c1c1c]' : 'bg-white dark:bg-neutral-900'}`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="h-7 w-[3px] shrink-0" style={{ background: r.account ? ACCOUNT_TYPES[r.account.type]?.color : '#a3a29b' }} />
                      <span className="min-w-0 leading-tight">
                        <span className="flex items-center gap-1 font-semibold">
                          <span className="truncate">{r.name}</span>
                          {sec && shorts[r.instrumentId] && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-red-600" title={`Krótkie pozycje (KNF): ${shortPct(shorts[r.instrumentId].total)}`} />}
                        </span>
                        <span className="block truncate text-[10px] text-stone-500 dark:text-stone-400">{sec ? (r.sub && r.sub.toUpperCase() !== r.name.toUpperCase() ? r.sub : `udział ${pct2(r.share)}%`) : r.account?.name || ''}</span>
                      </span>
                    </span>
                    <span className="text-right">{fmtVal(r.value)}</span>
                    <span className="text-right leading-tight">
                      <span className={`block ${hasGain ? signClass(r.gainPct ?? 0) : 'text-stone-400'}`}>{r.gainPct !== null && r.gainPct !== undefined ? pctSigned(r.gainPct) : '—'}</span>
                      {hasGain && <span className={`block text-[10px] ${signClass(r.gain)}`}>{fmtVal(r.gain)}</span>}
                    </span>
                    <span className={`text-right ${sec ? signClass(r.dayPct ?? 0) : 'text-stone-400'}`}>{sec && Number.isFinite(r.dayPct) ? pctSigned(r.dayPct) : '—'}</span>
                  </button>
                );
              })}
          </div>
        );
      })}
    </div>
  );
}

// Menu akcji pozycji w wersji uproszczonej (te same okna co ikony w pełnej tabeli)
function RowMenu({ row, shorts, gpw, close, open }) {
  const sec = !!row.instrumentId;
  const items = [
    row.ops?.length && { label: `Historia transakcji (${row.ops.length})`, icon: History, run: () => open.ops(row) },
    sec && { label: 'Dywidendy', icon: Coins, run: () => open.div(row) },
    sec && gpw && { label: shorts ? `Krótkie pozycje (KNF): ${shortPct(shorts.total)}` : 'Krótkie pozycje (KNF) – brak', icon: TrendingDown, run: () => open.shorts(row), dot: !!shorts },
    sec && { label: 'Wykres notowań', icon: LineChart, run: () => open.chart(row) },
    { label: sec ? 'Edytuj walor' : 'Ustawienia konta', icon: Pencil, run: () => open.edit(row) },
  ].filter(Boolean);
  return (
    <div className="space-y-1">
      {items.map((it) => (
        <button
          key={it.label}
          type="button"
          onClick={() => {
            close();
            it.run();
          }}
          className="flex w-full items-center gap-3 rounded-lg px-2 py-2.5 text-left text-sm hover:bg-stone-100 dark:hover:bg-white/5"
        >
          <span className="relative">
            <it.icon size={17} className="text-stone-600 dark:text-stone-300" />
            {it.dot && <span className="absolute -top-0.5 -right-0.5 h-1.5 w-1.5 rounded-full bg-red-600" />}
          </span>
          {it.label}
        </button>
      ))}
    </div>
  );
}
