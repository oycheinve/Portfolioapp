-- Podpunkty zadań tygodniowych (checklista wewnątrz zadania). Uruchom raz w Supabase → SQL Editor (po
-- supabase/weekly_tasks.sql). Skrypt jest idempotentny – można go uruchomić ponownie.
-- • weekly_tasks.subtasks – definicja podpunktów: tablica JSON [{ "id": "...", "title": "..." }], domyślnie [] –
--   zadania bez podpunktów działają dokładnie jak dotąd.
-- • weekly_subtask_logs – odhaczenie pojedynczego podpunktu w danym tygodniu. Semantyka weekly_task_logs bez zmian:
--   wiersz w weekly_task_logs = całe zadanie wykonane (aplikacja zapisuje go dopiero po odhaczeniu wszystkich
--   podpunktów i usuwa po odznaczeniu któregokolwiek).
-- Bez tego skryptu aplikacja działa jak dotąd (podpunkty są wtedy niedostępne po zalogowaniu).

alter table public.weekly_tasks add column if not exists subtasks jsonb not null default '[]'::jsonb;
alter table public.weekly_tasks drop constraint if exists weekly_tasks_subtasks_array;
alter table public.weekly_tasks add constraint weekly_tasks_subtasks_array check (jsonb_typeof(subtasks) = 'array' and jsonb_array_length(subtasks) <= 50);

create table if not exists public.weekly_subtask_logs (
  task_id uuid not null references public.weekly_tasks (id) on delete cascade,
  week_id text not null check (week_id ~ '^\d{4}-W\d{2}$'),
  subtask_id text not null check (char_length(subtask_id) between 1 and 64),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  completed_at timestamptz not null default now(),
  primary key (task_id, week_id, subtask_id)
);

create index if not exists weekly_subtask_logs_user_week_idx on public.weekly_subtask_logs (user_id, week_id);

alter table public.weekly_subtask_logs enable row level security;

drop policy if exists "weekly_subtask_logs_select_own" on public.weekly_subtask_logs;
drop policy if exists "weekly_subtask_logs_insert_own" on public.weekly_subtask_logs;
drop policy if exists "weekly_subtask_logs_update_own" on public.weekly_subtask_logs;
drop policy if exists "weekly_subtask_logs_delete_own" on public.weekly_subtask_logs;

create policy "weekly_subtask_logs_select_own" on public.weekly_subtask_logs
  for select to authenticated using ((select auth.uid()) = user_id);
-- Odhaczenie tylko dla podpunktu własnego zadania
create policy "weekly_subtask_logs_insert_own" on public.weekly_subtask_logs
  for insert to authenticated with check (
    (select auth.uid()) = user_id
    and exists (select 1 from public.weekly_tasks t where t.id = task_id and t.user_id = (select auth.uid()))
  );
create policy "weekly_subtask_logs_update_own" on public.weekly_subtask_logs
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "weekly_subtask_logs_delete_own" on public.weekly_subtask_logs
  for delete to authenticated using ((select auth.uid()) = user_id);

revoke all on public.weekly_subtask_logs from anon;
grant select, insert, update, delete on public.weekly_subtask_logs to authenticated;
