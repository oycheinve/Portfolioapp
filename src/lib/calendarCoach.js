// Kalendarz (iCal) w Trenerze – klasyfikacja dni i korelacje (0 tokenów AI). Czysty moduł: dane wyłącznie z wycinka
// wydarzeń zapisanego przez serwer (owner_calendar_cache, tylko właściciel) i z kontekstu „Mój Profil i Strategia”.
// Etykiety dni: Wyjazd (słowo miejsca z listy „luźnych”) › Kolokwium / Deadline (słowo obciążenia) › Ciężki dzień
// (dużo godzin wydarzeń) › Zwykły dzień (w mieście bazowym). Surowe tytuły wydarzeń nie trafiają do AI – tylko etykiety,
// nazwy terminów (dopasowane słowem kluczowym) i liczby.
import { expenseEvents, foodSplit } from './spendingStats.js';
import { tasksForDay } from './dailyTasks.js';
import { EMPTY_FREE, freeOnDay } from './freePeriods.js';

export const DAY_LABELS = { trip: 'Wyjazd', deadline: 'Kolokwium / Deadline', heavy: 'Ciężki dzień', normal: 'Zwykły dzień' };
export const HEAVY_HOURS = 6; // łącznie godzin wydarzeń w dniu
export const HEAVY_COUNT = 4; // albo tyle wydarzeń z godziną
const DOW = ['Nd', 'Pn', 'Wt', 'Śr', 'Cz', 'Pt', 'Sb'];
const pad = (n) => String(n).padStart(2, '0');
const r0 = (v) => Math.round(Number(v) || 0);
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const dayMs = (iso) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
export const addDay = (iso, n) => new Date(dayMs(iso) + n * 86400000).toISOString().slice(0, 10);
const dowOf = (iso) => new Date(dayMs(iso)).getUTCDay();
const shortDay = (iso) => `${DOW[dowOf(iso)]} ${Number(iso.slice(8, 10))}.${iso.slice(5, 7)}`;
const clip = (t, n) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, n);
export const fold = (t) => String(t || '').toLowerCase().replace(/ł/g, 'l').normalize('NFD').replace(/[\u0300-\u036f]/g, '');

// Prefiksy zadań z kalendarza: „! ” → zadanie dzienne, „T: ” → zadanie tygodniowe (sztywna reguła, bez AI)
export function taskPrefix(title) {
  const t = String(title || '').trim();
  let m = t.match(/^!\s*(.+)$/);
  if (m && m[1].trim()) return { kind: 'daily', title: clip(m[1], 120) };
  m = t.match(/^[Tt]:\s*(.+)$/);
  if (m && m[1].trim()) return { kind: 'weekly', title: clip(m[1], 120) };
  return null;
}
const cleanTitle = (t) => taskPrefix(t)?.title || clip(t, 120);

// ── Kontekst z profilu (tekst → listy słów) ──
const words = (s) => String(s || '').split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean).slice(0, 40);
export function parseCalendarContext(ctx = {}) {
  const places = String(ctx.relaxedPlaces || '')
    .split(/[;\n]+/)
    .map((line) => {
      const [k, ...rest] = line.split(/=|–|—|:/);
      const key = clip(k, 40);
      return key ? { key, fold: fold(key), desc: clip(rest.join(' ').trim(), 80) } : null;
    })
    .filter(Boolean)
    .slice(0, 20);
  return {
    baseCity: clip(ctx.baseCity, 40),
    places,
    heavy: words(ctx.heavyKeywords).map((w) => ({ key: clip(w, 40), fold: fold(w) })),
    study: words(ctx.studyKeywords).map((w) => fold(w)),
  };
}
// Słowo na początku wyrazu (np. „projekt” → „projektu”, ale nie „…aprojekt”)
const hasWord = (text, w) => !!w && new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(text);

