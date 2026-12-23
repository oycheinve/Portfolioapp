import assert from 'node:assert/strict';
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.window = { addEventListener() {}, dispatchEvent() {}, localStorage: globalThis.localStorage };
globalThis.CustomEvent = class { constructor(t, o) { this.type = t; this.detail = o?.detail; } };
const { fakeDb } = await import('./fakedb.mjs');
const cal = await import('../api/_lib/calendar.js');
const { calendarCronSync, deadlineReminder } = await import('../api/_push.js');
const cc = await import('../src/lib/calendarCoach.js');
const { computeCoachPill, coachAlarms, coachDelta } = await import('../src/lib/coachAnalytics.js');
const U = 'owner-1';
const NOW = new Date('2026-12-23T10:00:00Z'); // śr 23.12 (Polska 11:00)

// ── 1. Brak GOOGLE_CALENDAR_ICS_URL – bez błędów ──
delete process.env.GOOGLE_CALENDAR_ICS_URL;
{
  const db = fakeDb();
  assert.deepEqual(await cal.syncCalendar(db, U, { now: NOW }), { configured: false });
  assert.equal(await cal.calendarForCoach(db, U), null);
  assert.deepEqual(await calendarCronSync({ sb: db, now: NOW, dry: false, loaders: {} }), []);
  console.log('✓ brak zmiennej: sync {configured:false}, Trener bez kalendarza, cron pomija');
}

// ── 2. Parser + import zadań z prefiksami, deduplikacja ──
process.env.GOOGLE_CALENDAR_ICS_URL = 'webcal://calendar.example/private-abc/basic.ics';
const ev = (uid, start, end, title, extra = '') => `BEGIN:VEVENT\nUID:${uid}\nDTSTART;TZID=Europe/Warsaw:${start}\nDTEND;TZID=Europe/Warsaw:${end}\nSUMMARY:${title}\n${extra}END:VEVENT`;
const allDay = (uid, s, e, title) => `BEGIN:VEVENT\nUID:${uid}\nDTSTART;VALUE=DATE:${s}\nDTEND;VALUE=DATE:${e}\nSUMMARY:${title}\nEND:VEVENT`;
const ics = (...evs) => `BEGIN:VCALENDAR\nVERSION:2.0\n${evs.join('\n')}\nEND:VCALENDAR`;
let body = ics(
  ev('d1@g', '20261228T100000', '20261228T110000', '! Oddać sprawozdanie'),
  allDay('w1@g', '20261229', '20261230', 'T: Powtórzyć dział 3'),
  ev('r1@g', '20261201T080000', '20261201T093000', 'Wykład', 'RRULE:FREQ=WEEKLY;BYDAY=TU,TH\n'),
  ev('old@g', '20261210T080000', '20261210T090000', '! Zaległe stare'), // przeszłość – bez importu
);
let fetched = [];
const fetcher = async (url) => {
  fetched.push(url);
  return { ok: true, status: 200, text: async () => body };
};
const db = fakeDb({ daily_tasks: [], weekly_tasks: [], daily_task_logs: [], weekly_task_logs: [], owner_calendar_cache: [] });
let r = await cal.syncCalendar(db, U, { now: NOW, fetcher, force: true });
assert.equal(fetched[0].startsWith('https://'), true, 'webcal → https');
assert.equal(r.ok, true);
assert.equal(r.created, 2);
const dt = () => db.tables.daily_tasks.filter((t) => t.calendar_event_uid);
const wt = () => db.tables.weekly_tasks.filter((t) => t.calendar_event_uid);
assert.deepEqual(dt().map((t) => [t.title, t.day, t.is_recurring]), [['Oddać sprawozdanie', '2026-12-28', false]]);
assert.deepEqual(wt().map((t) => [t.title, t.week_id, t.is_recurring]), [['Powtórzyć dział 3', '2026-W53', false]]);
assert.ok(db.tables.owner_calendar_cache[0].events.length > 5, 'wycinek zapisany');
assert.ok(db.tables.owner_calendar_cache[0].events.every((e) => e.day >= '2026-11-23' && e.day <= '2027-01-06'), 'okno 30 + 14 dni');
console.log(`✓ import: „! ” → dzienne (${dt()[0].day}), „T: ” → tygodniowe (${wt()[0].week_id}); zwykłe i stare bez zadań; ${db.tables.owner_calendar_cache[0].events.length} wydarzeń w cache`);

