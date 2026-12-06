import { BarChart3, Layers, LayoutGrid, PiggyBank, ScanLine } from 'lucide-react';
import { useExpenseStats } from '../../lib/expenseStats.js';
import { useApp } from '../../state/AppContext.jsx';
import { TOGGLEABLE_MODULES, navLabel } from '../Layout.jsx';
import { Card, Toggle } from '../ui.jsx';

// Personalizacja: widoczność modułów w menu (zapis w ustawieniach użytkownika – Supabase przez user_id i localStorage)
// oraz tryb weryfikacji paragonów (podgląd i potwierdzenie albo zapis automatyczny w tle)// Ustawienia (podział na sekcje): widoczność modułów · porządkowanie list · budżet · paragony. Domyślny eksport
// (dawna sekcja „Moduły i widok”) – wszystkie karty razem; w Ustawieniach każda karta to osobna sekcja.
export default function ModulesCard() {
  return (
    <div className="space-y-4">
      <ModulesVisibilityCard />
      <ListsGroupingCard />
      <BudgetOptionsCard />
      <ReceiptsOptionsCard />
    </div>
  );
}

// Widoczne moduły w menu
export function ModulesVisibilityCard() {
  const { state, actions } = useApp();
  const modules = state.settings.modules || {};
  const setModule = (id, on) => actions.updateSettings({ modules: { ...modules, [id]: on } });
  const receiptReview = state.settings.receiptReview !== false;
  const hidden = TOGGLEABLE_MODULES.filter((n) => modules[n.id] === false).length;
  return (
    <>
      <Card title="Widoczne moduły" subtitle={hidden ? `Ukryte: ${hidden} – nadal dostępne z adresu, dane nie są usuwane` : 'Wszystkie moduły widoczne w menu'} icon={LayoutGrid}>
        <div className="grid gap-3 sm:grid-cols-2" role="group" aria-label="Widoczność modułów">
          {TOGGLEABLE_MODULES.map((n) => {
            const Icon = n.icon;
            return (
              <Toggle
                key={n.id}
                checked={modules[n.id] !== false}
                onChange={(v) => setModule(n.id, v)}
                label={
                  <span className="inline-flex items-center gap-1.5">
                    <Icon size={15} className="text-stone-400" /> {navLabel(n, state.settings)}
                  </span>
                }
              />
            );
          })}
        </div>
        <p className="mt-3 text-[11px] text-stone-500 dark:text-stone-400">Pulpit i Ustawienia są zawsze widoczne. Ukrycie modułu nie usuwa jego danych – po ponownym włączeniu wszystko wraca.</p>
      </Card>
    </>
  );
}

// Zakupy i Zadania – grupowanie według kategorii
export function ListsGroupingCard() {
  const { state, actions } = useApp();
  const modules = state.settings.modules || {};
  const setModule = (id, on) => actions.updateSettings({ modules: { ...modules, [id]: on } });
  const receiptReview = state.settings.receiptReview !== false;
  const hidden = TOGGLEABLE_MODULES.filter((n) => modules[n.id] === false).length;
  return (
    <>
      <Card title="Porządkowanie list" subtitle="Zakupy i Zadania" icon={Layers}>
        <Toggle
          checked={state.settings.groupByCategory !== false}
          onChange={(v) => actions.updateSettings({ groupByCategory: v })}
          label="Grupuj elementy według kategorii (AI i pamięć)"
          description={state.settings.groupByCategory !== false ? 'Produkty w Zakupach i zadania w Zadaniach są dzielone na sekcje kategorii; nowe pozycje rozpoznaje pamięć i AI.' : 'Wyłączone – zwykłe listy bez sekcji (kategorie i pamięć zostają zapisane).'}
        />
      </Card>
    </>
  );
}

// Budżet – dodatkowe kategorie (Z oszczędności)
export function BudgetOptionsCard() {
  const { state, actions } = useApp();
  const modules = state.settings.modules || {};
  const setModule = (id, on) => actions.updateSettings({ modules: { ...modules, [id]: on } });
  const receiptReview = state.settings.receiptReview !== false;
  const hidden = TOGGLEABLE_MODULES.filter((n) => modules[n.id] === false).length;
  return (
    <>
      <Card title="Budżet miesięczny" subtitle="Dodatkowe kategorie" icon={PiggyBank}>
        <Toggle
          checked={state.settings.budgetSavingsCategory === true}
          onChange={(v) => actions.updateSettings({ budgetSavingsCategory: v })}
          label="Kategoria „Z oszczędności”"
          description={
            state.settings.budgetSavingsCategory === true
              ? `Pierwszy wiersz tabeli budżetu i kategoria w „Dodaj zakup”: wydatki odejmowane od salda konta oszczędnościowego, poza RAZEM.${state.accounts.some((a) => a.type === 'SAVINGS') ? '' : ' Wymaga konta oszczędnościowego (Ustawienia → Konta).'}`
              : 'Wyłączone – budżet bez kategorii wydatków z konta oszczędnościowego (wcześniejsze wpisy i operacje na koncie zostają).'
          }
        />
      </Card>
    </>
  );
}