// ── Klasyfikacja dni ──
// events – wystąpienia z serwera: { id, title, location, day, endDay, allDay, start, end, hours }
export function classifyDays(events, context, fromDay, toDay) {
  const ctx = context?.places ? context : parseCalendarContext(context);
  const out = {};
  const evs = Array.isArray(events) ? events : [];
  for (let d = fromDay; d <= toDay; d = addDay(d, 1)) {
    const today = evs.filter((e) => e.day <= d && (e.endDay || e.day) >= d);
    let trip = null;
    let deadline = null;
    const slots = [];
    for (const e of today) {
      const text = fold(`${e.title} ${e.location}`);
      const place = ctx.places.find((p) => hasWord(text, p.fold)) || (hasWord(text, 'wyjazd') ? { key: 'wyjazd', desc: '' } : null);
      if (place && !trip) trip = place;
      const heavy = ctx.heavy.find((k) => hasWord(fold(e.title), k.fold));
      if (heavy && !deadline) deadline = { name: cleanTitle(e.title).slice(0, 60), keyword: heavy.key, id: e.id };
      // Godziny zajętości: tylko wydarzenia z godziną w obrębie jednego dnia (wielodniowe = kontekst, nie obciążenie)
      if (!e.allDay && e.day === d && (e.endDay || e.day) === d && e.start && e.end) {
        const [h1, m1] = e.start.split(':').map(Number);
        const [h2, m2] = e.end.split(':').map(Number);
        const a = h1 * 60 + m1;
        const b = Math.max(a, h2 * 60 + m2);
        if (b > a) slots.push([a, b]);
      }
    }
    // Suma godzin bez nakładania się wydarzeń
    slots.sort((x, y) => x[0] - y[0]);
    let mins = 0;
    let curA = -1;
    let curB = -1;
    for (const [a, b] of slots) {
      if (a > curB) {
        if (curB > curA) mins += curB - curA;
        curA = a;
        curB = b;
      } else curB = Math.max(curB, b);
    }
    if (curB > curA) mins += curB - curA;
    const hours = Math.round((mins / 60) * 10) / 10;
    const label = trip ? 'trip' : deadline ? 'deadline' : hours >= HEAVY_HOURS || slots.length >= HEAVY_COUNT ? 'heavy' : 'normal';
    out[d] = { label, hours, events: today.length, ...(trip ? { place: trip.key, placeDesc: trip.desc } : {}), ...(deadline ? { deadline } : {}) };
  }
  fillTripSpans(out, evs, ctx, fromDay, toDay);
  return out;
}