r = await cal.syncCalendar(db, U, { now: NOW, fetcher });
assert.equal(r.skipped, 'fresh', 'odstęp 15 min');
r = await cal.syncCalendar(db, U, { now: NOW, fetcher, force: true });
assert.equal(r.created, 0);
assert.equal(dt().length + wt().length, 2);
console.log('✓ ponowna synchronizacja: brak duplikatów, throttling 15 min');

// Edycja godziny i tytułu w kalendarzu → aktualizacja
body = body.replace('20261228T100000', '20261228T160000').replace('20261228T110000', '20261228T170000').replace('! Oddać sprawozdanie', '! Oddać sprawozdanie v2');
r = await cal.syncCalendar(db, U, { now: NOW, fetcher, force: true });
assert.equal(dt().length, 1);
assert.equal(dt()[0].title, 'Oddać sprawozdanie v2');
// Przeniesienie na inny dzień → nowy termin zadania
body = body.replace(/20261228T/g, '20261230T');
await cal.syncCalendar(db, U, { now: NOW, fetcher, force: true });
assert.equal(dt()[0].day, '2026-12-30');
console.log('✓ zmiana godziny / tytułu / dnia: to samo zadanie zaktualizowane (bez duplikatu)');

// Odhaczone zadanie: kolejna synchronizacja nie cofa zaliczenia i nie przenosi go
db.tables.daily_task_logs.push({ task_id: dt()[0].id, day: '2026-12-30', user_id: U });
body = body.replace(/20261230T/g, '20261231T').replace('v2', 'v3');
await cal.syncCalendar(db, U, { now: NOW, fetcher, force: true });
assert.equal(dt()[0].day, '2026-12-30');
assert.equal(dt()[0].title, 'Oddać sprawozdanie v3');
assert.equal(db.tables.daily_task_logs.length, 1);
// Usunięcie prefiksu: odhaczone zostaje, nieodhaczone tygodniowe znika
body = body.replace('T: Powtórzyć', 'Powtórzyć').replace('! Oddać', 'Oddać');
r = await cal.syncCalendar(db, U, { now: NOW, fetcher, force: true });
assert.equal(dt().length, 1, 'odhaczone zostaje');
assert.equal(wt().length, 0, 'nieodhaczone bez prefiksu usunięte');
console.log('✓ odhaczone: zaliczenie i dzień bez zmian; wydarzenie bez prefiksu → nieodhaczone zadanie usunięte');

// Zadania ręczne (bez calendar_event_uid) nietknięte
db.tables.daily_tasks.push({ id: 'manual', user_id: U, title: 'Ręczne', is_recurring: false, day: '2026-12-24', calendar_event_uid: null });
await cal.syncCalendar(db, U, { now: NOW, fetcher, force: true });
assert.ok(db.tables.daily_tasks.some((t) => t.id === 'manual'));
console.log('✓ ręczne zadania nietknięte');

// ── 3. Błąd Google / brak kolumny ──
const before = db.tables.owner_calendar_cache[0].events.length;
r = await cal.syncCalendar(db, U, { now: NOW, force: true, fetcher: async () => ({ ok: false, status: 503 }) });
assert.equal(r.ok, false);
assert.equal(db.tables.owner_calendar_cache[0].events.length, before, 'ostatni wycinek zostaje');
assert.ok(!/example|private/.test(JSON.stringify(db.tables.owner_calendar_cache[0])), 'adres nie trafia do bazy');
r = await cal.syncCalendar(db, U, { now: NOW, force: true, fetcher: async () => { throw Object.assign(new Error('x'), { name: 'TimeoutError' }); } });
assert.match(r.error, /8 s/);
const db2 = fakeDb({ owner_calendar_cache: [] }, { missingCols: ['calendar_event_uid'] });
body = ics(ev('d9@g', '20261228T100000', '20261228T110000', '! Coś'));
r = await cal.syncCalendar(db2, U, { now: NOW, fetcher, force: true });
assert.equal(r.ok, true);
assert.match(r.setup[0], /owner_calendar\.sql/);
console.log('✓ Google niedostępny / timeout: ok:false bez wyjątku, stary wycinek zostaje; brak kolumny → wskazówka SQL');

