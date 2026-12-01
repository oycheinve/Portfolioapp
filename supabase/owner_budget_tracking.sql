-- Etap 1B – ciche zbieranie danych właściciela (api/owner.js). Uruchom raz w Supabase → SQL Editor.
-- Wszystkie tabele: RLS włączone BEZ polityk dla klientów – odczyt i zapis wyłącznie przez serwer (klucz serwisowy)
-- po sprawdzeniu właściciela (OWNER_EMAIL na serwerze). Zwykłe konta nie mają do nich dostępu.
-- Czas odhaczenia zadań: istniejąca kolumna done_at (timestamptz) w daily/weekly/monthly_task_logs – bez zmian.

-- 1) Wydatki i paragony: zachcianki oraz zgodność z Listą zakupów
create table if not exists public.owner_expense_events (
  id text not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('manual', 'receipt')),
  occurred_at timestamptz not null default now(),
  day date not null,
  month text not null check (month ~ '^\d{4}-\d{2}$'),
  category text not null default '',
  amount numeric(14, 2) not null default 0,
  note text not null default '' check (char_length(note) <= 200),
  is_impulse boolean not null default false,
  impulse_amount numeric(14, 2) not null default 0,
  planned_list_amount numeric(14, 2) not null default 0,
  off_list_amount numeric(14, 2) not null default 0,
  list_open_items integer not null default 0,
  matched_count integer not null default 0,
  count_in_list_stats boolean not null default false,
  items jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);
create index if not exists owner_expense_events_month on public.owner_expense_events (user_id, month);

-- 2) Bazowy plan miesiąca: limity kategorii z pierwszego zapisu w miesiącu (zwykle dni 1–5), potem stałe
create table if not exists public.owner_budget_baselines (
  user_id uuid not null references auth.users (id) on delete cascade,
  month text not null check (month ~ '^\d{4}-\d{2}$'),
  plan jsonb not null default '{}'::jsonb,
  total_plan numeric(14, 2) not null default 0,
  captured_at timestamptz not null default now(),
  frozen boolean not null default false,
  primary key (user_id, month)
);

-- 3) Codzienne migawki limitów: typ zmiany względem BAZY miesiąca (realokacja vs pompowanie budżetu)
create table if not exists public.owner_budget_snapshots (
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  month text not null check (month ~ '^\d{4}-\d{2}$'),
  plan jsonb not null default '{}'::jsonb,
  total_plan numeric(14, 2) not null default 0,
  baseline_total numeric(14, 2) not null default 0,
  change_type text not null default 'none' check (change_type in ('baseline', 'none', 'reallocation', 'plan_inflation')),
  inflation_amount numeric(14, 2) not null default 0,
  deltas jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, day)
);
create index if not exists owner_budget_snapshots_month on public.owner_budget_snapshots (user_id, month);

alter table public.owner_expense_events enable row level security;
alter table public.owner_budget_baselines enable row level security;
alter table public.owner_budget_snapshots enable row level security;
revoke all on table public.owner_expense_events from anon, authenticated;
revoke all on table public.owner_budget_baselines from anon, authenticated;
revoke all on table public.owner_budget_snapshots from anon, authenticated;
grant all on table public.owner_expense_events to service_role;
grant all on table public.owner_budget_baselines to service_role;
grant all on table public.owner_budget_snapshots to service_role;
