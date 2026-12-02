import { useMemo, useState } from 'react';
import { Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { FileUp, Landmark, PiggyBank, Upload } from 'lucide-react';
import { useApp } from '../../state/AppContext.jsx';
import { builtinBondsAccount } from '../../lib/constants.js';
import { readSpreadsheet } from '../../lib/xlsx.js';
import { formatPLN, uid } from '../../lib/format.js';
import { belkaRateForAccount } from '../../lib/tax.js';
import { BOND_CODES, SAVINGS_TEMPLATES_KEY, applyPpkPoints, bondDuplicate, guessColumns, guessPpkColumns, parseBondRows, parsePpkRows, markFileDuplicates, parseSavingsRows, pasteRows, savingsDuplicate } from '../../lib/importers.js';
import { Card, ChartTooltip, Segmented } from '../ui.jsx';

const cell = 'h-8 min-w-0 rounded border border-stone-200 bg-white px-1.5 text-xs dark:border-white/10 dark:bg-neutral-800';
const btn = 'inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold disabled:opacity-50';
const KIND = { DEPOSIT: 'Wpłata', WITHDRAWAL: 'Wypłata', INTEREST: 'Odsetki (wypłacone)' };

// Wiersze z pliku (CSV / XLSX) albo z tabeli wklejonej ze schowka
function Source({ onRows, hint }) {
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  const fromFile = async (file) => {
    setErr('');
    try {
      const sheets = await readSpreadsheet(file);
      onRows((sheets[0]?.rows || []).map((r) => r.map((c) => String(c ?? '').trim())).filter((r) => r.some(Boolean)));
    } catch (e) {
      setErr(e.message);
    }
  };
  return (
    <div className="space-y-2">
      <label className={`${btn} cursor-pointer border border-stone-200 dark:border-white/10`}>
        <FileUp size={15} /> Wybierz plik (CSV / XLSX)
        <input type="file" accept=".csv,.txt,.xlsx" className="hidden" onChange={(e) => e.target.files?.[0] && fromFile(e.target.files[0])} aria-label="Plik do importu" />
      </label>
      <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder={hint} aria-label="Tabela ze schowka" className="w-full rounded-lg border border-stone-200 bg-white px-2 py-1.5 text-xs dark:border-white/10 dark:bg-neutral-800" />
      <button type="button" disabled={!text.trim()} onClick={() => onRows(pasteRows(text))} className={`${btn} border border-stone-200 dark:border-white/10`}>
        <Upload size={15} /> Wczytaj wklejoną tabelę
      </button>
      {err && <p className="text-xs text-red-600">{err}</p>}
    </div>
  );
}

// ── Obligacje skarbowe ──
function BondsImport({ onNavigate }) {
  const { state, actions } = useApp();
  const [items, setItems] = useState(null);
  const load = (rows) => setItems(parseBondRows(rows).map((b) => ({ ...b, dup: bondDuplicate(b, state.bonds), on: !bondDuplicate(b, state.bonds) })));
  const set = (key, patch) => setItems((l) => l.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  const chosen = (items || []).filter((x) => x.on && x.purchaseDate && x.quantity > 0);
  const save = () => {
    let accountId = state.accounts.find((a) => a.type === 'BONDS')?.id;
    if (!accountId) accountId = actions.upsert('accounts', builtinBondsAccount(chosen[0].purchaseDate)).id;
    actions.addMany(
      'bonds',
      chosen.map((b) => ({ id: uid('bond'), accountId, type: b.type, series: b.series, purchaseDate: b.purchaseDate, quantity: Number(b.quantity), firstYearRate: Number(b.firstYearRate) || 0, margin: Number(b.margin) || 0, inflation: 0, ...(b.ike ? { belkaEnabled: false, note: 'IKE-Obligacje' } : {}), source: 'IMPORT' })),
    );
    actions.notify(`Zaimportowano ${chosen.length} ${chosen.length === 1 ? 'transzę' : 'transz'} obligacji – Majątek i Poduszka już je uwzględniają`, 'success');
    setItems(null);
  };
  if (!items) return <Source onRows={load} hint="Wklej tabelę z BM PKO BP / Pekao, np. „EDO1135  14.11.2025  50 szt.  5,60%”" />;
  return (
    <div className="space-y-2">
      <p className="text-xs text-stone-500">{items.length ? `Rozpoznano ${items.length} transz – sprawdź i popraw przed zapisem.` : 'Nie znaleziono kodów serii (np. EDO1135) – sprawdź plik.'}</p>
      <div className="space-y-1.5" aria-label="Podgląd obligacji">
        {items.map((b) => (
          <div key={b.key} className={`grid grid-cols-[auto_4.5rem_minmax(0,1fr)_3.5rem] items-center gap-1.5 rounded-lg border p-1.5 sm:grid-cols-[auto_4.5rem_8.5rem_4rem_4rem_4rem_auto] ${b.dup ? 'border-amber-300 bg-amber-50/60 dark:border-amber-500/30 dark:bg-amber-500/5' : 'border-stone-200 dark:border-white/10'}`}>
            <input type="checkbox" checked={b.on} onChange={(e) => set(b.key, { on: e.target.checked })} aria-label={`Importuj ${b.series}`} className="h-4 w-4" />
            <select value={b.type} onChange={(e) => set(b.key, { type: e.target.value })} className={cell} aria-label="Typ">
              {BOND_CODES.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
            <input type="date" value={b.purchaseDate || ''} onChange={(e) => set(b.key, { purchaseDate: e.target.value, approx: false })} className={`${cell} ${b.approx ? 'border-amber-400' : ''}`} aria-label="Data zakupu" title={b.approx ? 'Data wyliczona z kodu serii – popraw dzień' : ''} />
            <input type="number" min="1" value={b.quantity ?? ''} onChange={(e) => set(b.key, { quantity: e.target.value })} className={cell} aria-label="Liczba sztuk" placeholder="szt." />
            <input type="number" step="0.01" value={b.firstYearRate} onChange={(e) => set(b.key, { firstYearRate: e.target.value })} className={`${cell} hidden sm:block`} aria-label="Oprocentowanie 1. okresu %" placeholder="%" />
            <input type="number" step="0.01" value={b.margin} onChange={(e) => set(b.key, { margin: e.target.value })} className={`${cell} hidden sm:block`} aria-label="Marża %" placeholder="marża" />
            <label className="col-span-4 flex items-center gap-1 text-[11px] text-stone-500 sm:col-span-1">
              <input type="checkbox" checked={b.ike} onChange={(e) => set(b.key, { ike: e.target.checked })} /> IKE 0%
              <span className="ml-1">{b.series}{b.dup ? ' · już jest' : ''}</span>
            </label>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={!chosen.length} onClick={save} className={`${btn} bg-blue-600 text-white dark:bg-blue-500 dark:text-neutral-950`}>
          Zapisz {chosen.length} transz
        </button>
        <button type="button" onClick={() => setItems(null)} className={`${btn} text-stone-500`}>
          Anuluj
        </button>
        <button type="button" onClick={() => onNavigate?.('safe')} className={`${btn} text-blue-700 dark:text-blue-400`}>
          Obligacje w Poduszce →
        </button>
      </div>
    </div>
  );
}

// ── Konto oszczędnościowe: uniwersalny CSV z mapowaniem i zapamiętanym szablonem banku ──
function readTemplates() {
  try {
    return JSON.parse(localStorage.getItem(SAVINGS_TEMPLATES_KEY) || '{}') || {};
  } catch {
    return {};
  }
}
function SavingsImport() {
  const { state, actions } = useApp();
  const accounts = state.accounts.filter((a) => a.type === 'SAVINGS');
  const [accountId, setAccountId] = useState(accounts[0]?.id || '');
  const account = accounts.find((a) => a.id === accountId);
  const [rows, setRows] = useState(null);
  const [map, setMap] = useState(null);
  const [bank, setBank] = useState('');
  const [templates, setTemplates] = useState(readTemplates);
  const [over, setOver] = useState({}); // korekty rodzaju / odznaczenia: { key: { kind, on } }
  const load = (r) => {
    setRows(r);
    const t = templates[bank];
    setMap(t ? { ...guessColumns(r), ...t } : guessColumns(r));
    setOver({});
  };
  const items = useMemo(() => (rows && map ? markFileDuplicates(parseSavingsRows(rows, map, belkaRateForAccount(account))) : []), [rows, map, account]);
  const view = items.map((x) => {
    const kind = over[x.key]?.kind || x.kind;
    const belka = belkaRateForAccount(account);
    const it = kind === 'INTEREST' && !x.gross ? { ...x, kind, gross: belka > 0 ? Math.round((x.amount / (1 - belka)) * 100) / 100 : x.amount } : { ...x, kind };
    const dup = x.dupInFile || savingsDuplicate(it, accountId, state);
    return { ...it, dup, on: over[x.key]?.on ?? !dup };
  });
  const chosen = view.filter((x) => x.on);
  const saveTemplate = () => {
    if (!bank.trim()) return;
    const next = { ...templates, [bank.trim()]: { header: map.header, date: map.date, desc: map.desc, amount: map.amount } };
    setTemplates(next);
    try {
      localStorage.setItem(SAVINGS_TEMPLATES_KEY, JSON.stringify(next));
      window.dispatchEvent(new CustomEvent('wealth-app-prefs-changed', { detail: { key: SAVINGS_TEMPLATES_KEY } }));
    } catch {
      // bez zapamiętania
    }
  };
  const save = () => {
    const flows = chosen.filter((x) => x.kind !== 'INTEREST').map((x) => ({ id: uid('cf'), accountId, date: x.date, type: x.kind, amount: Math.abs(x.amount), note: x.desc, source: 'IMPORT' }));
    const income = chosen.filter((x) => x.kind === 'INTEREST').map((x) => ({ id: uid('inc'), accountId, date: x.date, type: 'INTEREST', gross: x.gross, foreignTax: 0, note: x.desc || 'Odsetki (import)', source: 'IMPORT' }));
    if (flows.length) actions.addMany('cashflows', flows);
    if (income.length) actions.addMany('income', income);
    saveTemplate();
    actions.notify(`Zaimportowano: ${flows.length} wpłat / wypłat i ${income.length} wypłat odsetek – saldo konta i Majątek zaktualizowane`, 'success');
    setRows(null);
  };
  if (!accounts.length) return <p className="text-xs text-stone-500">Najpierw dodaj konto oszczędnościowe w Ustawieniach → Majątek i konta.</p>;
  const cols = rows ? Math.max(...rows.slice(0, 20).map((r) => r.length)) : 0;
  const headerRow = rows && map?.header >= 0 ? rows[map.header] : [];
  const colSelect = (k, label) => (
    <label className="flex min-w-0 flex-col gap-0.5 text-[11px] text-stone-500">
      {label}
      <select value={map[k]} onChange={(e) => setMap({ ...map, [k]: Number(e.target.value) })} className={cell} aria-label={`Kolumna: ${label}`}>
        {Array.from({ length: cols }, (_, i) => (
          <option key={i} value={i}>
            {i + 1}. {String(headerRow[i] || rows[map.header + 1]?.[i] || '').slice(0, 24)}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col gap-0.5 text-[11px] text-stone-500">
          Konto
          <select value={accountId} onChange={(e) => setAccountId(e.target.value)} className={cell} aria-label="Konto oszczędnościowe">
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-0.5 text-[11px] text-stone-500">
          Szablon banku
          <input list="bank-templates" value={bank} onChange={(e) => setBank(e.target.value)} placeholder="np. PKO BP, mBank, Revolut" className={cell} aria-label="Szablon banku" />
          <datalist id="bank-templates">
            {Object.keys(templates).map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
        </label>
      </div>
      {!rows ? (
        <Source onRows={load} hint="Wklej wyciąg (Data, Opis, Kwota) albo wybierz plik CSV z banku" />
      ) : (
        <>
          <div className="grid grid-cols-3 gap-2" aria-label="Mapowanie kolumn">
            {colSelect('date', '1. Data')}
            {colSelect('desc', '2. Opis')}
            {colSelect('amount', '3. Kwota')}
          </div>
          <ul className="max-h-72 space-y-1 overflow-y-auto" aria-label="Podgląd operacji">
            {view.map((x) => (
              <li key={x.key} className={`flex items-center gap-1.5 rounded-lg border px-1.5 py-1 text-xs ${x.dup ? 'border-amber-300 bg-amber-50/60 dark:border-amber-500/30 dark:bg-amber-500/5' : 'border-stone-200 dark:border-white/10'}`}>
                <input type="checkbox" checked={x.on} onChange={(e) => setOver((o) => ({ ...o, [x.key]: { ...o[x.key], on: e.target.checked } }))} className="h-4 w-4" aria-label={`Importuj ${x.desc}`} />
                <span className="w-[4.6rem] shrink-0 tabular">{x.date}</span>
                <span className="min-w-0 flex-1 truncate" title={x.desc}>
                  {x.desc}
                  {x.dup ? ' · już jest' : ''}
                </span>
                <select value={x.kind} onChange={(e) => setOver((o) => ({ ...o, [x.key]: { ...o[x.key], kind: e.target.value } }))} className={`${cell} h-7 w-24`} aria-label="Rodzaj">
                  {Object.entries(KIND).map(([k, l]) => (
                    <option key={k} value={k} disabled={k === 'INTEREST' ? x.amount < 0 : (k === 'WITHDRAWAL') !== (x.amount < 0)}>
                      {l}
                    </option>
                  ))}
                </select>
                <span className={`w-20 shrink-0 text-right tabular ${x.amount < 0 ? 'text-red-600' : ''}`}>{formatPLN(x.amount)}</span>
              </li>
            ))}
          </ul>
          <p className="text-[11px] text-stone-500">Odsetki to faktycznie wypłacone (skapitalizowane) kwoty – podatek Belki z osobnego wiersza jest pomijany, bez niego kwota jest traktowana jako netto (konto z odroczonym podatkiem – bez potrącenia).</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={!chosen.length} onClick={save} className={`${btn} bg-blue-600 text-white dark:bg-blue-500 dark:text-neutral-950`}>
              Zapisz {chosen.length} operacji
            </button>
            <button type="button" disabled={!bank.trim()} onClick={saveTemplate} className={`${btn} border border-stone-200 dark:border-white/10`}>
              Zapamiętaj szablon
            </button>
            <button type="button" onClick={() => setRows(null)} className={`${btn} text-stone-500`}>
              Anuluj
            </button>
          </div>
        </>
      )}
    </div>
  );
}

// ── PPK: szybka aktualizacja z wyciągu miesięcznego + import CSV ──
// Szybka aktualizacja z wyciągu miesięcznego PPK (data, nowa wpłata, wycena) + wykres historii – także w karcie PPK
export function PpkQuickUpdate({ embedded = false }) {
  const { state, actions } = useApp();
  const ppk = state.settings.ppk || {};
  const hist = Array.isArray(ppk.history) ? ppk.history : [];
  const [f, setF] = useState({ date: new Date().toISOString().slice(0, 10), contribution: '', value: '' });
  const quick = (e) => {
    e.preventDefault();
    const value = Number(String(f.value).replace(',', '.'));
    if (!(value > 0)) return;
    actions.updateSettings({ ppk: applyPpkPoints(ppk, [{ date: f.date, contribution: Number(String(f.contribution).replace(',', '.')) || 0, value }]) });
    actions.notify(`PPK: saldo ${formatPLN(value)} na ${f.date} – Majątek zaktualizowany`, 'success');
    setF({ ...f, contribution: '', value: '' });
  };
  return (
    <div className={embedded ? 'mt-3 space-y-2 border-t border-violet-200/70 pt-3 dark:border-violet-400/20' : 'space-y-3'}>
      <form onSubmit={quick} className={embedded ? '' : 'rounded-lg border border-violet-200 bg-violet-50/50 p-2.5 dark:border-violet-400/20 dark:bg-violet-500/[0.06]'} aria-label="Szybka aktualizacja PPK">
        <div className="mb-1.5 text-xs font-semibold">Szybka aktualizacja z wyciągu miesięcznego</div>
        <div className="grid grid-cols-3 gap-2">
          <input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} className={cell} aria-label="Data wyciągu PPK" />
          <input type="number" step="0.01" min="0" value={f.contribution} onChange={(e) => setF({ ...f, contribution: e.target.value })} placeholder="nowa wpłata" className={cell} aria-label="Nowa wpłata PPK" />
          <input type="number" step="0.01" min="0" value={f.value} onChange={(e) => setF({ ...f, value: e.target.value })} placeholder="wycena" className={cell} aria-label="Bieżąca wycena PPK" />
        </div>
        <button type="submit" disabled={!(Number(f.value) > 0)} className={`${btn} mt-2 h-8 bg-violet-600 text-xs text-white dark:bg-violet-500 dark:text-neutral-950`}>
          Dopisz punkt
        </button>
      </form>
      {hist.length > 1 && (
        <div className="h-28" aria-label="Historia wyceny PPK">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={hist} margin={{ top: 4, right: 6, left: 0, bottom: 0 }}>
              <XAxis dataKey="date" tick={{ fontSize: 9 }} tickLine={false} axisLine={false} />
              <YAxis tick={{ fontSize: 9 }} tickLine={false} axisLine={false} width={44} />
              <Tooltip content={<ChartTooltip formatter={(v) => formatPLN(v)} />} />
              <Line dataKey="value" name="Wycena" stroke="#7c3aed" strokeWidth={2} dot={{ r: 2 }} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

function PpkImport() {
  const { state, actions } = useApp();
  const ppk = state.settings.ppk || {};
  const apply = (pts, msg) => {
    actions.updateSettings({ ppk: applyPpkPoints(ppk, pts) });
    actions.notify(msg, 'success');
  };
  const [rows, setRows] = useState(null);
  const [map, setMap] = useState(null);
  const points = useMemo(() => (rows && map ? parsePpkRows(rows, map) : []), [rows, map]);
  const cols = rows ? Math.max(...rows.slice(0, 20).map((r) => r.length)) : 0;
  const pick = (k, label) => (
    <label className="flex min-w-0 flex-col gap-0.5 text-[11px] text-stone-500">
      {label}
      <select value={map[k]} onChange={(e) => setMap({ ...map, [k]: Number(e.target.value) })} className={cell} aria-label={`Kolumna PPK: ${label}`}>
        {k !== 'date' && <option value={-1}>— brak —</option>}
        {Array.from({ length: cols }, (_, i) => (
          <option key={i} value={i}>
            {i + 1}. {String(rows[map.header]?.[i] || '').slice(0, 22)}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <div className="space-y-3">
      <PpkQuickUpdate />
      {!rows ? (
        <Source onRows={(r) => (setRows(r), setMap(guessPpkColumns(r)))} hint="Albo wklej / wczytaj historię PPK: data, wpłata pracownika, pracodawcy, dopłata państwa, wycena" />
      ) : (
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {pick('date', 'Data')}
            {pick('employee', 'Pracownik')}
            {pick('employer', 'Pracodawca')}
            {pick('state', 'Dopłata państwa')}
            {pick('value', 'Wycena')}
          </div>
          <p className="text-xs text-stone-500">{points.length} punktów · ostatnia wycena: {formatPLN([...points].reverse().find((p) => p.value)?.value || 0)}</p>
          <div className="flex gap-2">
            <button type="button" disabled={!points.length} onClick={() => (apply(points, `PPK: dopisano ${points.length} punktów historii`), setRows(null))} className={`${btn} bg-blue-600 text-white dark:bg-blue-500 dark:text-neutral-950`}>
              Zapisz historię
            </button>
            <button type="button" onClick={() => setRows(null)} className={`${btn} text-stone-500`}>
              Anuluj
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// Ustawienia → Majątek i konta → „Import: obligacje, konto oszczędnościowe, PPK” (0 tokenów AI, lokalnie)
export default function ImportCenter({ onNavigate, initial = 'bonds' }) {
  const [tab, setTab] = useState(initial);
  return (
    <Card title="Import danych" subtitle="Obligacje, konto oszczędnościowe i PPK – lokalnie, z podglądem przed zapisem" icon={tab === 'ppk' ? PiggyBank : Landmark}>
      <div className="mb-3">
        <Segmented value={tab} onChange={setTab} ariaLabel="Rodzaj importu" options={[{ value: 'bonds', label: 'Obligacje' }, { value: 'savings', label: 'Konto oszcz.' }, { value: 'ppk', label: 'PPK' }]} />
      </div>
      {tab === 'bonds' && <BondsImport onNavigate={onNavigate} />}
      {tab === 'savings' && <SavingsImport />}
      {tab === 'ppk' && <PpkImport />}
    </Card>
  );
}