// ── 4. Korelacje (0 tokenów) ──
const days = (from, n) => Array.from({ length: n }, (_, i) => cc.addDay(from, i));
const events = [];
const expenses = [];
const ctx = { ...cal.DEFAULT_CALENDAR_CONTEXT };
// 30 dni: 25.11–22.12. Kolokwia: 3.12, 10.12, 17.12. Ciężkie (7 h zajęć): pn 7.12, 14.12. Wyjazd: Płock 19–20.12
for (const d of ['2026-12-03', '2026-12-10', '2026-12-17']) events.push({ id: `k${d}`, title: 'Kolokwium z analizy', location: '', day: d, endDay: d, allDay: false, start: '10:00', end: '11:30', hours: 1.5 });
for (const d of ['2026-12-07', '2026-12-14']) events.push({ id: `h${d}`, title: 'Zajęcia', location: '', day: d, endDay: d, allDay: false, start: '08:00', end: '15:00', hours: 7 });
events.push({ id: 'trip', title: 'Płock', location: '', day: '2026-12-19', endDay: '2026-12-20', allDay: true, start: null, end: null, hours: 0 });
events.push({ id: 'next', title: 'Egzamin z fizyki', location: '', day: '2026-12-25', endDay: '2026-12-25', allDay: false, start: '09:00', end: '11:00', hours: 2 });
events.push({ id: 'gd', title: 'Wyjazd', location: 'Gdańsk', day: '2026-12-27', endDay: '2026-12-28', allDay: true, start: null, end: null, hours: 0 });
for (const d of days('2026-11-23', 30)) {
  const deadline = ['2026-12-03', '2026-12-10', '2026-12-17'].includes(d);
  const before = ['2026-12-02', '2026-12-09', '2026-12-16'].includes(d);
  const heavy = ['2026-12-07', '2026-12-14'].includes(d);
  expenses.push({ day: d, amount: 30, impulse_amount: 0, category: 'Jedzenie', note: 'Biedronka zakupy', kind: 'manual', items: [] });
  if (before) expenses.push({ day: d, amount: 45, impulse_amount: 0, category: 'Jedzenie', note: 'pyszne pizza dostawa', kind: 'manual', items: [] });
  if (deadline || heavy) expenses.push({ day: d, amount: 20, impulse_amount: 20, category: 'Jedzenie', note: 'energetyk baton', kind: 'manual', items: [] });
}
const raw = {
  profile: {},
  expenses,
  snapshots: [],
  state: {},
  budget: { '2026-12': [{ id: 'f', name: 'Jedzenie', planned: 1200, spent: 0 }] },
  budgetLog: {},
  rules: {},
  free: { periods: [], tasks: {} },
  foodGroups: {},
  tasks: {
    daily: { tasks: [{ id: 'n', title: 'Nauka 30 min', isRecurring: true, day: '2026-11-01', archivedDay: null, sortOrder: 0, createdAt: '2026-11-01' }], logs: days('2026-11-23', 30).filter((d) => !['2026-12-03', '2026-12-10', '2026-12-17', '2026-12-07', '2026-12-14', '2026-12-21', '2026-12-22'].includes(d)).map((d) => ({ taskId: 'n', day: d, doneAt: `${d}T20:00:00Z` })) },
    weekly: { tasks: [], logs: [] },
    monthly: { tasks: [], logs: [] },
  },
  calendar: { events, context: ctx },
};
const pill = computeCoachPill(raw, { now: new Date(2026, 11, 23, 19) });
const c = pill.calendar;
assert.deepEqual(c.dayCounts, { normal: 23, heavy: 2, deadline: 3, trip: 2 });
assert.equal(c.perDay.hard.n, 5);
assert.equal(c.heavyDayCost.impulse, 20);
assert.ok(c.heavyDayCost.spent > 0);
assert.equal(c.deadlineWindow.deliveryBeforePattern, true);
assert.equal(c.deadlineWindow.impulseAfterPattern, true);
assert.ok(c.domino.weakDays.avgImpulse > c.domino.goodDays.avgImpulse);
assert.match(c.next7[0], /Egzamin z fizyki/);
assert.match(c.next7[1], /Wyjazd.*Gdańsk|Gdańsk/);
console.log('✓ etykiety 30 dni:', JSON.stringify(c.dayCounts));
console.log('  koszt ciężkiego dnia vs zwykły:', JSON.stringify(c.perDay.hard), 'vs', JSON.stringify(c.perDay.normal), '→ różnica', JSON.stringify(c.heavyDayCost));
console.log('  okno −1/0/+1:', JSON.stringify(c.deadlineWindow));
console.log('  domino:', JSON.stringify(c.domino));
console.log('  następne 7 dni:', c.next7.join(' | '));
const delta = coachDelta(raw, { now: new Date(2026, 11, 23, 19) });
assert.ok(delta.calendar.week.labels.length === 7 && delta.calendar.includeHeavyCost === false);
console.log('  delta tygodnia (raport):', JSON.stringify(delta.calendar.week.normalDays), 'zwykłe /', JSON.stringify(delta.calendar.week.tripDays), 'wyjazd');

