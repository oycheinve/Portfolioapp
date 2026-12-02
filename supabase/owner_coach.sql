-- Etap 3A / 3B – Osobisty Trener właściciela (api/owner.js, api/coach-intervention.js). Uruchom raz w Supabase.
-- Wymaga wcześniejszego supabase/owner_coach_profile.sql. RLS bez polityk dla klientów – tylko serwer (klucz serwisowy).

-- Pamięć Trenera: lekcje z 7 dni nauki, Profil Pamięci, raporty tygodnia, notatki – do podglądu, edycji i usuwania
create table if not exists public.owner_ai_memory (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('lesson', 'profile', 'report', 'insight', 'intervention', 'note')),
  topic text not null default '',
  content text not null default '' check (char_length(content) <= 4000),
  data jsonb,
  day date not null default current_date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists owner_ai_memory_user on public.owner_ai_memory (user_id, kind, created_at desc);
alter table public.owner_ai_memory enable row level security;
revoke all on table public.owner_ai_memory from anon, authenticated;
grant all on table public.owner_ai_memory to service_role;

-- Stan rozruchu i interwencji w profilu właściciela
alter table public.owner_coach_profile add column if not exists last_learning_at timestamptz;
alter table public.owner_coach_profile add column if not exists last_report_at timestamptz;
alter table public.owner_coach_profile add column if not exists last_intervention_at timestamptz;
alter table public.owner_coach_profile add column if not exists interventions_on boolean not null default true;
alter table public.owner_coach_profile add column if not exists guard_state jsonb not null default '{}'::jsonb;
