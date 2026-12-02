-- Podpunkty zadań dziennych i miesięcznych (checklista w zadaniu) – jak supabase/weekly_subtasks.sql.
-- Uruchom raz w Supabase → SQL Editor (po supabase/daily_tasks.sql i supabase/monthly_tasks.sql). Idempotentny.
-- • <tabela>.subtasks – definicja podpunktów [{ "id", "title" }], domyślnie [] (zadania bez podpunktów – jak dotąd).
-- • daily_subtask_logs / monthly_subtask_logs – odhaczenie podpunktu w danym dniu / miesiącu. Semantyka
--   daily_task_logs / monthly_task_logs bez zmian: wiersz = całe zadanie wykonane (zapisywany dopiero po odhaczeniu
--   wszystkich podpunktów, usuwany po odznaczeniu któregokolwiek).
-- Bez tego skryptu aplikacja działa jak dotąd (podpunkty w dziennych i miesięcznych niedostępne po zalogowaniu).

-- ── Zadania dzienne ──
alter table public.daily_tasks add column if not exists subtasks jsonb not null default '[]'::jsonb;
alter table public.daily_tasks drop constraint if exists daily_tasks_subtasks_array;
alter table public.daily_tasks add constraint daily_tasks_subtasks_array check (jsonb_typeof(subtasks) = 'array' and jsonb_array_length(subtasks) <= 50);

create table if not exists public.daily_subtask_logs (
  task_id uuid not null references public.daily_tasks (id) on delete cascade,
  day date not null,
  subtask_id text not null check (char_length(subtask_id) between 1 and 64),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  completed_at timestamptz not null default now(),
  primary key (task_id, day, subtask_id)
);
create index if not exists daily_subtask_logs_user_idx on public.daily_subtask_logs (user_id, day);
alter table public.daily_subtask_logs enable row level security;

drop policy if exists "daily_subtask_logs_select_own" on public.daily_subtask_logs;
drop policy if exists "daily_subtask_logs_insert_own" on public.daily_subtask_logs;
drop policy if exists "daily_subtask_logs_update_own" on public.daily_subtask_logs;
drop policy if exists "daily_subtask_logs_delete_own" on public.daily_subtask_logs;
create policy "daily_subtask_logs_select_own" on public.daily_subtask_logs
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "daily_subtask_logs_insert_own" on public.daily_subtask_logs
  for insert to authenticated with check (
    (select auth.uid()) = user_id
    and exists (select 1 from public.daily_tasks t where t.id = task_id and t.user_id = (select auth.uid()))
  );
create policy "daily_subtask_logs_update_own" on public.daily_subtask_logs
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "daily_subtask_logs_delete_own" on public.daily_subtask_logs
  for delete to authenticated using ((select auth.uid()) = user_id);
revoke all on public.daily_subtask_logs from anon;
grant select, insert, update, delete on public.daily_subtask_logs to authenticated;

-- ── Zadania miesięczne ──
alter table public.monthly_tasks add column if not exists subtasks jsonb not null default '[]'::jsonb;
alter table public.monthly_tasks drop constraint if exists monthly_tasks_subtasks_array;
alter table public.monthly_tasks add constraint monthly_tasks_subtasks_array check (jsonb_typeof(subtasks) = 'array' and jsonb_array_length(subtasks) <= 50);

create table if not exists public.monthly_subtask_logs (
  task_id uuid not null references public.monthly_tasks (id) on delete cascade,
  month text not null check (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  subtask_id text not null check (char_length(subtask_id) between 1 and 64),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  completed_at timestamptz not null default now(),
  primary key (task_id, month, subtask_id)
);
create index if not exists monthly_subtask_logs_user_idx on public.monthly_subtask_logs (user_id, month);
alter table public.monthly_subtask_logs enable row level security;

drop policy if exists "monthly_subtask_logs_select_own" on public.monthly_subtask_logs;
drop policy if exists "monthly_subtask_logs_insert_own" on public.monthly_subtask_logs;
drop policy if exists "monthly_subtask_logs_update_own" on public.monthly_subtask_logs;
drop policy if exists "monthly_subtask_logs_delete_own" on public.monthly_subtask_logs;
create policy "monthly_subtask_logs_select_own" on public.monthly_subtask_logs
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "monthly_subtask_logs_insert_own" on public.monthly_subtask_logs
  for insert to authenticated with check (
    (select auth.uid()) = user_id
    and exists (select 1 from public.monthly_tasks t where t.id = task_id and t.user_id = (select auth.uid()))
  );
create policy "monthly_subtask_logs_update_own" on public.monthly_subtask_logs
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "monthly_subtask_logs_delete_own" on public.monthly_subtask_logs
  for delete to authenticated using ((select auth.uid()) = user_id);
revoke all on public.monthly_subtask_logs from anon;
grant select, insert, update, delete on public.monthly_subtask_logs to authenticated;