// ── 5. Push: wyciszenie na wyjeździe, przypomnienie o terminie ──
const tripPill = computeCoachPill(raw, { now: new Date(2026, 11, 27, 19) });
assert.equal(tripPill.calendar.today.trip, true);
assert.deepEqual(coachAlarms({ ...tripPill, tasks: { ...tripPill.tasks, lastTwoDaysPct: [0, 0], dailyPct28d: 90 } }, new Date(2026, 11, 27, 19)), []);
const rem = deadlineReminder(raw, '2026-12-23', {});
assert.ok(rem && rem.inDays === 2 && /Egzamin z fizyki/.test(rem.message.title), JSON.stringify(rem));
assert.equal(deadlineReminder(raw, '2026-12-23', { [rem.key]: '2026-12-23' }), null, 'raz na termin');
assert.equal(deadlineReminder(raw, '2026-12-27', {}), null, 'wyjazd – cisza');
const studied = { ...raw, tasks: { ...raw.tasks, daily: { ...raw.tasks.daily, logs: [...raw.tasks.daily.logs, { taskId: 'n', day: '2026-12-22' }] } } };
assert.equal(deadlineReminder(studied, '2026-12-23', {}), null, 'nauka wczoraj odhaczona – bez przypomnienia');
assert.equal(deadlineReminder({ ...raw, free: { periods: [{ id: 'f', from: '2026-12-20', to: '2027-01-06', daily: 'pause' }], tasks: {} } }, '2026-12-23', {}), null, 'Wolne – cisza');
assert.equal(deadlineReminder({ ...raw, calendar: null }, '2026-12-23', {}), null);
console.log('✓ push: wyjazd wycisza alarmy; przypomnienie:', JSON.stringify(rem.message), '– raz na termin, nie na wyjeździe / w Wolne / po nauce');

// Pigułka bez kalendarza – identyczna struktura jak dotąd (bez klucza calendar)
const plain = computeCoachPill({ ...raw, calendar: null }, { now: new Date(2026, 11, 23, 19) });
assert.equal('calendar' in plain, false);
assert.equal('calendar' in coachDelta({ ...raw, calendar: null }, { now: new Date(2026, 11, 23, 19) }), false);
console.log('✓ bez kalendarza: pigułka i delta bez zmian (brak klucza calendar)');
console.log('\nWSZYSTKIE TESTY OK');