// Bilety (np. Koleo w osobnym kalendarzu) dają tylko dni podróży: „Wrocław → Gdańsk” (tam) i „Gdańsk → Wrocław”
// (powrót). Dni pomiędzy wyjazdem a powrotem do tego samego miejsca (do 14 dni) też są „Wyjazd”. Kierunek z kolejności
// nazw w tytule / lokalizacji: miasto bazowe przed miejscem = wyjazd, miejsce przed miastem bazowym = powrót.
function fillTripSpans(out, evs, ctx, fromDay, toDay) {
  const base = fold(ctx.baseCity);
  if (!base) return;
  const legs = [];
  for (const e of evs) {
    const text = fold(`${e.title} ${e.location}`);
    const b = text.search(new RegExp(`(^|[^a-z0-9])${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    if (b < 0) continue;
    for (const p of ctx.places) {
      const i = text.search(new RegExp(`(^|[^a-z0-9])${p.fold.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
      if (i >= 0) legs.push({ day: e.day, place: p, dir: b < i ? 'out' : 'back' });
    }
  }
  legs.sort((a, b) => a.day.localeCompare(b.day));
  for (const leg of legs.filter((l) => l.dir === 'out')) {
    const back = legs.find((l) => l.dir === 'back' && l.place.key === leg.place.key && l.day >= leg.day && l.day <= addDay(leg.day, 14));
    if (!back) continue;
    for (let d = leg.day; d <= back.day; d = addDay(d, 1)) {
      if (d < fromDay || d > toDay || !out[d] || out[d].label === 'trip') continue;
      out[d] = { ...out[d], label: 'trip', place: leg.place.key, placeDesc: leg.place.desc };
    }
  }
}

// ── Nawyk nauki (zadania dzienne cykliczne ze słowem nauki w nazwie) ──
export function studyStatus(tasks = {}, rules = {}, today, studyWords = [], free = EMPTY_FREE) {
  const daily = tasks.daily || { tasks: [], logs: [] };
  const study = (daily.tasks || []).filter((t) => t.isRecurring && studyWords.some((w) => hasWord(fold(t.title), w)));
  if (!study.length) return { tracked: false, missedDays: 0 };
  const done = new Set((daily.logs || []).map((l) => `${l.taskId}|${l.day}`));
  let missed = 0;
  // Kolejne zaplanowane dni bez odhaczenia, od dziś wstecz (dni „Wolne” przerywają liczenie)
  for (let i = 0; i < 14; i += 1) {
    const d = addDay(today, -i);
    if (freeOnDay(d, free)) break;
    const list = tasksForDay(daily.tasks || [], d, rules, EMPTY_FREE).filter((t) => study.some((s) => s.id === t.id));
    if (!list.length) continue;
    if (list.some((t) => done.has(`${t.id}|${d}`))) break;
    missed += 1;
  }
  return { tracked: true, missedDays: missed };
}

// Najbliższy termin (Kolokwium / Deadline) za 1–3 dni
export function upcomingDeadline(labels, today, maxDays = 3) {
  for (let i = 1; i <= maxDays; i += 1) {
    const d = addDay(today, i);
    if (labels[d]?.label === 'deadline') return { ...labels[d].deadline, day: d, inDays: i };
  }
  return null;
}

// Nadchodzące 7 dni – 2–3 krótkie linijki (bez surowych tytułów zwykłych wydarzeń)
export function upcomingLines(labels, today, days = 7) {
  const items = [];
  for (let i = 1; i <= days; i += 1) {
    const d = addDay(today, i);
    const x = labels[d];
    if (!x || x.label === 'normal') continue;
    const last = items.at(-1);
    if (x.label === 'trip' && last?.label === 'trip' && last.place === x.place && addDay(last.to, 1) === d) {
      last.to = d;
      continue;
    }
    items.push({ label: x.label, place: x.place, from: d, to: d, text: x.label === 'deadline' ? x.deadline.name : x.label === 'heavy' ? `${x.hours} h wydarzeń` : x.place });
  }
  const line = (it) => `${shortDay(it.from)}${it.to !== it.from ? `–${shortDay(it.to)}` : ''}: ${DAY_LABELS[it.label]}${it.text ? ` (${clip(it.text, 50)})` : ''}`;
  const trips = items.filter((i) => i.label === 'trip').map(line);
  const hard = items.filter((i) => i.label !== 'trip').map(line);
  return [hard.length ? `Ciężkie dni / terminy: ${hard.slice(0, 5).join('; ')}` : 'Ciężkie dni / terminy: brak', trips.length ? `Wyjazdy: ${trips.slice(0, 3).join('; ')}` : 'Wyjazdy: brak'];
}

// ── Korelacje (ostatnie `days` dni, bez dzisiaj) ──
// raw – jak w coachAnalytics (expenses z Supabase, tasks, rules, free, foodGroups) + raw.calendar { events, context }
export function calendarCorrelations(raw, today, { days = 30, foodName = '' } = {}) {
  const cal = raw?.calendar;
  if (!cal || !Array.isArray(cal.events)) return null;
  const ctx = parseCalendarContext(cal.context || {});
  const from = addDay(today, -days);
  const labels = classifyDays(cal.events, ctx, from, addDay(today, 7));
  const free = raw.free || EMPTY_FREE;
  const events = expenseEvents(raw.expenses || []);
  const foodOf = (e) => foodName && fold(e.category).includes(fold(foodName));
  const daily = raw.tasks?.daily || { tasks: [], logs: [] };
  const done = new Set((daily.logs || []).map((l) => `${l.taskId}|${l.day}`));
  const metrics = {};
  for (let d = from; d < today; d = addDay(d, 1)) {
    if (freeOnDay(d, free) || !labels[d]) continue;
    const ev = events.filter((e) => e.date === d);
    const food = ev.filter(foodOf);
    const split = Object.fromEntries(foodSplit(food, [], d.slice(0, 7), () => true, raw.foodGroups || {}).groups.map((g) => [g.group, g.amount]));
    const list = tasksForDay(daily.tasks || [], d, raw.rules || {}, EMPTY_FREE);
    metrics[d] = {
      label: labels[d].label,
      spent: ev.reduce((s, e) => s + e.amount, 0),
      food: food.reduce((s, e) => s + e.amount, 0),
      eatOut: split['Na mieście / dostawy'] || 0,
      ready: split.Gotowce || 0,
      impulse: ev.reduce((s, e) => s + e.impulse, 0),
      habitsPct: list.length ? list.filter((t) => done.has(`${t.id}|${d}`)).length / list.length : null,
      studyMissed: ctx.study.length ? list.some((t) => t.isRecurring && ctx.study.some((w) => hasWord(fold(t.title), w)) && !done.has(`${t.id}|${d}`)) : false,
    };
  }
  const all = Object.entries(metrics);
  const avgOf = (rows) => {
    const n = rows.length;
    const a = (k) => (n ? r2(rows.reduce((s, [, m]) => s + m[k], 0) / n) : null);
    return { n, spent: a('spent'), food: a('food'), eatOut: a('eatOut'), ready: a('ready'), impulse: a('impulse') };
  };
  const normal = avgOf(all.filter(([, m]) => m.label === 'normal'));
  const hard = avgOf(all.filter(([, m]) => m.label === 'heavy' || m.label === 'deadline'));
  const trip = avgOf(all.filter(([, m]) => m.label === 'trip'));
  const diff = (k) => (normal.n && hard.n ? r2(hard[k] - normal[k]) : null);
  // Okno −1 / 0 / +1 wokół terminów (dni z danymi; nakładające się terminy liczone raz na dzień okna)
  const deadlines = all.filter(([, m]) => m.label === 'deadline').map(([d]) => d);
  const around = (off, k) => {
    const vals = deadlines.map((d) => metrics[addDay(d, off)]).filter((m) => m && m.label !== 'trip').map((m) => m[k]);
    return vals.length ? r2(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
  };
  const win = { n: deadlines.length, eatOut: { before: around(-1, 'eatOut'), day: around(0, 'eatOut'), after: around(1, 'eatOut') }, impulse: { before: around(-1, 'impulse'), day: around(0, 'impulse'), after: around(1, 'impulse') } };
  const above = (v, base) => v !== null && base !== null && v >= base * 1.3 && v - base >= 10;
  win.deliveryBeforePattern = deadlines.length >= 2 && above(win.eatOut.before, normal.eatOut ?? 0);
  win.impulseAfterPattern = deadlines.length >= 2 && (above(win.impulse.day, normal.impulse ?? 0) || above(win.impulse.after, normal.impulse ?? 0));
  // Efekt domina: dni z niską realizacją nawyków (< 60%) albo pominiętą nauką vs pozostałe (bez wyjazdów)
  const home = all.filter(([, m]) => m.label !== 'trip' && m.habitsPct !== null);
  const weak = home.filter(([, m]) => m.habitsPct < 0.6 || m.studyMissed);
  const good = home.filter(([, m]) => !(m.habitsPct < 0.6 || m.studyMissed));
  const imp = (rows) => ({ n: rows.length, avgImpulse: rows.length ? r2(rows.reduce((s, [, m]) => s + m.impulse, 0) / rows.length) : null, daysWithImpulsePct: rows.length ? Math.round((rows.filter(([, m]) => m.impulse > 0).length / rows.length) * 100) : null });
  const count = (l) => all.filter(([, m]) => m.label === l).length;
  return {
    period: { from, to: addDay(today, -1), days },
    baseCity: ctx.baseCity || null,
    dayCounts: { normal: count('normal'), heavy: count('heavy'), deadline: count('deadline'), trip: count('trip') },
    perDay: { normal, hard, trip },
    heavyDayCost: { spent: diff('spent'), food: diff('food'), eatOut: diff('eatOut'), ready: diff('ready'), impulse: diff('impulse') },
    deadlineWindow: win,
    domino: { weakDays: imp(weak), goodDays: imp(good) },
    today: labels[today] ? { label: DAY_LABELS[labels[today].label], trip: labels[today].label === 'trip' } : null,
    next7: upcomingLines(labels, today),
    note: 'Wydatki mają dokładność dnia (bez godziny) – „przed terminem” = dzień wcześniej.',
  };
}

// Tydzień raportu: dni normalne w mieście bazowym vs wyjazdowe (ostatnie 7 dni)
export function weekSplit(raw, today) {
  const cal = raw?.calendar;
  if (!cal || !Array.isArray(cal.events)) return null;
  const from = addDay(today, -7);
  const labels = classifyDays(cal.events, cal.context || {}, from, addDay(today, -1));
  const events = expenseEvents(raw.expenses || []);
  const sum = (pred) => {
    const ds = Object.keys(labels).filter((d) => pred(labels[d].label));
    const ev = events.filter((e) => ds.includes(e.date));
    return { days: ds.length, spent: r0(ev.reduce((s, e) => s + e.amount, 0)), impulse: r0(ev.reduce((s, e) => s + e.impulse, 0)) };
  };
  return { normalDays: sum((l) => l !== 'trip'), tripDays: sum((l) => l === 'trip'), labels: Object.entries(labels).map(([d, x]) => `${shortDay(d)} ${DAY_LABELS[x.label]}${x.place ? ` (${clip(x.place, 20)})` : ''}`) };
}

export const isoToday = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
