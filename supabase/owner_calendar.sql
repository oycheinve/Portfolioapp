-- Kalendarz właściciela (iCal) – api/owner.js (op=calendar, op=calendar-sync / alias /api/calendar-sync) i api/push-cron.
-- Uruchom raz w Supabase → SQL Editor → New query → wklej całość → Run. Skrypt jest idempotentny.
-- Wymaga wcześniejszych supabase/daily_tasks.sql i supabase/weekly_tasks.sql.
-- Adres kalendarza NIE trafia do bazy – jest wyłącznie w zmiennej GOOGLE_CALENDAR_ICS_URL na Vercelu.

-- 1. Lekki wycinek wydarzeń (30 dni wstecz + 14 dni naprzód) i kontekst parsera z „Mój Profil i Strategia”.
--    RLS włączone bez polityk – zwykłe konta (anon / authenticated) nie odczytają tej tabeli; dostęp tylko serwera
--    (klucz serwisowy) po sprawdzeniu właściciela (OWNER_EMAIL).
create table if not exists public.owner_calendar_cache (
  user_id uuid primary key references auth.users (id) on delete cascade,
  events jsonb not null default '[]'::jsonb,
  context jsonb not null default '{}'::jsonb,
  stats jsonb not null default '{}'::jsonb,
  status text not null default 'new',
  error text,
  synced_at timestamptz,
  checked_at timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.owner_calendar_cache enable row level security;
revoke all on table public.owner_calendar_cache from anon, authenticated;
grant all on table public.owner_calendar_cache to service_role;

-- 2. Zadania z kalendarza (prefiksy „! ” i „T: ”): identyfikator wydarzenia – deduplikacja i aktualizacja po edycji.
--    Kolumna opcjonalna (null dla zadań dodanych ręcznie) – istniejące zadania i aplikacja działają bez zmian.
alter table public.daily_tasks add column if not exists calendar_event_uid text;
alter table public.weekly_tasks add column if not exists calendar_event_uid text;
create unique index if not exists daily_tasks_calendar_uid on public.daily_tasks (user_id, calendar_event_uid) where calendar_event_uid is not null;
create unique index if not exists weekly_tasks_calendar_uid on public.weekly_tasks (user_id, calendar_event_uid) where calendar_event_uid is not null;
