-- OPCJONALNE sprzątanie po usunięciu modułów „Analityk wyników spółek” i „Profile spółek”.
-- Aplikacja działa poprawnie BEZ uruchamiania tego skryptu (stare dane są ignorowane). Skrypt jest idempotentny –
-- można go uruchomić wielokrotnie. Supabase → SQL Editor → wklej całość → Run.
-- Moduły nie miały własnych tabel: dane leżały w kluczach portfolios.ui_prefs, w ai_jobs (tryb 'earnings')
-- i w licznikach ai_daily_counters (moduł 'earnings' – zostawiamy, bo tworzą historię zużycia i sumy).

-- 1) Klucze usuniętych modułów w ustawieniach widoków (wealth-app-earnings-*, wealth-app-company-profiles-*)
do $$
begin
  if to_regclass('public.portfolios') is not null
     and exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'portfolios' and column_name = 'ui_prefs') then
    update public.portfolios p
       set ui_prefs = coalesce((
             select jsonb_object_agg(e.key, e.value)
               from jsonb_each(p.ui_prefs) e
              where e.key not like 'wealth-app-earnings-%'
                and e.key not like 'wealth-app-company-profiles-%'), '{}'::jsonb)
     where jsonb_typeof(p.ui_prefs) = 'object'
       and exists (select 1 from jsonb_object_keys(p.ui_prefs) k
                    where k like 'wealth-app-earnings-%' or k like 'wealth-app-company-profiles-%');
  end if;
end $$;

-- 2) Nieodebrane zadania AI w tle dawnego Analityka
do $$
begin
  if to_regclass('public.ai_jobs') is not null then
    delete from public.ai_jobs where mode in ('earnings', 'earnings-interpret');
  end if;
end $$;

-- 3) Ewentualne tabele z wcześniejszych, ręcznych prób (aplikacja nigdy z nich nie korzystała)
drop table if exists public.company_profiles;
drop table if exists public.earnings_analyses;
drop table if exists public.earnings_history;
