-- „Mój Profil i Strategia” właściciela aplikacji (api/owner.js). Uruchom raz w Supabase → SQL Editor.
-- Dostęp WYŁĄCZNIE przez serwer (/api/owner, klucz serwisowy) po sprawdzeniu właściciela (OWNER_EMAIL na serwerze):
-- RLS włączone bez żadnych polityk dla klientów – zwykłe konta (anon / authenticated) nie odczytają ani nie zapiszą
-- tej tabeli nawet bezpośrednio przez API Supabase.

create table if not exists public.owner_coach_profile (
  user_id uuid primary key references auth.users (id) on delete cascade,
  age integer check (age is null or age between 0 and 120),
  monthly_net_income numeric(14, 2) check (monthly_net_income is null or monthly_net_income >= 0),
  monthly_living_costs numeric(14, 2) check (monthly_living_costs is null or monthly_living_costs >= 0),
  main_goal text not null default '' check (char_length(main_goal) <= 6000),
  strategy text not null default '' check (char_length(strategy) <= 6000),
  habits_context text not null default '' check (char_length(habits_context) <= 6000),
  budget_rules text not null default '' check (char_length(budget_rules) <= 6000),
  -- 28-dniowy rozruch Trenera: 21 dni obserwacji → 7 dni nauki (learning_day 1–7) → active
  observation_started_at date,
  learning_started_at date,
  coach_phase text not null default 'observing' check (coach_phase in ('observing', 'learning', 'active')),
  learning_day smallint not null default 0 check (learning_day between 0 and 7),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.owner_coach_profile enable row level security;
-- celowo brak polityk select / insert / update / delete dla anon i authenticated
revoke all on table public.owner_coach_profile from anon, authenticated;
grant all on table public.owner_coach_profile to service_role;
