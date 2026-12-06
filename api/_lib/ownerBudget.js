// Etap 1B – dane właściciela zbierane bez AI (0 tokenów): zdarzenia wydatków / paragonów (zachcianki, zgodność
// z Listą zakupów) i codzienne migawki limitów budżetu z klasyfikacją zmian względem BAZY miesiąca.
// Tabele: supabase/owner_budget_tracking.sql (dostęp tylko kluczem serwisowym, po requireOwner w api/owner.js).

const MONTH = /^\d{4}-\d{2}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const money = (v) => {
  const n = round2(v);
  return Number.isFinite(n) ? Math.max(-10_000_000, Math.min(10_000_000, n)) : 0;
};
const str = (v, n) => String(v ?? '').trim().slice(0, n);

// ── Plan miesiąca: [{ id, name, planned, variable }] → { id: { name, planned, variable } } ──
export function normPlan(list) {
  const out = {};
  for (const r of (Array.isArray(list) ? list : []).slice(0, 120)) {
    const id = str(r?.id, 60);
    if (!id) continue;
    out[id] = { name: str(r.name, 80), planned: money(r.planned), ...(r.variable ? { variable: true } : {}) };
  }
  return out;
}
export const planTotal = (plan) => round2(Object.values(plan || {}).reduce((s, r) => s + (Number(r.planned) || 0), 0));

// Klasyfikacja względem bazy: realokacja (suma ≤ bazowej – przerzucenie między kategoriami) albo pompowanie budżetu
// (suma ponad bazę); deltas – kierunki zmian per kategoria w skali miesiąca (skąd ubyło, dokąd przybyło)
export function classifyPlan(base, plan) {
  const baseTotal = planTotal(base);
  const total = planTotal(plan);
  const ids = [...new Set([...Object.keys(base || {}), ...Object.keys(plan || {})])];
  const deltas = ids
    .map((id) => {
      const delta = round2((Number(plan?.[id]?.planned) || 0) - (Number(base?.[id]?.planned) || 0));
      return { id, name: plan?.[id]?.name || base?.[id]?.name || '', delta, direction: delta < 0 ? 'from' : 'to', ...(plan?.[id]?.variable || base?.[id]?.variable ? { variable: true } : {}) };
    })
    .filter((d) => Math.abs(d.delta) >= 0.01)
    .sort((a, b) => a.delta - b.delta);
  if (!deltas.length) return { changeType: 'none', total, baseTotal, inflation: 0, deltas };
  if (total <= baseTotal + 0.005) return { changeType: 'reallocation', total, baseTotal, inflation: 0, deltas };
  return { changeType: 'plan_inflation', total, baseTotal, inflation: round2(total - baseTotal), deltas };
}

// Migawka dnia: baza miesiąca = pierwszy zapis planu w miesiącu (zwykle dni 1–5), potem stała – dzięki temu zmiany
// z 2. dnia i z 18. dnia porównywane są z tym samym punktem (np. −80 zł z Pociągów i +80 zł do Jedzenia = realokacja)
export async function budgetSnapshot(db, userId, body) {
  const month = str(body?.month, 7);
  const day = str(body?.day, 10);
  if (!MONTH.test(month) || !DAY.test(day) || day.slice(0, 7) !== month) return { status: 400, body: { error: 'Nieprawidłowy miesiąc / dzień' } };
  const plan = normPlan(body.plan);
  const total = planTotal(plan);
  const { data: baseRow, error: e1 } = await db.from('owner_budget_baselines').select('plan, total_plan, frozen').eq('user_id', userId).eq('month', month).maybeSingle();
  if (e1) throw e1;
  let base = baseRow;
  let changeType = null;
  const now = new Date().toISOString();
  if (!base) {
    base = { plan, total_plan: total, frozen: true };
    const { error } = await db.from('owner_budget_baselines').upsert({ user_id: userId, month, plan, total_plan: total, frozen: true, captured_at: now }, { onConflict: 'user_id,month' });
    if (error) throw error;
    changeType = 'baseline';
  }
  const c = classifyPlan(base.plan, plan);
  const row = { user_id: userId, day, month, plan, total_plan: total, baseline_total: planTotal(base.plan), change_type: changeType || c.changeType, inflation_amount: changeType ? 0 : c.inflation, deltas: changeType ? [] : c.deltas, updated_at: now };
  const { error } = await db.from('owner_budget_snapshots').upsert(row, { onConflict: 'user_id,day' });
  if (error) throw error;
  return { status: 200, body: { ok: true, changeType: row.change_type, total, baselineTotal: row.baseline_total, inflation: row.inflation_amount, deltas: row.deltas } };
}

