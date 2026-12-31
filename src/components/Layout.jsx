import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Brain, Loader2, CalendarRange, ClipboardList, Cloud, CloudOff, Coins, FileText, Gem, Flame, Heart, FlaskConical, LayoutDashboard, LineChart, ListChecks, Menu, Monitor, Moon, Newspaper, PieChart, RefreshCw, Settings, Shield, ShoppingCart, Sun, Table2, Target, Wallet, Waves, X } from 'lucide-react';
import { useApp } from '../state/AppContext.jsx';
import { formatDateTime } from '../lib/format.js';
import { computeAllocation } from '../lib/allocation.js';
import { useNotificationScheduler } from '../state/useNotificationScheduler.js';
import { aiOn } from '../lib/aiFeatures.js';
import OnboardingTour from './OnboardingTour.jsx';
import { TASKS_RELOAD_EVENT, ownerApi, refreshOwner, useOwner } from '../lib/owner.js';
import { flushOwnerQueue, scheduleBudgetSnapshot } from '../lib/ownerTracking.js';
import { setExpenseStatsPref, useExpenseStats } from '../lib/expenseStats.js';
import { BUDGET_KEY } from '../lib/budget.js';
import { purgeRetiredPrefs } from '../lib/prefsMerge.js';
import { runningTasks, setTaskNotifier, subscribeTasks } from '../lib/bgTasks.js';
import { COACH_PAUSED, PAUSED_MODULES } from '../lib/features.js';

// mobile: true = zakładka w dolnym pasku na telefonie; pozostałe w arkuszu „Więcej”
// hidden: true = tymczasowo ukryta we wszystkich menu (widok i adres #/… nadal działają, kod bez zmian)
// topbar: true = dostępna tylko z przycisku na górnym pasku (obok motywu), nie w menu bocznym / „Więcej”
export const NAV_ITEMS = [
  { id: 'dashboard', label: 'Pulpit', longLabel: 'Pulpit (Majątek)', icon: LayoutDashboard, mobile: true },
  { id: 'portfolio', label: 'Portfel', longLabel: 'Portfel', icon: Table2, mobile: true },
  { id: 'charts', label: 'Wykresy', longLabel: 'Wykresy i notowania', icon: LineChart },
  { id: 'dividends', label: 'Dywidendy', longLabel: 'Dywidendy', icon: Coins },
  { id: 'simulations', label: 'Symulacje', longLabel: 'Symulacje i kalkulator', icon: FlaskConical },
  { id: 'safe', label: 'Poduszka', longLabel: 'Poduszka finansowa', icon: Shield },
  { id: 'allocation', label: 'Alokacja', longLabel: 'Alokacja i Dopłaty', icon: PieChart, hidden: true },
  { id: 'tasks', label: 'Zadania', longLabel: 'Zadania', icon: ListChecks, mobile: true },
  // Nazwa z rokiem docelowym z ustawień FIRE (np. „FIRE 2055”) – navLabel()
  // FIRE – ukryty w menu (cele FIRE w Ustawieniach i symulacja w Symulacjach zostają); dawny adres → Pulpit
  { id: 'fire', label: 'FIRE', longLabel: 'FIRE', icon: Flame, hidden: true },
  { id: 'reports', label: 'Raport X', longLabel: 'Raport na X', icon: FileText, hidden: true },
  { id: 'budget', label: 'Budżet', longLabel: 'Budżet', icon: ClipboardList, mobile: true },
  { id: 'news', label: 'Newsy', longLabel: 'Newsy', icon: Newspaper, mobile: true },
  { id: 'goals', label: 'Cele', longLabel: 'Cele roczne', icon: Target },
  // Cash Flow Forecast – sekcja zakładki Dywidendy (#/dividends/cashflow)
  { id: 'cashflow', label: 'Cash Flow', longLabel: 'Cash Flow Forecast', icon: Waves, hidden: true },
  { id: 'alternatives', label: 'Surowce i Krypto', longLabel: 'Surowce i Krypto', icon: Gem },
  { id: 'shopping', label: 'Zakupy', longLabel: 'Listy zakupów', icon: ShoppingCart, mobile: true },
  // ownerOnly – tylko właściciel aplikacji (flaga z serwera); dla innych kont pozycji nie ma w żadnym menu
  { id: 'planner', label: 'Planer', longLabel: 'Planer Tygodnia', icon: CalendarRange, ownerOnly: true },
  { id: 'coach', label: 'Trener', longLabel: 'Osobisty Trener', icon: Brain, ownerOnly: true },
  { id: 'settings', label: 'Ustawienia', longLabel: 'Konta i ustawienia', icon: Settings, topbar: true },
];

