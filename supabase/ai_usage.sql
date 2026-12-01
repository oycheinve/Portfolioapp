-- Zużycie AI i bezpiecznik dziennego limitu Gemini (api/_lib/aiQuota.js).
-- Uruchom raz w Supabase → SQL Editor. Bez tego pliku aplikacja działa jak dotąd (licznik po stronie serwera pominięty).
--
-- ai_daily_counters – jeden wiersz na (doba limitu Google, użytkownik, moduł AI):
--   calls            – wywołania Gemini (liczone do dziennego limitu klucza),
--   fallback_calls   – wywołania dostawców zapasowych (Groq / Mistral / OpenRouter),
--   tokens_in / out  – tokeny wejściowe / wyjściowe z odpowiedzi modeli,
--   background_calls – w tym zadania w tle, blocked – zadania w tle zablokowane bezpiecznikiem.
-- Zapis wyłącznie przez funkcje poniżej (klucz serwisowy na serwerze); użytkownik może tylko czytać swoje wiersze.

create table if not exists public.ai_daily_counters (
  day date not null,
  user_id uuid not null,
  module text not null,
  calls integer not null default 0,
  fallback_calls integer not null default 0,
  tokens_in bigint not null default 0,
  tokens_out bigint not null default 0,
  background_calls integer not null default 0,
  blocked integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (day, user_id, module)
);
create index if not exists ai_daily_counters_user_day on public.ai_daily_counters (user_id, day);

alter table public.ai_daily_counters enable row level security;
drop policy if exists "ai_daily_counters_select_own" on public.ai_daily_counters;
create policy "ai_daily_counters_select_own" on public.ai_daily_counters
  for select to authenticated using (auth.uid() = user_id);
-- brak polityk insert / update / delete – zmiany tylko funkcjami SECURITY DEFINER wywoływanymi przez serwer

-- Rezerwacja wywołania: atomowo (blokada doradcza na dobę) sprawdza sumę dzisiejszych wywołań wszystkich użytkowników;
-- zadanie w tle (p_background) przy sumie ≥ p_cap jest odrzucane, akcja użytkownika – zawsze przepuszczana.
create or replace function public.ai_quota_begin(p_user uuid, p_day date, p_module text, p_background boolean, p_cap integer)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_total integer;
begin
  perform pg_advisory_xact_lock(hashtext('ai_quota:' || p_day::text));
  select coalesce(sum(calls), 0) into v_total from public.ai_daily_counters where day = p_day;
  if p_background and p_cap > 0 and v_total >= p_cap then
    insert into public.ai_daily_counters (day, user_id, module, blocked)
    values (p_day, p_user, p_module, 1)
    on conflict (day, user_id, module) do update
      set blocked = public.ai_daily_counters.blocked + 1, updated_at = now();
    return jsonb_build_object('allowed', false, 'total', v_total);
  end if;
  insert into public.ai_daily_counters (day, user_id, module, calls, background_calls)
  values (p_day, p_user, p_module, 1, case when p_background then 1 else 0 end)
  on conflict (day, user_id, module) do update
    set calls = public.ai_daily_counters.calls + 1,
        background_calls = public.ai_daily_counters.background_calls + excluded.background_calls,
        updated_at = now();
  return jsonb_build_object('allowed', true, 'total', v_total + 1);
end;
$$;

-- Rozliczenie po zapytaniu: korekta rezerwacji o rzeczywistą liczbę wywołań Gemini (np. −1 przy wyniku z pamięci,
-- +1 przy ponowieniu na innym modelu), wywołania zapasowe i tokeny – atomowe przyrosty
create or replace function public.ai_quota_finish(p_user uuid, p_day date, p_module text, p_calls_delta integer, p_fallback integer, p_in bigint, p_out bigint)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.ai_daily_counters (day, user_id, module, calls, fallback_calls, tokens_in, tokens_out)
  values (p_day, p_user, p_module, greatest(p_calls_delta, 0), greatest(p_fallback, 0), greatest(p_in, 0), greatest(p_out, 0))
  on conflict (day, user_id, module) do update
    set calls = greatest(0, public.ai_daily_counters.calls + p_calls_delta),
        fallback_calls = public.ai_daily_counters.fallback_calls + greatest(p_fallback, 0),
        tokens_in = public.ai_daily_counters.tokens_in + greatest(p_in, 0),
        tokens_out = public.ai_daily_counters.tokens_out + greatest(p_out, 0),
        updated_at = now();
end;
$$;

revoke all on function public.ai_quota_begin(uuid, date, text, boolean, integer) from public, anon, authenticated;
revoke all on function public.ai_quota_finish(uuid, date, text, integer, integer, bigint, bigint) from public, anon, authenticated;
grant execute on function public.ai_quota_begin(uuid, date, text, boolean, integer) to service_role;
grant execute on function public.ai_quota_finish(uuid, date, text, integer, integer, bigint, bigint) to service_role;

-- Sprzątanie: wiersze starsze niż 13 miesięcy (opcjonalnie, np. raz w miesiącu)
-- delete from public.ai_daily_counters where day < current_date - interval '13 months';
