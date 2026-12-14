// Przegląd tygodnia → „Wydatki tygodnia” (tylko właściciel, 0 tokenów AI): dokładne statystyki wydatków z dziennika
// Budżetu (`wealth-app-budget-log-v1`) i zeskanowanych paragonów za okres przeglądu, z porównaniem z poprzednimi 7 dniami.
// Bez przelewów na konta oszczędnościowe; zwroty kaucji i korekty pomniejszają wydatki (jak w tabeli Budżetu).
import { isTransferRow, readBudget, readBudgetLog } from './budget.js';
import { readReceipts } from './receipts.js';
import { isDepositRefund, localDate, WEEKDAYS } from './spendingStats.js';
import { shopFromNote } from './impulse.js';

const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const shift = (day, n) => {
  const [y, m, d] = day.split('-').map(Number);
  return iso(new Date(y, m - 1, d + n));
};
const dowOf = (day) => {
  const [y, m, d] = day.split('-').map(Number);
  return (new Date(y, m - 1, d).getDay() + 6) % 7;
};
const isReceiptNote = (n) => /^(Paragon|Korekta paragonu)/i.test(String(n || '').trim());
const unknownShop = (s) => /^(|paragon(\s+fiskalny)?|sklep|nieznany|brak|inny|inne|unknown|n\/a|-+|\?+)$/i.test(String(s || '').trim());

// Wpisy wydatków (bez przelewów oszczędnościowych) w dniach [from, to]
function entries(log, budget, from, to) {
  const out = [];
  for (const [month, list] of Object.entries(log || {})) {
    const transfer = new Set((Array.isArray(budget?.[month]) ? budget[month] : []).filter(isTransferRow).map((r) => r.id));
    for (const e of Array.isArray(list) ? list : []) {
      if (!e?.at || !Number(e.amount) || e.rowId === '__savings' || transfer.has(e.rowId)) continue;
      const date = localDate(e.at);
      if (!date || date < from || date > to) continue;
      out.push({ ...e, date, amount: r2(e.amount) });
    }
  }
  return out.sort((a, b) => String(a.at).localeCompare(String(b.at)));
}
const sum = (list, f = (e) => e.amount) => r2(list.reduce((s, e) => s + (Number(f(e)) || 0), 0));