// Kolejność zakładek w dolnym pasku (telefon) – niezależna od kolejności w menu bocznym; za nimi „Więcej”
const MOBILE_ORDER = ['dashboard', 'portfolio', 'shopping', 'budget', 'tasks', 'news'];
// Pozycje widoczne w menu (bez tymczasowo ukrytych i dostępnych z górnego paska)
const MENU_ITEMS = NAV_ITEMS.filter((n) => !n.hidden && !n.topbar && !PAUSED_MODULES.includes(n.id));
// Moduły, które można ukryć w Ustawieniach (wszystkie z menu poza Pulpitem)
export const TOGGLEABLE_MODULES = MENU_ITEMS.filter((n) => n.id !== 'dashboard' && !n.ownerOnly);
export const isModuleHidden = (settings, id) => id !== 'dashboard' && id !== 'settings' && settings?.modules?.[id] === false;
const MOBILE_ITEMS = MOBILE_ORDER.map((id) => MENU_ITEMS.find((n) => n.id === id)).filter(Boolean);

// Kolejność kafelków w arkuszu „Więcej” (telefon) – płaska siatka 2 kolumn; pod nią przełącznik motywu i Ustawienia.
// Pozycje z dolnego paska (np. Newsy) i ukryte nie trafiają do arkusza.
const MORE_ORDER = ['charts', 'dividends', 'goals', 'safe', 'alternatives', 'simulations', 'allocation', 'reports'];
const MORE_ITEMS = [...MORE_ORDER.map((id) => MENU_ITEMS.find((n) => n.id === id)), ...MENU_ITEMS.filter((n) => !MORE_ORDER.includes(n.id))].filter((n) => n && !n.mobile);

// Etykieta pozycji menu – FIRE z rokiem docelowym
export function navLabel(item, settings, long = true) {
  if (item?.id === 'fire') return `FIRE ${settings?.fire?.targetYear || ''}`.trim();
  return long ? item?.longLabel : item?.label;
}

const THEME_CYCLE = { light: 'dark', dark: 'pink', pink: 'system', system: 'light' };
const THEME_ICON = { light: Sun, dark: Moon, pink: Heart, system: Monitor };
const THEME_LABEL = { light: 'Motyw jasny', dark: 'Motyw ciemny', pink: 'Motyw różowy', system: 'Motyw systemowy' };

function PriceStatus() {
  const { state } = useApp();
  const { status, lastRefresh } = state.prices;
  const map = {
    live: { dot: 'bg-emerald-500', text: 'Kursy na żywo' },
    partial: { dot: 'bg-amber-500', text: 'Część kursów z ostatnich danych' },
    offline: { dot: 'bg-stone-400', text: 'Kursy z ostatnich danych' },
    mock: { dot: 'bg-stone-400', text: 'Kursy symulowane' },
    loading: { dot: 'bg-blue-500 animate-pulse', text: 'Pobieranie…' },
    error: { dot: 'bg-red-500', text: 'Błąd notowań' },
    idle: { dot: 'bg-stone-400', text: 'Brak notowań' },
  };
  const s = map[status] || map.idle;
  return (
    <div className="hidden items-center gap-2 text-xs text-stone-500 sm:flex dark:text-stone-400">
      <span className={`h-2 w-2 rounded-full ${s.dot}`} />
      <span>{s.text}</span>
      {lastRefresh && <span className="hidden lg:inline">· {formatDateTime(lastRefresh)}</span>}
    </div>
  );
}

