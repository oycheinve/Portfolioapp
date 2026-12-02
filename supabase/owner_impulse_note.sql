-- Zachcianki częściowe przy wpisach ręcznych: opis „Co było zachcianką?” (api/_lib/ownerBudget.js).
-- Uruchom raz w Supabase → SQL Editor (po supabase/owner_budget_tracking.sql). Bez tej kolumny aplikacja działa –
-- opis zachcianki jest wtedy zapisywany tylko w pozycjach wydatku (items).
alter table public.owner_expense_events add column if not exists impulse_note text not null default '';
alter table public.owner_expense_events drop constraint if exists owner_expense_events_impulse_note_len;
alter table public.owner_expense_events add constraint owner_expense_events_impulse_note_len check (char_length(impulse_note) <= 200);
