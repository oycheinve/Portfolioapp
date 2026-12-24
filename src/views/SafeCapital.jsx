import { useMemo, useState } from 'react';
import { Banknote, Briefcase, Landmark, Pencil, PiggyBank, Shield, Wallet } from 'lucide-react';
import { useApp } from '../state/AppContext.jsx';
import { ACCOUNT_TYPES } from '../lib/constants.js';
import { getCpiTable, valueBond } from '../lib/bonds.js';
import { cushionCashValue, isSafeAccount, isoDay, livePriceLookup, otherAssetsValue, valuePortfolio } from '../lib/engine.js';
import { savingsProjection } from '../lib/savings.js';
import { ppkCurrentValue } from '../lib/ppkCalc.js';
import { bondBelkaRate } from '../lib/tax.js';
import { seriesColor } from '../lib/colors.js';
import { formatPLN, formatPercent } from '../lib/format.js';
import { Card, Segmented } from '../components/ui.jsx';
import BondsSection from '../components/bonds/BondsSection.jsx';
import SafeGoalCard from '../components/bonds/SafeGoalCard.jsx';
import { CushionGrowthCard, CushionWeightsCard } from '../components/bonds/CushionPlanCards.jsx';
import PpkCard from '../components/bonds/PpkCard.jsx';
import { CpiCard, InlineAmountEdit, SavingsCards, useSetSavingsBalance } from '../components/bonds/SavingsSection.jsx';

// Poduszka finansowa = konta oszczędnościowe, konta obligacji skarbowych (obligacje + gotówka na nich), PPK i gotówka
// (kwota wpisana ręcznie – np. w domu / w portfelu; settings.cushionCash).
// Oba instrumenty są wbudowane (nie konta tworzone w ustawieniach); gotówka na kontach inwestycyjnych pokazana osobno.
const SAFE_TABS = [
  { id: 'bonds', label: 'Obligacje' },
  { id: 'savings', label: 'Oszczędności' },
  { id: 'ppk', label: 'PPK' },
  { id: 'goal', label: 'Cel' },
  { id: 'more', label: 'Więcej' },
];
const SAFE_TAB_KEY = 'wealth-app-safe-tab';

