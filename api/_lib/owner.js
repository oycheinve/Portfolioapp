// Bramka właściciela – wyłącznie po stronie serwera. Adres właściciela jest tylko w zmiennej środowiskowej
// OWNER_EMAIL (Vercel; nigdy z prefiksem VITE_, nigdy w kodzie aplikacji ani w repozytorium). Klient dostaje
// jedynie { isOwner: true / false } – bez adresu e-mail.
// requireOwner(req): token JWT Supabase z nagłówka Authorization → użytkownik (auth.getUser) → porównanie
// user.email z OWNER_EMAIL bez rozróżniania wielkości liter; adres musi być potwierdzony. Brak OWNER_EMAIL –
// nikt nie jest właścicielem. Chronione endpointy odrzucają inne konta kodem 403.
import { createClient } from '@supabase/supabase-js';
import { env, supabaseAnyKey, supabaseServiceKey, supabaseUrl } from '../_env.js';

const norm = (v) => String(v || '').trim().toLowerCase();
export const ownerConfigured = () => !!norm(env('OWNER_EMAIL'));

let service = null;
export function serviceDb() {
  if (!supabaseUrl() || !supabaseServiceKey()) return null;
  service ||= createClient(supabaseUrl(), supabaseServiceKey(), { auth: { persistSession: false, autoRefreshToken: false } });
  return service;
}

const bearer = (req) => String(req.headers?.authorization || '').replace(/^Bearer\s+/i, '').trim();

// Zalogowany użytkownik z tokenu (null – brak / nieważny token albo brak konfiguracji Supabase)
export async function userFromRequest(req) {
  const token = bearer(req);
  if (!token || !supabaseUrl() || !supabaseAnyKey()) return null;
  try {
    const sb = createClient(supabaseUrl(), supabaseAnyKey(), { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await sb.auth.getUser(token);
    return !error && data?.user ? data.user : null;
  } catch {
    return null;
  }
}

export const isOwnerUser = (user) => {
  const owner = norm(env('OWNER_EMAIL'));
  if (!owner || !user?.email) return false;
  // Adres potwierdzony – konto założone na cudzy adres bez potwierdzenia nie przejmuje uprawnień
  if (!user.email_confirmed_at && !user.confirmed_at) return false;
  return norm(user.email) === owner;
};

// { ok: true, userId } albo { ok: false, status: 401 | 403, error }
export async function requireOwner(req) {
  const user = await userFromRequest(req);
  if (!user) return { ok: false, status: 401, error: 'Zaloguj się' };
  if (!isOwnerUser(user)) return { ok: false, status: 403, error: 'Brak dostępu' };
  return { ok: true, userId: user.id };
}

// Dowolne zalogowane konto (funkcje dostępne po włączeniu w Ustawieniach): { ok, userId, isOwner }
export async function requireUser(req) {
  const user = await userFromRequest(req);
  if (!user) return { ok: false, status: 401, error: 'Zaloguj się' };
  return { ok: true, userId: user.id, isOwner: isOwnerUser(user) };
}
