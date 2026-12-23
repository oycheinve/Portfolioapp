import assert from 'node:assert/strict';
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.window = { addEventListener() {}, dispatchEvent() {}, localStorage: globalThis.localStorage };
globalThis.CustomEvent = class {};
const { fakeDb } = await import('./fakedb.mjs');
const cal = await import('../api/_lib/calendar.js');
const { deadlineReminder } = await import('../api/_push.js');
const { computeCoachPill, coachAlarms } = await import('../src/lib/coachAnalytics.js');
const U = 'owner-1';
const NOW = new Date('2026-12-23T10:00:00Z');
const ev = (uid, start, end, title) => `BEGIN:VEVENT\nUID:${uid}\nDTSTART;TZID=Europe/Warsaw:${start}\nDTEND;TZID=Europe/Warsaw:${end}\nSUMMARY:${title}\nEND:VEVENT`;
const ics = (...evs) => `BEGIN:VCALENDAR\n${evs.join('\n')}\nEND:VCALENDAR`;
const feeds = {};
const fetcher = async (url) => {
  const f = feeds[url];
  if (!f || f === 'down') return { ok: false, status: 503 };
  return { ok: true, status: 200, text: async () => f };
};
const newDb = (extra = {}) => fakeDb({ daily_tasks: [], weekly_tasks: [], daily_task_logs: [], weekly_task_logs: [], owner_calendar_cache: [], ...extra });
const dt = (db) => db.tables.daily_tasks.filter((t) => t.calendar_event_uid);

// ── Lista adresów ──
delete process.env.GOOGLE_CALENDAR_ICS_URLS;
process.env.GOOGLE_CALENDAR_ICS_URL = ' webcal://a.example/main.ics ';
assert.deepEqual(cal.icsUrls(), ['https://a.example/main.ics']);
process.env.GOOGLE_CALENDAR_ICS_URLS = ' https://a.example/main.ics , ,webcal://b.example/trips.ics,, http://niebezpieczny.example/x.ics ';
assert.deepEqual(cal.icsUrls(), ['https://a.example/main.ics', 'https://b.example/trips.ics'], 'spacje, puste wpisy i http pominięte');
process.env.GOOGLE_CALENDAR_ICS_URLS = '  ';
assert.deepEqual(cal.icsUrls(), ['https://a.example/main.ics'], 'pusta lista → fallback na GOOGLE_CALENDAR_ICS_URL');
console.log('✓ GOOGLE_CALENDAR_ICS_URLS: przycięcie, puste wpisy, tylko https; fallback na GOOGLE_CALENDAR_ICS_URL');

// ── 1 link (dotychczasowa zmienna) + migracja starych identyfikatorów zadań ──
delete process.env.GOOGLE_CALENDAR_ICS_URLS;
feeds['https://a.example/main.ics'] = ics(ev('d1@g', '20261228T100000', '20261228T110000', '! Oddać sprawozdanie'), ev('x@g', '20261224T100000', '20261224T110000', '! Odhaczone'));
// Stan sprzed zmiany: zadania z identyfikatorem bez prefiksu (jedno odhaczone) i wycinek bez prefiksów
let db = newDb({
  daily_tasks: [
    { id: 'old1', user_id: U, title: 'Oddać sprawozdanie', is_recurring: false, day: '2026-12-28', calendar_event_uid: 'd1@g' },
    { id: 'old2', user_id: U, title: 'Odhaczone', is_recurring: false, day: '2026-12-24', calendar_event_uid: 'x@g' },
  ],
  daily_task_logs: [{ task_id: 'old2', day: '2026-12-24', user_id: U }],
});
let r = await cal.syncCalendar(db, U, { now: NOW, fetcher, force: true });
assert.equal(r.ok, true);
assert.deepEqual(r.sources, { total: 1, ok: 1, errors: [] });
assert.equal(r.created, 0, 'bez duplikatów po migracji');
assert.deepEqual(dt(db).map((t) => [t.id, t.calendar_event_uid]).sort(), [['old1', 'cal0:d1@g'], ['old2', 'cal0:x@g']]);
assert.equal(db.tables.daily_task_logs.length, 1, 'odhaczenie zachowane');
assert.ok(db.tables.owner_calendar_cache[0].events.every((e) => e.id.startsWith('cal0:')));
console.log('✓ 1 link: działa jak dotąd; stare zadania przejęte w miejscu (cal0:), bez duplikatów, odhaczenie zachowane');

// ── Wiele linków: ten sam UID w dwóch kontach – dwa osobne zadania ──
process.env.GOOGLE_CALENDAR_ICS_URLS = 'https://a.example/main.ics, https://b.example/trips.ics';
feeds['https://a.example/main.ics'] = ics(ev('same@g', '20261228T100000', '20261228T110000', '! Zadanie z głównego'), ev('k@g', '20261229T100000', '20261229T113000', 'Kolokwium z analizy'));
feeds['https://b.example/trips.ics'] = ics(ev('same@g', '20261228T120000', '20261228T130000', '! Zadanie z drugiego'), ev('ic1@koleo', '20261231T080000', '20261231T130000', 'IC 5320 Wrocław Główny - Gdańsk Główny'), ev('ic2@koleo', '20270103T150000', '20270103T200000', 'IC Gdańsk Gł. → Wrocław Gł.'));
db = newDb();
r = await cal.syncCalendar(db, U, { now: NOW, fetcher, force: true });
assert.equal(r.created, 2);
assert.deepEqual(dt(db).map((t) => [t.calendar_event_uid, t.title]).sort(), [['cal0:same@g', 'Zadanie z głównego'], ['cal1:same@g', 'Zadanie z drugiego']]);
const cache = db.tables.owner_calendar_cache[0];
assert.equal(cache.status, 'ok');
assert.deepEqual(cache.stats.sources, { total: 2, ok: 2, errors: [] });
assert.ok(!/example/.test(JSON.stringify(cache)), 'adresy nie trafiają do bazy');
r = await cal.syncCalendar(db, U, { now: NOW, fetcher, force: true });
assert.equal(r.created, 0);
console.log(`✓ wiele linków: scalone ${cache.events.length} wydarzeń (cal0 + cal1), identyczny UID z dwóch kont = 2 zadania, ponownie bez duplikatów; adresy poza bazą`);

