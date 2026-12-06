// Kopia zapasowa (JSON) – dane trzymane w osobnych tabelach Supabase po zalogowaniu (poza stanem portfela i uiPrefs):
// zadania dzienne / tygodniowe / miesięczne z historią odhaczeń i listy zakupów z pozycjami, a u właściciela –
// „Mój Profil i Strategia” (przez serwer, /api/owner). Portfel, budżet i paragony są
// już w kopii (stan aplikacji + klucze wealth-app-* w uiPrefs). W trybie lokalnym te tabele nie istnieją – zadania
// i zakupy są w kluczach wealth-app-*-v1 (uiPrefs).
// Import: wiersze przypisywane zalogowanemu użytkownikowi i scalane (upsert po kluczu głównym) – rodzice przed
// dziećmi; tabela, której nie ma w bazie, jest pomijana z informacją.
import { getSession, getClient, isLocalMode } from './cloud.js';
import { ownerApi, ownerSnapshot, restoreProfile } from './owner.js';
import { expenseStatsOn } from './expenseStats.js';

// Kolejność: tabele nadrzędne przed zależnymi (klucze obce)
export const CLOUD_TABLES = ['daily_tasks', 'daily_task_logs', 'daily_subtask_logs', 'weekly_tasks', 'weekly_task_logs', 'weekly_subtask_logs', 'monthly_tasks', 'monthly_task_logs', 'monthly_subtask_logs', 'shopping_lists', 'shopping_items'];
export const CLOUD_TABLE_LABELS = {
  daily_tasks: 'Zadania dzienne',
  daily_task_logs: 'Zadania dzienne – odhaczenia',
  weekly_tasks: 'Zadania tygodniowe',
  weekly_task_logs: 'Zadania tygodniowe – odhaczenia',
  weekly_subtask_logs: 'Zadania tygodniowe – podpunkty',
  daily_subtask_logs: 'Zadania dzienne – podpunkty',
  monthly_subtask_logs: 'Zadania miesięczne – podpunkty',
  monthly_tasks: 'Zadania miesięczne',
  monthly_task_logs: 'Zadania miesięczne – postęp',
  shopping_lists: 'Listy zakupów',
  shopping_items: 'Pozycje list zakupów',
};
const missing = (e) => ['42P01', 'PGRST205'].includes(e?.code) || /does not exist|could not find the table/i.test(e?.message || '');

async function sessionUser() {
  if (isLocalMode()) return null;
  try {
    return (await getSession())?.user || null;
  } catch {
    return null;
  }
}

// { cloudTables, ownerProfile } do dołączenia do pliku kopii (puste obiekty – brak logowania)
export async function exportCloudData() {
  const user = await sessionUser();
  if (!user) return {};
  const sb = await getClient();
  const tables = {};
  await Promise.all(
    CLOUD_TABLES.map(async (t) => {
      try {
        const { data, error } = await sb.from(t).select('*').eq('user_id', user.id);
        if (!error) tables[t] = data || [];
      } catch {
        // tabela niedostępna – pominięta
      }
    }),
  );
  const out = Object.keys(tables).length ? { cloudTables: tables } : {};
  const owner = ownerSnapshot();
  if (owner.isOwner && owner.profile) {
    const { exists, updatedAt, ...profile } = owner.profile; // eslint-disable-line no-unused-vars
    out.ownerProfile = profile;
  }
  // Tabele statystyk wydatków (zdarzenia, bazy i migawki budżetu; u właściciela także Planer i pamięć Trenera) – przez serwer
  if (expenseStatsOn()) {
    try {
      const r = await ownerApi('export');
      if (r.status === 200 && r.body?.tables) out.ownerTables = r.body.tables;
    } catch {
      // bez tabel właściciela
    }
  }
  return out;
}

// Odtworzenie z kopii: { restored: { tabela: liczba }, skipped: [opis], profile: bool }
export async function importCloudData({ cloudTables, ownerProfile, ownerTables } = {}) {
  const result = { restored: {}, skipped: [], profile: false, ownerRows: 0 };
  const hasTables = cloudTables && typeof cloudTables === 'object' && Object.values(cloudTables).some((r) => Array.isArray(r) && r.length);
  if (!hasTables && !ownerProfile && !ownerTables) return result;
  const user = await sessionUser();
  if (!user) {
    if (hasTables) result.skipped.push('zadania i listy zakupów z chmury – zaloguj się, aby je przywrócić');
    return result;
  }
  const sb = await getClient();
  for (const t of CLOUD_TABLES) {
    const rows = Array.isArray(cloudTables?.[t]) ? cloudTables[t].filter((r) => r && typeof r === 'object') : [];
    if (!rows.length) continue;
    const mine = rows.map((r) => ({ ...r, user_id: user.id }));
    try {
      for (let i = 0; i < mine.length; i += 500) {
        const { error } = await sb.from(t).upsert(mine.slice(i, i + 500));
        if (error) throw error;
      }
      result.restored[t] = mine.length;
    } catch (e) {
      result.skipped.push(`${CLOUD_TABLE_LABELS[t] || t}: ${missing(e) ? 'brak tabeli w bazie' : e.message}`);
    }
  }
  if (ownerProfile) result.profile = await restoreProfile(ownerProfile).catch(() => false);
  if (ownerTables && expenseStatsOn()) {
    try {
      const r = await ownerApi('import', { method: 'POST', body: { tables: ownerTables } });
      if (r.status === 200) result.ownerRows = Object.values(r.body?.restored || {}).reduce((a, b) => a + b, 0);
      else result.skipped.push(`dane właściciela: ${r.body?.error || `HTTP ${r.status}`}`);
    } catch (e) {
      result.skipped.push(`dane właściciela: ${e.message}`);
    }
  }
  return result;
}