// ── Zdarzenie wydatku / paragonu ──
function normItems(list) {
  return (Array.isArray(list) ? list : []).slice(0, 200).map((it) => ({
    name: str(it?.name, 120),
    amount: money(it?.amount),
    category: str(it?.category, 80),
    isImpulse: it?.isImpulse === true,
    matched: it?.matched ? str(it.matched, 120) : null,
    ...(Number.isFinite(Number(it?.estimate)) && it?.estimate !== null && it?.estimate !== undefined ? { estimate: money(it.estimate) } : {}),
  }));
}
export async function saveExpense(db, userId, b) {
  const id = str(b?.id, 80);
  const day = str(b?.day, 10);
  if (!id || !DAY.test(day)) return { status: 400, body: { error: 'Brak id albo dnia' } };
  const kind = b.kind === 'receipt' ? 'receipt' : 'manual';
  const row = {
    id,
    user_id: userId,
    kind,
    occurred_at: Number.isFinite(Date.parse(b.occurredAt)) ? new Date(b.occurredAt).toISOString() : new Date().toISOString(),
    day,
    month: MONTH.test(str(b.month, 7)) ? str(b.month, 7) : day.slice(0, 7),
    category: str(b.category, 200),
    amount: money(b.amount),
    note: str(b.note, 200),
    is_impulse: b.isImpulse === true || money(b.impulseAmount) > 0,
    impulse_amount: Math.max(0, money(b.impulseAmount)),
    planned_list_amount: Math.max(0, money(b.plannedListAmount)),
    off_list_amount: Math.max(0, money(b.offListAmount)),
    list_open_items: Math.max(0, Math.min(10000, Math.round(Number(b.listOpenItems) || 0))),
    matched_count: Math.max(0, Math.min(10000, Math.round(Number(b.matchedCount) || 0))),
    count_in_list_stats: b.countInListStats === true,
    items: normItems(b.items),
    updated_at: new Date().toISOString(),
    ...(str(b.impulseNote, 200) ? { impulse_note: str(b.impulseNote, 200) } : {}),
  };
  let { error } = await db.from('owner_expense_events').upsert(row, { onConflict: 'user_id,id' });
  // Kolumna impulse_note jeszcze nie dodana (SQL nieuruchomiony) – zapis bez niej (opis zachcianki i tak jest w items)
  if (error && 'impulse_note' in row && /impulse_note/.test(error.message || '')) {
    const { impulse_note: _skip, ...rest } = row; // eslint-disable-line no-unused-vars
    ({ error } = await db.from('owner_expense_events').upsert(rest, { onConflict: 'user_id,id' }));
  }
  if (error) throw error;
  return { status: 200, body: { ok: true } };
}
export async function deleteExpense(db, userId, id) {
  const key = str(id, 80);
  if (!key) return { status: 400, body: { error: 'Brak id' } };
  const { error } = await db.from('owner_expense_events').delete().eq('user_id', userId).eq('id', key);
  if (error) throw error;
  return { status: 200, body: { ok: true } };
}

// ── Kopia zapasowa tabel właściciela ──
export const OWNER_TABLES = { owner_expense_events: 'user_id,id', owner_budget_baselines: 'user_id,month', owner_budget_snapshots: 'user_id,day', owner_planner: 'user_id', owner_ai_memory: 'id' };
export const STATS_TABLES = ['owner_expense_events', 'owner_budget_baselines', 'owner_budget_snapshots'];
// only – lista tabel (inne konta: tylko statystyki wydatków); null – wszystkie (właściciel)
export async function exportOwnerTables(db, userId, only = null) {
  const out = {};
  for (const t of Object.keys(OWNER_TABLES).filter((x) => !only || only.includes(x))) {
    const { data, error } = await db.from(t).select('*').eq('user_id', userId);
    if (error) {
      if (['42P01', 'PGRST205'].includes(error.code)) continue; // tabela jeszcze nieutworzona – pominięta
      throw error;
    }
    out[t] = data || [];
  }
  return out;
}
export async function importOwnerTables(db, userId, tables, only = null) {
  const restored = {};
  for (const [t, conflict] of Object.entries(OWNER_TABLES).filter(([x]) => !only || only.includes(x))) {
    const rows = (Array.isArray(tables?.[t]) ? tables[t] : []).filter((r) => r && typeof r === 'object').slice(0, 20000).map((r) => ({ ...r, user_id: userId }));
    for (let i = 0; i < rows.length; i += 500) {
      const { error } = await db.from(t).upsert(rows.slice(i, i + 500), { onConflict: conflict });
      if (error) throw error;
    }
    restored[t] = rows.length;
  }
  return restored;
}