// ── Częściowy błąd (Promise.allSettled): drugie źródło nie odpowiada ──
feeds['https://b.example/trips.ics'] = 'down';
feeds['https://a.example/main.ics'] = feeds['https://a.example/main.ics'].replace('Zadanie z głównego', 'Zadanie z głównego v2');
r = await cal.syncCalendar(db, U, { now: NOW, fetcher, force: true });
assert.equal(r.ok, true);
assert.equal(r.partial, true);
assert.deepEqual([r.sources.ok, r.sources.total], [1, 2]);
assert.match(r.error, /źródło 2: kalendarz odpowiedział HTTP 503/);
const c2 = db.tables.owner_calendar_cache[0];
assert.equal(c2.status, 'partial');
assert.ok(c2.events.some((e) => e.id === 'cal1:ic1@koleo'), 'ostatni dobry wycinek źródła 2 zostaje');
assert.ok(dt(db).some((t) => t.calendar_event_uid === 'cal1:same@g'), 'zadanie źródła z błędem nie jest usuwane');
assert.ok(dt(db).some((t) => t.title === 'Zadanie z głównego v2'), 'źródło 1 zsynchronizowane');
// Oba źródła w dół – wszystko zostaje
feeds['https://a.example/main.ics'] = 'down';
r = await cal.syncCalendar(db, U, { now: NOW, fetcher, force: true });
assert.equal(r.ok, false);
assert.equal(db.tables.owner_calendar_cache[0].events.length, c2.events.length);
assert.equal(dt(db).length, 2);
console.log('✓ błąd jednego źródła: drugie się synchronizuje, wycinek i zadania źródła z błędem zostają (status 1/2); oba w dół – nic nie znika');

// Zdjęcie prefiksu w źródle 2 (gdy znów działa) – nieodhaczone zadanie znika, źródło 1 bez zmian
feeds['https://a.example/main.ics'] = ics(ev('same@g', '20261228T100000', '20261228T110000', '! Zadanie z głównego v2'), ev('k@g', '20261229T100000', '20261229T113000', 'Kolokwium z analizy'));
feeds['https://b.example/trips.ics'] = ics(ev('same@g', '20261228T120000', '20261228T130000', 'Zadanie z drugiego'), ev('ic1@koleo', '20261231T080000', '20261231T130000', 'IC 5320 Wrocław Główny - Gdańsk Główny'), ev('ic2@koleo', '20270103T150000', '20270103T200000', 'IC Gdańsk Gł. → Wrocław Gł.'));
r = await cal.syncCalendar(db, U, { now: NOW, fetcher, force: true });
assert.deepEqual(dt(db).map((t) => t.calendar_event_uid), ['cal0:same@g']);
console.log('✓ reguły zadań bez zmian: zdjęcie prefiksu w drugim kalendarzu usuwa tylko jego nieodhaczone zadanie');

// ── Trener: jeden kontekst z obu źródeł ──
const raw = {
  profile: {}, expenses: [], snapshots: [], state: {}, budget: {}, budgetLog: {}, rules: {}, free: { periods: [], tasks: {} }, foodGroups: {}, news: [],
  tasks: { daily: { tasks: [{ id: 'n', title: 'Nauka', isRecurring: true, day: '2026-11-01', sortOrder: 0, createdAt: '' }], logs: [] }, weekly: { tasks: [], logs: [] }, monthly: { tasks: [], logs: [] } },
  calendar: { events: db.tables.owner_calendar_cache[0].events, context: cal.DEFAULT_CALENDAR_CONTEXT },
};
const rem = deadlineReminder(raw, '2026-12-27', {});
assert.match(rem.message.title, /Za 2 dni: Kolokwium z analizy/, 'kolokwium z głównego konta → przypomnienie');
assert.equal(deadlineReminder(raw, '2027-01-01', {}), null);
const pill = computeCoachPill(raw, { now: new Date(2027, 0, 1, 19) });
assert.equal(pill.calendar.today.trip, true, 'dzień pobytu między biletami tam / z powrotem = Wyjazd');
assert.deepEqual(coachAlarms({ ...pill, tasks: { ...pill.tasks, lastTwoDaysPct: [0, 0], dailyPct28d: 90 } }, new Date(2027, 0, 1, 19)), []);
const home = computeCoachPill(raw, { now: new Date(2026, 11, 27, 19) });
assert.equal(home.calendar.today.trip, false);
console.log('✓ Trener: bilety z drugiego konta → Wyjazd 31.12–3.01 (także dni pomiędzy) i cisza alarmów; kolokwium z głównego → przypomnienie:', rem.message.title);
console.log('\nWIELE ŹRÓDEŁ OK');
