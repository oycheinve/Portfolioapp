// Alerty dat granicznych (Web Push, api/push-cron.js; 0 tokenów AI) – liczone z danych portfela zapisanych już
// w Supabase (portfolios.data), czyste funkcje wspólne dla serwera i aplikacji:
//   • koniec oprocentowania promocyjnego konta oszczędnościowego – 7 dni wcześniej (pole „promoUntil” konta),
//   • listopad–grudzień – niewykorzystany limit wpłat IKE / IKZE na bieżący rok (co 2 tygodnie),
//   • wykup obligacji skarbowych – 7 dni przed datą zapadalności (data zakupu + okres serii),
//   • marzec–kwiecień – rozliczenie PIT-38 dla kont z odroczonym podatkiem Belki (np. Revolut) (co 2 tygodnie).
// Deduplikacja: `sent` = { klucz alertu: dzień wysłania } (push_subscriptions.last_sent.deadlineKeys).
import { BOND_TYPES } from './constants.js';
import { limitForAccount } from './tax.js';

const DAY = 86400000;
const ms = (iso) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
const daysUntil = (from, to) => Math.round((ms(to) - ms(from)) / DAY);
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const zl = (v) => `${Math.round(Number(v) || 0).toLocaleString('pl-PL')} zł`;
export const DEADLINE_KINDS = ['savings', 'ike', 'bonds', 'pit'];
const REPEAT_DAYS = 14;

// Serie spoza tabeli BOND_TYPES (np. 3-miesięczne OTS, 2-letnie DOR, rodzinne ROS / ROD) – okres w miesiącach
const EXTRA_MONTHS = { OTS: 3, DOR: 24, ROS: 72, ROD: 144 };
export function bondMaturity(bond) {
  const t = BOND_TYPES[bond?.type];
  const months = t ? Math.round((t.years || 0) * 12) : EXTRA_MONTHS[bond?.type] || 0;
  if (!months || !/^\d{4}-\d{2}-\d{2}$/.test(String(bond?.purchaseDate || ''))) return null;
  const d = new Date(ms(bond.purchaseDate));
  d.setUTCMonth(d.getUTCMonth() + months);
  return iso(d);
}

// Wszystkie aktualne alerty na dany dzień (bez deduplikacji)
export function deadlineCandidates(state, day, enabled = {}) {
  const on = (k) => enabled[k] !== false;
  const out = [];
  const accounts = Array.isArray(state?.accounts) ? state.accounts : [];
  const month = Number(day.slice(5, 7));
  const year = Number(day.slice(0, 4));
  if (on('savings')) {
    for (const a of accounts) {
      if (a.type !== 'SAVINGS' || !/^\d{4}-\d{2}-\d{2}$/.test(String(a.promoUntil || ''))) continue;
      const left = daysUntil(day, a.promoUntil);
      if (left >= 0 && left <= 7) out.push({ key: `promo:${a.id}:${a.promoUntil}`, kind: 'savings', text: `${a.name}: oprocentowanie promocyjne kończy się ${left === 0 ? 'dziś' : `za ${left} ${left === 1 ? 'dzień' : 'dni'}`} (${a.promoUntil}) – sprawdź nową ofertę` });
    }
  }
  if (on('bonds')) {
    const names = Object.fromEntries(accounts.map((a) => [a.id, a.name]));
    for (const b of Array.isArray(state?.bonds) ? state.bonds : []) {
      if (b.redeemedAt || b.redeemed) continue;
      const due = bondMaturity(b);
      if (!due) continue;
      const left = daysUntil(day, due);
      if (left >= 0 && left <= 7) out.push({ key: `bond:${b.id}:${due}`, kind: 'bonds', text: `Obligacje ${b.series || b.type} (${Number(b.quantity) || 0} szt.${names[b.accountId] ? `, ${names[b.accountId]}` : ''}): wykup ${left === 0 ? 'dziś' : `za ${left} ${left === 1 ? 'dzień' : 'dni'}`} (${due})` });
    }
  }
  if (on('ike') && month >= 11) {
    const flows = Array.isArray(state?.cashflows) ? state.cashflows : [];
    for (const a of accounts) {
      if (a.type !== 'IKE' && a.type !== 'IKZE') continue;
      const limit = limitForAccount(a, state?.settings || {}, year);
      if (!(limit > 0)) continue;
      const paid = flows.filter((c) => c.accountId === a.id && c.type === 'DEPOSIT' && String(c.date || '').startsWith(String(year))).reduce((s, c) => s + (Number(c.amount) || 0), 0);
      const left = limit - paid;
      if (left >= 50) out.push({ key: `ike:${a.id}:${year}`, kind: 'ike', repeat: true, text: `${a.name}: do końca roku możesz wpłacić jeszcze ${zl(left)} (wpłacono ${zl(paid)} z limitu ${zl(limit)})` });
    }
  }
  if (on('pit') && (month === 3 || month === 4)) {
    const deferred = accounts.filter((a) => a.belkaDeferred);
    if (deferred.length) out.push({ key: `pit:${year}`, kind: 'pit', repeat: true, text: `PIT-38 za ${year - 1} (do 30 kwietnia): rozlicz podatek Belki z kont z odroczonym podatkiem – ${deferred.map((a) => a.name).join(', ')}` });
  }
  return out;
}

// Alerty do wysłania z deduplikacją (jednorazowe – raz; powtarzalne – co 14 dni) i nowy stan `sent`
export function dueDeadlines(state, day, sent = {}, enabled = {}) {
  const alerts = deadlineCandidates(state, day, enabled).filter((a) => {
    const last = sent[a.key];
    if (!last) return true;
    return a.repeat ? daysUntil(last, day) >= REPEAT_DAYS : false;
  });
  const next = { ...sent };
  for (const a of alerts) next[a.key] = day;
  // Stare klucze (ponad rok) – usuwane, żeby stan nie rósł
  for (const [k, d] of Object.entries(next)) if (daysUntil(d, day) > 400) delete next[k];
  return { alerts, sent: next };
}

export function deadlinesMessage(alerts) {
  if (!alerts.length) return null;
  return {
    title: 'FinTrack 📅 Terminy',
    body: alerts.map((a) => `• ${a.text}`).join('\n').slice(0, 600),
    url: alerts.some((a) => a.kind === 'bonds' || a.kind === 'savings') ? '/#/safe' : '/#/settings/limits',
    tag: 'deadlines',
  };
}