// Paragony – podgląd, kaucja, podział 50/50
export function ReceiptsOptionsCard() {
  const { state, actions } = useApp();
  const modules = state.settings.modules || {};
  const setModule = (id, on) => actions.updateSettings({ modules: { ...modules, [id]: on } });
  const receiptReview = state.settings.receiptReview !== false;
  const hidden = TOGGLEABLE_MODULES.filter((n) => modules[n.id] === false).length;
  return (
    <>
      <Card title={<>Skanowanie paragonów</>} subtitle="Podgląd przed zapisem" icon={ScanLine}>
        <Toggle
          checked={receiptReview}
          onChange={(v) => actions.updateSettings({ receiptReview: v })}
          label="Wymagaj potwierdzenia i podglądu po zeskanowaniu paragonu"
          description={receiptReview ? 'Po odczycie otwiera się ekran weryfikacji: sklep, data, pozycje, ceny i kategorie do poprawy przed zapisem.' : 'Paragon zapisuje się automatycznie w tle (wydatek w budżecie i historia paragonów) – korekty możliwe później.'}
        />
        <div className="mt-4 border-t border-stone-100 pt-4 dark:border-white/5">
          <Toggle
            checked={state.settings.receiptDeposit !== false}
            onChange={(v) => actions.updateSettings({ receiptDeposit: v })}
            label="Doliczaj kaucję 0,50 zł do napojów"
            description={state.settings.receiptDeposit !== false ? 'Każdy napój w butelce lub puszce na paragonie (× liczba sztuk) i jego szacowana cena na liście zakupów zawiera kaucję; osobne wiersze „KAUCJA” z paragonu nie są liczone drugi raz.' : 'Wyłączone – kwoty bez kaucji.'}
          />
        </div>
        <div className="mt-4 border-t border-stone-100 pt-4 dark:border-white/5">
          <Toggle
            checked={state.settings.receiptSplit === true}
            onChange={(v) => actions.updateSettings({ receiptSplit: v })}
            label="Włącz opcję dzielenia pozycji z paragonu na pół (np. ze współlokatorem/partnerem)"
            description={
              state.settings.receiptSplit === true
                ? `Na ekranie weryfikacji przy każdej pozycji (i dla całego paragonu) pojawi się „Podziel na pół (50/50)” – do budżetu i statystyk trafi połowa kwoty.${receiptReview ? '' : ' Wymaga włączonego podglądu paragonu powyżej.'}`
                : 'Wyłączone – cała kwota paragonu trafia do budżetu.'
            }
          />
        </div>
      </Card>
    </>
  );
}

// Statystyki wydatków – opcja dla wszystkich kont (domyślnie wyłączona); u właściciela zawsze włączone
export function ExpenseStatsCard() {
  const { state, actions } = useApp();
  const { isOwner } = useExpenseStats();
  const cur = state.settings.expenseStats || {};
  const on = isOwner || cur.on === true;
  const set = (patch) => actions.updateSettings({ expenseStats: { ...cur, ...patch } });
  return (
    <Card title="Statystyki wydatków" subtitle="Zachcianki, lista zakupów, nawyki" icon={BarChart3}>
      {isOwner ? (
        <p className="text-sm text-stone-600 dark:text-stone-300">Na Twoim koncie zawsze włączone (razem z Trenerem i Planerem).</p>
      ) : (
        <Toggle
          checked={on}
          onChange={(v) => set({ on: v })}
          label="Włącz rozszerzone statystyki wydatków"
          description={
            on
              ? 'Dodaj zakup: Zachcianka Nie / Częściowo / Całość. Kategorie „zmienna / z góry” (tryb Edytuj). Paragony: krótka notatka, zachcianka przy pozycji i porównanie z Listą zakupów (z listy / poza listą, odhaczanie listy, nauka z Twoich poprawek). Wykresy: potrzeby vs zachcianki, z listy vs poza listą. Miesięczne podsumowanie AI z komentarzem do nawyków – w tym samym zapytaniu co dotąd (kilkaset tokenów raz w miesiącu).'
              : 'Wyłączone – budżet, paragony i wykresy działają jak dotąd. Po włączeniu: zachcianki, porównanie paragonów z Listą zakupów, wykresy nawyków i komentarz AI w miesięcznym podsumowaniu.'
          }
        />
      )}
      {on && !isOwner && (
        <div className="mt-4 border-t border-stone-100 pt-4 dark:border-white/5">
          <Toggle
            checked={cur.requireNote !== false}
            onChange={(v) => set({ requireNote: v })}
            label="Wymagaj notatki przy każdym wpisie"
            description="„Dodaj zakup” zapisuje wydatek dopiero z krótką notatką (co i gdzie) – lepsze statystyki i komentarz AI. Zwrot kaucji – bez notatki."
          />
        </div>
      )}
      {on && !isOwner && <p className="mt-3 text-[11px] text-stone-500 dark:text-stone-400">Zapis statystyk na serwerze i porównanie z Listą zakupów w chmurze – po zalogowaniu; bez logowania statystyki działają na tym urządzeniu.</p>}
    </Card>
  );
}
