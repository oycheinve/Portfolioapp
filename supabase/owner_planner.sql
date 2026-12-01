-- Etap 2A – Planer Tygodnia właściciela (api/owner.js, op=planner). Uruchom raz w Supabase → SQL Editor.
-- Cała struktura planera w jednym dokumencie JSON (bloki planu zajęć, wpięte zadania, data startu Tygodnia A).
-- RLS włączone BEZ polityk dla klientów – odczyt i zapis wyłącznie przez serwer po sprawdzeniu właściciela.
-- Odhaczenia zadań wpiętych w planer zapisują się w istniejących tabelach zadań (done_at) – bez zmian w nich.
create table if not exists public.owner_planner (
  user_id uuid primary key references auth.users (id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.owner_planner enable row level security;
revoke all on table public.owner_planner from anon, authenticated;
grant all on table public.owner_planner to service_role;