export default function SafeCapitalView() {
  const { state, actions, isDark } = useApp();
  const [cashEdit, setCashEdit] = useState(null); // edycja kwoty gotówki: true albo null
  const [balEdit, setBalEdit] = useState(null); // id konta oszczędnościowego w edycji salda
  const setBalance = useSetSavingsBalance();
  const [tab, setTabState] = useState(() => {
    try {
      return localStorage.getItem(SAFE_TAB_KEY) || 'bonds';
    } catch {
      return 'bonds';
    }
  });
  const setTab = (t) => {
    setTabState(t);
    try {
      localStorage.setItem(SAFE_TAB_KEY, t);
    } catch {
      // brak localStorage
    }
  };
  const activeTab = SAFE_TABS.some((t) => t.id === tab) ? tab : 'bonds';
  const today = isoDay(new Date());
  const data = useMemo(() => {
    const v = valuePortfolio(state, { asOf: today, accountIds: null, priceLookup: livePriceLookup(state) });
    const cpi = getCpiTable(state.settings, state.inflation);
    let bondsIncome = 0;
    for (const b of v.bonds) {
      const belka = bondBelkaRate(b, b.account);
      const val = valueBond(b, today, belka, cpi);
      if (!val.matured) bondsIncome += val.nominal * val.currentRate * (1 - belka);
    }
    const savingsAccounts = state.accounts.filter((a) => a.type === 'SAVINGS');
    const savingsIncome = savingsAccounts.reduce((s, a) => s + savingsProjection(state, a, today).yearlyNet, 0);
    // Podkategorie poduszki: obligacje skarbowe (transze + gotówka rejestru z wykupów/kuponów) i konta oszczędnościowe
    const bondItems = v.bonds
      .filter((b) => b.account?.type === 'BONDS' && b.value > 0.005)
      .sort((a, b) => b.value - a.value)
      .map((b) => ({ key: b.id, label: `${b.series || b.type} · ${b.quantity} szt.`, value: b.value }));
    const savingsItems = savingsAccounts
      .map((a) => ({ key: a.id, label: a.name, value: v.byAccount[a.id]?.cash || 0, account: a, balance: savingsProjection(state, a, today).balance }))
      .sort((a, b) => b.value - a.value);
    // PPK – bieżące saldo (saldo z instytucji + szacowane wpłaty od daty salda); grupa widoczna, gdy saldo > 0
    const ppk = ppkCurrentValue(state.settings.ppk, new Date(`${today}T12:00:00`));
    const ppkItems = ppk.included > 0.005 ? [{ key: 'ppk', label: ppk.months ? `Saldo ${formatPLN(ppk.start)} + wpłaty ${ppk.months} mies.${ppk.gains > 0.005 ? ' + zysk' : ''}` : 'Saldo z instytucji', value: ppk.included }] : [];
    const cash = cushionCashValue(state.settings);
    const cashItems = cash > 0 ? [{ key: 'cash', label: state.settings.cushionCash?.label || 'Gotówka', value: cash }] : [];
    // Równorzędne składniki poduszki: obligacje, konta oszczędnościowe, PPK (od 0 zł, dopóki nie uzupełnisz danych) i gotówka
    const groups = [
      { key: 'bonds', label: 'Obligacje skarbowe', icon: Landmark, slot: 2, items: bondItems, empty: 'Brak – dodaj w zakładce Obligacje' },
      { key: 'savings', label: 'Konta oszczędnościowe', icon: PiggyBank, slot: 3, items: savingsItems, empty: 'Brak – dodaj w zakładce Oszczędności' },
      { key: 'ppk', label: 'PPK', icon: Briefcase, slot: 7, items: ppkItems, empty: '0 zł – uzupełnij w zakładce PPK' },
      { key: 'cash', label: 'Gotówka', icon: Banknote, slot: 5, items: cashItems, empty: '0 zł – wpisz kwotę (ołówek)' },
    ].map((g) => ({ ...g, value: g.items.reduce((sum, it) => sum + it.value, 0) }));
    const safeIds = new Set(state.accounts.filter(isSafeAccount).map((a) => a.id));
    // Poza poduszką: wolna gotówka na kontach inwestycyjnych
    const brokerCash = state.accounts
      .filter((a) => !isSafeAccount(a))
      .map((a) => ({ account: a, cash: v.byAccount[a.id]?.cash || 0 }))
      .filter((x) => Math.abs(x.cash) >= 0.5);
    const investValue = Object.entries(v.byAccount)
      .filter(([id]) => !safeIds.has(id))
      .reduce((sum, [, x]) => sum + (x.total || 0), 0);
    const netWorth = v.totals.total + otherAssetsValue(state).includedValue;
    const safe = groups.reduce((sum, g) => sum + g.value, 0);
    return { groups, safe, share: netWorth > 0 ? safe / netWorth : 0, investValue, income: bondsIncome + savingsIncome, brokerCash };
  }, [state, today]);

  return (
    <div className="space-y-4 sm:space-y-6">
      <section className="rounded-2xl border border-stone-200 bg-white p-4 shadow-sm sm:p-6 dark:border-white/10 dark:bg-neutral-900">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-sm text-stone-500 dark:text-stone-400">
              <Shield size={16} /> Poduszka finansowa
            </div>
            <div className="mt-1 text-3xl font-semibold tracking-tight tabular">{formatPLN(data.safe)}</div>
            <div className="text-xs text-stone-500 dark:text-stone-400">
              {formatPercent(data.share, { digits: 1 })} majątku całkowitego · osobno od portfela inwestycyjnego ({formatPLN(data.investValue)})
            </div>
          </div>
          <div className="text-right">
            <div className="text-xs text-stone-500">Roczny dochód netto (obligacje + oszczędności)</div>
            <div className="text-xl font-semibold tabular text-emerald-700 dark:text-emerald-400">{formatPLN(data.income)}</div>
            <div className="text-xs text-stone-500 tabular">{formatPLN(data.income / 12)} / mies.</div>
          </div>
        </div>
        <div className="mt-4 flex h-3 w-full gap-[2px] overflow-hidden rounded-full" aria-label="Struktura poduszki finansowej">
          {data.groups
            .filter((g) => g.value > 0)
            .map((g) => (
              <div key={g.key} className="h-full" style={{ width: `${(g.value / (data.safe || 1)) * 100}%`, background: seriesColor(g.slot, isDark) }} />
            ))}
        </div>
        <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {data.groups.map((g) => {
            const Icon = g.icon;
            return (
              <div key={g.key} className="rounded-xl bg-stone-50 px-3 py-2.5 dark:bg-white/[0.03]">
                <div className="flex items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400">
                  <span className="h-2 w-2 rounded-full" style={{ background: seriesColor(g.slot, isDark) }} />
                  <Icon size={13} /> {g.label}
                  <span className="ml-auto tabular">{formatPercent(data.safe > 0 ? g.value / data.safe : 0, { digits: 0 })}</span>
                  {g.key === 'cash' && cashEdit === null && (
                    <button type="button" aria-label="Zmień kwotę gotówki" className="-my-1 rounded p-1 hover:bg-stone-200/70 dark:hover:bg-white/10" onClick={() => setCashEdit(true)}>
                      <Pencil size={12} />
                    </button>
                  )}
                </div>
                {g.key === 'cash' && cashEdit !== null ? (
                  <div className="mt-1">
                    <InlineAmountEdit
                      initial={g.value}
                      label="Gotówka w zł"
                      onCancel={() => setCashEdit(null)}
                      onSave={(v) => {
                        actions.updateSettings({ cushionCash: { ...(state.settings.cushionCash || {}), amount: Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : 0 } });
                        setCashEdit(null);
                      }}
                    />
                  </div>
                ) : (
                  <div className="mt-0.5 text-lg font-semibold tabular">{formatPLN(g.value)}</div>
                )}
                {g.key === 'cash' ? (
                  cashEdit === null && <div className="mt-1 text-xs text-stone-500">{g.value > 0 ? 'Wpisana ręcznie (np. w domu, w portfelu)' : g.empty}</div>
                ) : g.items.length > 0 ? (
                  <ul className="mt-1.5 space-y-0.5 border-t border-stone-200/70 pt-1.5 text-xs dark:border-white/5">
                    {g.items.map((it) =>
                      it.account && balEdit === it.key ? (
                        <li key={it.key}>
                          <div className="mb-0.5 truncate text-stone-600 dark:text-stone-300">{it.label} – nowe saldo</div>
                          <InlineAmountEdit
                            initial={it.balance}
                            label={`Nowe saldo – ${it.label}`}
                            onCancel={() => setBalEdit(null)}
                            onSave={(t) => {
                              if (Number.isFinite(t) && t >= 0) {
                                setBalance(it.account, it.balance, t);
                                setBalEdit(null);
                              }
                            }}
                          />
                        </li>
                      ) : (
                        <li key={it.key} className="flex items-center gap-2">
                          <span className="min-w-0 flex-1 truncate text-stone-600 dark:text-stone-300">{it.label}</span>
                          <span className="tabular">{formatPLN(it.value)}</span>
                          {it.account && (
                            <button type="button" aria-label={`Zmień saldo – ${it.label}`} className="-my-1 rounded p-1 hover:bg-stone-200/70 dark:hover:bg-white/10" onClick={() => setBalEdit(it.key)}>
                              <Pencil size={12} />
                            </button>
                          )}
                        </li>
                      ),
                    )}
                  </ul>
                ) : (
                  <div className="mt-1 text-xs text-stone-500">{g.empty}</div>
                )}
              </div>
            );
          })}
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-end gap-x-2 text-xs text-stone-500 tabular dark:text-stone-400">
          {data.groups.map((g, i) => (
            <span key={g.key}>
              {i > 0 && '+ '}
              {g.label} {formatPLN(g.value)}
            </span>
          ))}
          <span className="font-semibold text-stone-800 dark:text-stone-100">= {formatPLN(data.safe)}</span>
        </div>
      </section>

      {/* Składniki poduszki na tym samym poziomie – zakładki zamiast długiego przewijania (wybór zapamiętany) */}
      <div className="-mx-1 flex overflow-x-auto px-1 sm:justify-center">
        <Segmented value={activeTab} onChange={setTab} ariaLabel="Sekcje poduszki finansowej" options={SAFE_TABS.map((t) => ({ value: t.id, label: t.label }))} />
      </div>
      {activeTab === 'bonds' && <BondsSection />}
      {activeTab === 'savings' && <SavingsCards />}
      {activeTab === 'ppk' && <PpkCard embedded />}
      {activeTab === 'goal' && (
        <div className="space-y-4">
          <SafeGoalCard value={data.safe} yearlyIncomeNet={data.income} />
          <CushionWeightsCard />
          <CushionGrowthCard />
        </div>
      )}
      {activeTab === 'more' && (
        <div className="space-y-4">
          <Card
            title="Gotówka na kontach inwestycyjnych"
            subtitle="Wolne środki czekające na inwestycję – część portfela inwestycyjnego, nie poduszki"
            icon={Wallet}
            bodyClassName="p-0 sm:p-0"
          >
            {data.brokerCash.length === 0 ? (
              <p className="px-5 py-6 text-center text-sm text-stone-500">Brak wolnej gotówki na rachunkach.</p>
            ) : (
              <ul className="divide-y divide-stone-100 dark:divide-white/5">
                {data.brokerCash.map((x) => (
                  <li key={x.account.id} className="flex items-center gap-3 px-4 py-3 sm:px-5">
                    <span className="h-2.5 w-2.5 rounded-full" style={{ background: ACCOUNT_TYPES[x.account.type]?.color }} />
                    <span className="min-w-0 flex-1 truncate text-sm">{x.account.name}</span>
                    <span className="text-sm font-semibold tabular">{formatPLN(x.cash)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <CpiCard />
        </div>
      )}
    </div>
  );
}