// Stan synchronizacji z chmurą (tylko po zalogowaniu) – kliknięcie prowadzi do Ustawień
const CLOUD_LABEL = { synced: 'Zsynchronizowano z chmurą', pending: 'Zmiany czekają na zapis w chmurze', saving: 'Zapisywanie w chmurze…', error: 'Błąd synchronizacji z chmurą – spróbuję ponownie' };
function CloudStatus({ onNavigate }) {
  const { cloud } = useApp();
  if (!cloud?.enabled) return null;
  const Icon = cloud.status === 'error' ? CloudOff : Cloud;
  const color = cloud.status === 'error' ? 'text-red-600 dark:text-red-400' : cloud.status === 'synced' ? 'text-emerald-600 dark:text-emerald-400' : 'text-stone-400 animate-pulse';
  const label = `${CLOUD_LABEL[cloud.status] || ''} · ${cloud.user.email}`;
  return (
    <button type="button" onClick={() => onNavigate('settings/cloud')} className={`inline-flex h-9 w-9 items-center justify-center rounded-lg hover:bg-stone-100 dark:hover:bg-white/5 ${color}`} aria-label={label} title={label}>
      <Icon size={18} />
    </button>
  );
}

export function Layout({ view, onNavigate, children }) {
  const { state, actions, refreshing, cloud } = useApp();
  // Właściciel aplikacji: serwer sprawdza konto (OWNER_EMAIL tylko na serwerze) – w aplikacji wyłącznie flaga isOwner
  const ownerUserId = cloud?.enabled ? cloud.user?.id || null : null;
  useEffect(() => {
    refreshOwner(ownerUserId);
  }, [ownerUserId]);
  // Statystyki wydatków (właściciel albo włączone w Ustawieniach): zaległe wysyłki i codzienna migawka limitów budżetu
  const { isOwner } = useOwner();
  useEffect(() => {
    setExpenseStatsPref(state.settings.expenseStats);
  }, [state.settings.expenseStats]);
  const { on: statsOn } = useExpenseStats();
  useEffect(() => {
    if (!statsOn) return undefined;
    flushOwnerQueue();
    scheduleBudgetSnapshot(5000);
    const onPrefs = (e) => {
      if (!e.detail?.key || e.detail.key === BUDGET_KEY) scheduleBudgetSnapshot();
    };
    const onVisible = () => document.visibilityState === 'visible' && (flushOwnerQueue(), scheduleBudgetSnapshot(3000));
    window.addEventListener('wealth-app-prefs-changed', onPrefs);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('wealth-app-prefs-changed', onPrefs);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [statsOn]);
  // Tylko właściciel: Trener
  useEffect(() => {
    if (!isOwner) return undefined;
    // Trener: przy otwarciu aplikacji i po powrocie do niej (najwyżej co 3 h) krok rozruchu / raport tygodnia – serwer
    // pilnuje odstępów i limitu AI; ten sam krok robi cron co godzinę bez otwierania aplikacji. Raport przygotowany
    // w tle wraca jako latestReport (wnioski nad wykresami w Budżecie).
    const TICK_KEY = 'fintrack-coach-tick';
    const coachTick = () => {
      try {
        if (Date.now() - (Number(localStorage.getItem(TICK_KEY)) || 0) < 3 * 3600000) return;
        localStorage.setItem(TICK_KEY, String(Date.now()));
      } catch {
        // bez zapamiętania – serwer i tak pilnuje odstępów
      }
      ownerApi('coach-tick', { method: 'POST', body: {} })
        .then((r) => {
          const rep = r.body?.report || r.body?.latestReport;
          if (rep?.foodChartsInsight) localStorage.setItem('fintrack-coach-insight', JSON.stringify({ text: rep.foodChartsInsight, at: rep.createdAt || new Date().toISOString() }));
        })
        .catch(() => {});
    };
    // Kalendarz iCal (adres tylko na serwerze): przy otwarciu i po powrocie (najwyżej co 30 min) wycinek wydarzeń
    // i zadania z prefiksów „! ” / „T: ”; brak konfiguracji / błąd Google – cicho, bez wpływu na aplikację
    const CAL_KEY = 'fintrack-calendar-sync';
    const calendarSync = () => {
      try {
        if (Date.now() - (Number(localStorage.getItem(CAL_KEY)) || 0) < 30 * 60000) return;
        localStorage.setItem(CAL_KEY, String(Date.now()));
      } catch {
        // bez zapamiętania – serwer i tak pilnuje odstępów
      }
      ownerApi('calendar-sync', { method: 'POST', body: {} })
        .then((r) => r.body?.tasksChanged && window.dispatchEvent(new CustomEvent(TASKS_RELOAD_EVENT)))
        .catch(() => {});
    };
    const tickTimer = COACH_PAUSED ? null : setTimeout(coachTick, 15000);
    const calTimer = setTimeout(calendarSync, 5000);
    const onVisible = () => document.visibilityState === 'visible' && (COACH_PAUSED || coachTick(), calendarSync());
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(tickTimer);
      clearTimeout(calTimer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [isOwner]);
  // Moduły wyłączone w Ustawieniach → Aplikacja i dane → Widoczne moduły – znikają z menu (Pulpit i Ustawienia zawsze widoczne)
  const moduleOn = (n) => (!n.ownerOnly || isOwner) && !isModuleHidden(state.settings, n.id);
  useNotificationScheduler(state, cloud?.enabled ? cloud.user?.id : null);
  // Dane wycofanych modułów – kasowane z urządzenia (i przy kolejnej synchronizacji z chmury)
  useEffect(() => {
    purgeRetiredPrefs();
  }, []);
  // Surowce i Krypto (BETA): świeże notowania przy starcie, gdy są posiadane pozycje (wartość w Majątku Całkowitym)
  const latestState = useRef(state);
  latestState.current = state;
  useEffect(() => {
    const t = setTimeout(() => {
      import('../lib/alternatives.js')
        .then(async (m) => {
          const s = latestState.current;
          if (!m.alternativesValue(s).held.length || !m.altQuotesStale(s)) return;
          const r = await m.fetchAltQuotes(s, { all: false });
          if (r.ok) actions.updateSettings({ alternatives: { ...m.altSettings(latestState.current), quotes: r.quotes } });
        })
        .catch(() => {});
    }, 8000);
    return () => clearTimeout(t);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Budżet: podsumowanie AI minionego miesiąca – przy pierwszym otwarciu aplikacji w nowym miesiącu (w tle)
  useEffect(() => {
    if (isModuleHidden(state.settings, 'budget') || !aiOn(state.settings, 'budgetSummary')) return undefined;
    const t = setTimeout(() => {
      import('../lib/budgetAi.js')
        .then((m) => m.autoMonthlySummary())
        .then((r) => r && actions.notify(`Podsumowanie budżetu za ${r.entry.stats.label} od AI jest gotowe – Budżet → poprzedni miesiąc`, 'success'))
        .catch(() => {});
    }, 10000);
    return () => clearTimeout(t);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Tygodniowy przegląd portfela (AI): w niedzielę / poniedziałek przy pierwszym otwarciu, raz na tydzień (w tle)
  useEffect(() => {
    if (!aiOn(state.settings, 'weeklyReview')) return undefined;
    const t = setTimeout(() => {
      import('../lib/weeklyReview.js')
        .then((m) => m.autoWeeklyReview(latestState.current))
        .then(async (r) => {
          if (!r) return;
          actions.notify(`Przegląd tygodnia od AI jest gotowy – Pulpit`, 'success');
          const n = await import('../lib/notifications.js');
          if (n.notificationPermission?.() === 'granted') n.showNotification('FinTrack 📊 Przegląd tygodnia', { body: r.entry.review.headline, url: '/#/', tag: 'weekly-review' }).catch(() => {});
        })
        .catch(() => {});
    }, 12000);
    return () => clearTimeout(t);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Zużycie AI: ostrzeżenia o zbliżaniu się do dziennych limitów darmowych modeli (src/lib/aiUsage.js)
  useEffect(() => {
    import('../lib/aiUsage.js')
      .then((m) => m.setUsageNotifier(actions.notify))
      .catch(() => {});
    setTaskNotifier(actions.notify);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Zadania AI w tle (paragon, podsumowanie newsów dnia) dokończone przez serwer po zamknięciu aplikacji – odbiór przy starcie,
  // po powrocie do aplikacji i co 15 s, dopóki są otwarte zadania (zob. src/lib/aiJobs.js)
  useEffect(() => {
    let timer = null;
    const run = () =>
      import('../lib/aiJobs.js')
        .then(async (m) => {
          if (!m.readJobs().length) return;
          await m.resumeAiJobs({
            notify: actions.notify,
            openBudget: () => {
              if (!String(window.location.hash).startsWith('#/budget')) window.location.hash = '#/budget';
            },
          });
          clearTimeout(timer);
          if (m.hasOpenJobs()) timer = setTimeout(run, 15000);
        })
        .catch(() => {});
    const first = setTimeout(run, 2500);
    const onVis = () => document.visibilityState === 'visible' && run();
    // Połączenie zerwane w trakcie (telefon uśpił aplikację) – wynik odbierany z serwera
    const onChanged = () => {
      clearTimeout(timer);
      timer = setTimeout(run, 5000);
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('fintrack-ai-jobs-changed', onChanged);
    return () => {
      clearTimeout(first);
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('fintrack-ai-jobs-changed', onChanged);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Krótkie pozycje (rejestr KNF) na spółkach z portfela – alert raz dziennie (src/lib/shortsClient.js), bez AI
  useEffect(() => {
    if (!state.instruments?.length) return undefined;
    const t = setTimeout(() => {
      import('../lib/shortsClient.js')
        .then((m) => m.checkShortsAlert(state, actions.notify))
        .catch(() => {});
    }, 20000);
    return () => clearTimeout(t);
  }, [state.instruments?.length]); // eslint-disable-line react-hooks/exhaustive-deps
  // Brak sieci (np. aplikacja na telefonie offline) – widoczny znaczek; dane działają z pamięci urządzenia
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);
  const theme = state.settings.theme;
  const ThemeIcon = THEME_ICON[theme] || Monitor;
  const current = NAV_ITEMS.find((n) => n.id === view);
  const [moreOpen, setMoreOpen] = useState(false);
  // Liczba pozycji przekraczających próg odchylenia – znaczek przy zakładce alokacji
  const badges = useMemo(() => {
    if (state.accounts.length === 0) return {};
    const out = {};
    const count = computeAllocation(state).alerts.length;
    if (count > 0) out.allocation = count;
    return out;
  }, [state]);

  return (
    <div className="flex min-h-screen min-h-[100dvh]">
      {/* Nawigacja boczna – desktop */}
      <aside className="sticky top-0 hidden h-screen h-[100dvh] w-60 shrink-0 flex-col border-r border-stone-200 bg-white px-3 py-5 md:flex dark:border-white/10 dark:bg-neutral-900">
        <div className="mb-4 flex shrink-0 items-center gap-2.5 px-2">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-600 text-white dark:bg-blue-500">
            <Wallet size={18} />
          </span>
          <div>
            <div className="text-sm font-semibold leading-tight">FinTrack</div>
            <div className="text-[11px] text-stone-500 dark:text-stone-400">Portfel · budżet · zadania</div>
          </div>
        </div>
        <nav className="-mx-1 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-1" aria-label="Główna nawigacja">
          {MENU_ITEMS.filter(moduleOn).map((item) => {
            const active = item.id === view;
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                data-tour={`nav-${item.id}`}
                onClick={() => onNavigate(item.id)}
                aria-current={active ? 'page' : undefined}
                className={`flex shrink-0 items-center gap-3 rounded-lg px-3 py-1.5 text-left text-sm font-medium transition-colors ${
                  active
                    ? 'bg-blue-50 text-blue-700 dark:bg-blue-500/10 dark:text-blue-300'
                    : 'text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-white/5'
                }`}
              >
                <Icon size={18} />
                {navLabel(item, state.settings)}
                {badges[item.id] && (
                  <span
                    className="ml-auto rounded-full bg-red-600 px-1.5 text-[10px] leading-4 font-semibold text-white"
                    title={`${badges[item.id]} pozycji poza progiem odchylenia`}
                  >
                    {badges[item.id]}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
        <div className="mt-3 shrink-0 space-y-2 px-2 text-[11px] text-stone-500 dark:text-stone-500">
          {state.meta.demo && (
            <div className="rounded-lg bg-amber-50 px-2.5 py-2 text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
              Tryb demonstracyjny – dane przykładowe. Wyczyść je w ustawieniach.
            </div>
          )}
          <div>Dane zapisywane lokalnie w przeglądarce.</div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Górny pasek */}
        <header className="sticky top-0 z-30 flex h-[calc(3.5rem+env(safe-area-inset-top))] items-center gap-3 border-b pt-[env(safe-area-inset-top)] border-stone-200 bg-white/85 px-4 backdrop-blur sm:px-6 dark:border-white/10 dark:bg-neutral-950/85">
          <div className="flex items-center gap-2 md:hidden">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-600 text-white dark:bg-blue-500">
              <Wallet size={16} />
            </span>
          </div>
          <h1 data-tour="page-title" className="truncate text-base font-semibold">
            {navLabel(current, state.settings)}
          </h1>
          <div className="ml-auto flex items-center gap-2">
            <AiTasksBadge />
            {!online && (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:bg-amber-500/15 dark:text-amber-300" title="Brak połączenia – dane z pamięci urządzenia, kursy z ostatnich danych">
                <CloudOff size={12} /> Offline
              </span>
            )}
            <CloudStatus onNavigate={onNavigate} />
            <PriceStatus />
            <button
              type="button"
              onClick={() => actions.refreshPrices()}
              disabled={refreshing}
              className="inline-flex h-9 items-center gap-2 rounded-lg border border-stone-200 bg-white px-3 text-sm font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-60 dark:border-white/10 dark:bg-neutral-800 dark:text-stone-200 dark:hover:bg-neutral-700"
              title="Odśwież notowania i kursy walut"
            >
              <RefreshCw size={16} className={refreshing ? 'animate-spin' : ''} />
              <span className="hidden sm:inline">Odśwież kursy</span>
            </button>
            <button
              type="button"
              onClick={() => actions.updateSettings({ theme: THEME_CYCLE[theme] || 'light' })}
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-white/5"
              aria-label={`${THEME_LABEL[theme]} – kliknij, aby zmienić`}
              title={`${THEME_LABEL[theme]} – kliknij, aby zmienić`}
            >
              <ThemeIcon size={18} />
            </button>
            {/* Konta i ustawienia (logowanie, chmura, kopie, powiadomienia) – obok przełącznika motywu */}
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              data-tour="nav-settings"
              aria-current={view === 'settings' ? 'page' : undefined}
              className={`inline-flex h-9 w-9 items-center justify-center rounded-lg transition-colors ${
                view === 'settings'
                  ? 'bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300'
                  : 'text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-white/5'
              }`}
              aria-label="Konta i ustawienia"
              title="Konta i ustawienia"
            >
              <Settings size={18} />
            </button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-7xl flex-1 px-4 pt-4 pb-[calc(6rem+env(safe-area-inset-bottom))] sm:px-6 sm:pt-6 md:pb-10">{children}</main>
      </div>

      {/* Nawigacja dolna – mobile */}
      <nav
        className="fixed inset-x-0 bottom-0 z-40 flex border-t border-stone-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden dark:border-white/10 dark:bg-neutral-900/95"
        aria-label="Nawigacja dolna"
      >
        {MOBILE_ITEMS.filter(moduleOn).map((item) => (
          <BottomTab key={item.id} item={item} active={item.id === view} badge={badges[item.id]} onClick={() => onNavigate(item.id)} />
        ))}
        <BottomTab
          item={{ id: 'more', label: 'Więcej', icon: Menu }}
          active={!!current && !current.mobile && !current.topbar}
          badge={MENU_ITEMS.filter((n) => !n.mobile && moduleOn(n)).reduce((s2, n) => s2 + (badges[n.id] || 0), 0) || null}
          onClick={() => setMoreOpen(true)}
        />
      </nav>

      {/* Arkusz „Więcej” – mobile: siatka zaokrąglonych kart + przełącznik motywu */}
      {/* Samouczek: pytanie przy pierwszym wejściu, przewodnik po aplikacji */}
      <OnboardingTour onNavigate={onNavigate} />
      {moreOpen && (
        <div className="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm md:hidden" onClick={() => setMoreOpen(false)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Więcej sekcji"
            className="absolute inset-x-0 bottom-0 rounded-t-[28px] bg-white px-4 pt-2 pb-[calc(env(safe-area-inset-bottom)+1rem)] shadow-2xl dark:bg-neutral-900"
            onClick={(e) => e.stopPropagation()}
          >
            <button type="button" onClick={() => setMoreOpen(false)} aria-label="Zamknij" className="mx-auto mb-3 flex h-6 w-16 items-center justify-center">
              <span className="h-1.5 w-12 rounded-full bg-stone-300 dark:bg-white/20" />
            </button>
            <div className="grid max-h-[62vh] grid-cols-2 gap-3 overflow-y-auto">
              {MORE_ITEMS.filter(moduleOn).map((item) => {
                const Icon = item.icon;
                const active = item.id === view;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setMoreOpen(false);
                      onNavigate(item.id);
                    }}
                    aria-current={active ? 'page' : undefined}
                    className={`relative flex min-h-[4.75rem] items-center gap-2.5 rounded-[22px] px-3 py-3 text-left text-[15px] leading-tight font-semibold transition-colors ${
                      active
                        ? 'bg-blue-100/80 text-blue-900 dark:bg-blue-500/15 dark:text-blue-200'
                        : 'bg-stone-100/80 text-stone-800 active:bg-stone-200 dark:bg-white/[0.06] dark:text-stone-100 dark:active:bg-white/10'
                    }`}
                  >
                    <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full ${active ? 'bg-white/80 dark:bg-white/10' : 'bg-white/70 dark:bg-white/10'}`}>
                      <Icon size={20} strokeWidth={1.8} />
                    </span>
                    <span className="min-w-0">
                      {navLabel(item, state.settings).replace(/\//g, '/\u200b')}
                    </span>
                    {badges[item.id] && <span className="absolute top-2 right-2.5 rounded-full bg-red-600 px-1.5 text-[10px] leading-4 font-semibold text-white">{badges[item.id]}</span>}
                  </button>
                );
              })}
            </div>
            <div className="mt-3 flex items-stretch gap-3">
              <div className="flex min-w-0 flex-1 items-center justify-between gap-2 rounded-[22px] bg-stone-100/80 py-2.5 pr-2.5 pl-4 dark:bg-white/[0.06]">
                <span className="truncate text-[15px] font-semibold">Motyw</span>
                <div className="flex items-center gap-1 rounded-full bg-white/70 p-1 dark:bg-white/10" role="radiogroup" aria-label="Motyw aplikacji">
                  {['light', 'dark', 'pink', 'system'].map((t) => {
                    const TIcon = THEME_ICON[t];
                    const on = theme === t;
                    return (
                      <button
                        key={t}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        aria-label={THEME_LABEL[t]}
                        title={THEME_LABEL[t]}
                        onClick={() => actions.updateSettings({ theme: t })}
                        className={`flex h-9 w-9 items-center justify-center rounded-full transition-colors ${
                          on ? 'bg-white text-amber-500 shadow-sm dark:bg-neutral-700 dark:text-amber-300' : 'text-stone-500 dark:text-stone-400'
                        }`}
                      >
                        <TIcon size={18} />
                      </button>
                    );
                  })}
                </div>
              </div>
              {/* Konta i ustawienia – także z arkusza „Więcej”, obok przełącznika motywu */}
              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false);
                  onNavigate('settings');
                }}
                aria-current={view === 'settings' ? 'page' : undefined}
                aria-label="Konta i ustawienia"
                title="Konta i ustawienia"
                className={`flex shrink-0 flex-col items-center justify-center gap-0.5 rounded-[22px] px-4 text-[11px] font-semibold transition-colors ${
                  view === 'settings' ? 'bg-blue-100/80 text-blue-900 dark:bg-blue-500/15 dark:text-blue-200' : 'bg-stone-100/80 text-stone-700 active:bg-stone-200 dark:bg-white/[0.06] dark:text-stone-200 dark:active:bg-white/10'
                }`}
              >
                <Settings size={20} strokeWidth={1.8} />
                Ustawienia
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function BottomTab({ item, active, badge, onClick }) {
  const Icon = item.icon;
  return (
    <button
      type="button"
      data-tour={`nav-${item.id}`}
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      className={`flex min-w-0 flex-1 flex-col items-center gap-0.5 py-2 text-[10px] font-medium sm:text-[11px] ${active ? 'text-blue-600 dark:text-blue-400' : 'text-stone-500 dark:text-stone-400'}`}
    >
      <span className="relative">
        <Icon size={20} />
        {badge && (
          <span className="absolute -top-1 -right-2 min-w-4 rounded-full bg-red-600 px-1 text-[9px] leading-4 font-semibold text-white">{badge}</span>
        )}
      </span>
      {item.label}
    </button>
  );
}

// Zadania AI w toku (paragon, podsumowania newsów, Trener) – widoczne na każdej zakładce; po zakończeniu wynik i komunikat
function AiTasksBadge() {
  const tasks = useSyncExternalStore(subscribeTasks, runningTasks);
  if (!tasks.length) return null;
  const label = tasks.map((t) => t.label).join(', ');
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-700 dark:bg-blue-500/10 dark:text-blue-300" role="status" aria-label={`AI pracuje w tle: ${label}`} title={`AI pracuje w tle: ${label}`}>
      <Loader2 size={12} className="animate-spin" /> AI{tasks.length > 1 ? ` ×${tasks.length}` : ''}
    </span>
  );
}

export function Toast() {
  const { toast, dismissToast } = useApp();
  if (!toast) return null;
  const tones = {
    success: 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-500/20 dark:bg-emerald-950 dark:text-emerald-200',
    warn: 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-500/20 dark:bg-amber-950 dark:text-amber-200',
    error: 'border-red-200 bg-red-50 text-red-900 dark:border-red-500/20 dark:bg-red-950 dark:text-red-200',
    info: 'border-stone-200 bg-white text-stone-800 dark:border-white/10 dark:bg-neutral-900 dark:text-stone-200',
  };
  return (
    <div className="fixed inset-x-4 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-50 flex justify-center md:bottom-6" role="status" aria-live="polite">
      <button
        type="button"
        onClick={dismissToast}
        className={`max-w-md rounded-xl border px-4 py-2.5 text-left text-sm shadow-lg ${tones[toast.type] || tones.info}`}
      >
        {toast.message}
      </button>
    </div>
  );
}