// Statystyki tygodnia: from / to – RRRR-MM-DD (włącznie)
export function weekSpending({ from, to, log = readBudgetLog(), budget = readBudget(), receipts = readReceipts() }) {
  const days = Math.round((new Date(`${to}T12:00:00`) - new Date(`${from}T12:00:00`)) / 86400000) + 1;
  const all = entries(log, budget, from, to);
  const prev = entries(log, budget, shift(from, -days), shift(from, -1));
  const plus = all.filter((e) => e.amount > 0);
  const total = sum(all);
  const prevTotal = sum(prev);
  const refunds = sum(all.filter((e) => e.amount < 0 && isDepositRefund(e)));
  const corrections = sum(all.filter((e) => e.amount < 0 && !isDepositRefund(e)));
  // Źródło danych: paragony (zdjęcie) vs wpisy ręczne z komentarzem / bez
  const fromReceipts = plus.filter((e) => isReceiptNote(e.note));
  const manual = plus.filter((e) => !isReceiptNote(e.note));
  const withNote = manual.filter((e) => String(e.note || '').trim());
  // Zachcianki i lista zakupów
  const impulse = sum(plus, (e) => e.impulseAmount ?? (e.impulse ? e.amount : 0));
  const prevImpulse = sum(prev.filter((e) => e.amount > 0), (e) => e.impulseAmount ?? (e.impulse ? e.amount : 0));
  const listed = plus.filter((e) => e.listAmount !== undefined || e.offListAmount !== undefined);
  const listAmt = sum(listed, (e) => e.listAmount);
  const offAmt = sum(listed, (e) => e.offListAmount);
  // Dni
  const byDay = {};
  for (let i = 0; i < days; i += 1) byDay[shift(from, i)] = 0;
  for (const e of all) byDay[e.date] = r2((byDay[e.date] || 0) + e.amount);
  const dayList = Object.entries(byDay).map(([date, amount]) => ({ date, dow: WEEKDAYS[dowOf(date)], amount }));
  const maxDay = dayList.reduce((m, d) => (d.amount > (m?.amount ?? 0) ? d : m), null);
  const monThu = sum(dayList.filter((d) => dowOf(d.date) <= 3));
  const friSun = sum(dayList.filter((d) => dowOf(d.date) >= 4));
  // Kategorie
  const cats = {};
  for (const e of all) {
    const k = String(e.name || 'Inne').trim() || 'Inne';
    const c = (cats[k] ||= { name: k, amount: 0, count: 0, impulse: 0 });
    c.amount = r2(c.amount + e.amount);
    if (e.amount > 0) c.count += 1;
    c.impulse = r2(c.impulse + (e.amount > 0 ? Number(e.impulseAmount ?? (e.impulse ? e.amount : 0)) || 0 : 0));
  }
  const categories = Object.values(cats)
    .filter((c) => Math.abs(c.amount) >= 0.01)
    .sort((a, b) => b.amount - a.amount)
    .map((c) => ({ ...c, pct: total > 0 ? c.amount / total : 0 }));
  // Sklepy: paragony z tygodnia (kwota z paragonu) + sklep z notatki wpisu ręcznego
  const shops = {};
  const weekReceipts = (receipts || []).filter((r) => {
    const d = String(r.date || '').slice(0, 10) || localDate(r.savedAt);
    return d >= from && d <= to;
  });
  for (const r of weekReceipts) {
    const k = unknownShop(r.shop) ? 'Inne' : String(r.shop).trim();
    const v = Number(r.total) || (r.items || []).reduce((s, it) => s + (Number(it.price) || 0), 0);
    shops[k] = r2((shops[k] || 0) + v);
  }
  for (const e of manual) {
    const s = shopFromNote(e.note);
    if (s && s.length <= 24) shops[s] = r2((shops[s] || 0) + e.amount);
  }
  const topShops = Object.entries(shops)
    .map(([shop, amount]) => ({ shop, amount }))
    .sort((a, b) => (a.shop === 'Inne') - (b.shop === 'Inne') || b.amount - a.amount)
    .slice(0, 6);
  // Największe pojedyncze wydatki
  const biggest = [...plus]
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 3)
    .map((e) => ({ date: e.date, amount: e.amount, name: e.name || '', note: String(e.note || '').replace(/^Paragon:\s*/i, '').slice(0, 60) }));
  return {
    from,
    to,
    days,
    total,
    prevTotal,
    change: r2(total - prevTotal),
    changePct: prevTotal > 0 ? (total - prevTotal) / prevTotal : null,
    count: plus.length,
    avgDay: r2(total / days),
    avgExpense: plus.length ? r2(sum(plus) / plus.length) : 0,
    noSpendDays: dayList.filter((d) => d.amount <= 0).length,
    maxDay,
    monThu,
    friSun,
    days7: dayList,
    receipts: { count: weekReceipts.length, entries: fromReceipts.length, amount: sum(fromReceipts) },
    manual: { count: manual.length, withNote: withNote.length, amount: sum(manual) },
    impulse,
    impulsePct: total > 0 ? impulse / total : 0,
    prevImpulse,
    list: listed.length ? { amount: listAmt, off: offAmt, pct: listAmt + offAmt > 0 ? listAmt / (listAmt + offAmt) : null } : null,
    refunds,
    corrections,
    categories,
    topShops,
    biggest,
  };
}

// Okres przeglądu „RRRR-MM-DD – RRRR-MM-DD” → { from, to } (wydatki od dnia po początku – 7 pełnych dni do końca)
export function reviewRange(period, now = new Date()) {
  const [a, b] = String(period || '').split(' – ');
  if (/^\d{4}-\d{2}-\d{2}$/.test(a || '') && /^\d{4}-\d{2}-\d{2}$/.test(b || '')) return { from: shift(a, 1), to: b };
  const to = iso(now);
  return { from: shift(to, -6), to };
}
