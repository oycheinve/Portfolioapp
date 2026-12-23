import assert from 'node:assert/strict';
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.window = { addEventListener() {}, dispatchEvent() {}, localStorage: globalThis.localStorage };
globalThis.CustomEvent = class {};
const { fakeDb } = await import('./fakedb.mjs');
const { runPushCron } = await import('../api/_push.js');
const { detectNewDividends, dividendMessage } = await import('../src/lib/dividendAlerts.js');
delete process.env.GOOGLE_CALENDAR_ICS_URL;

const state = {
  accounts: [{ id: 'ike', type: 'IKE', name: 'IKE' }, { id: 'mb', type: 'BROKER', name: 'Konto' }, { id: 'ko', type: 'SAVINGS', name: 'KO' }],
  instruments: [
    { id: 'kty', ticker: 'KTY', yahooSymbol: 'KTY.WA', name: 'Grupa Kęty', kind: 'STOCK', currency: 'PLN' },
    { id: 'pko', ticker: 'PKO', yahooSymbol: 'PKO.WA', name: 'PKO Bank Polski', kind: 'STOCK', currency: 'PLN' },
    { id: 'pzu', ticker: 'PZU', yahooSymbol: 'PZU.WA', name: 'PZU', kind: 'STOCK', currency: 'PLN' }, // sprzedane
  ],
  trades: [
    { id: 't1', accountId: 'ike', instrumentId: 'kty', side: 'BUY', date: '2025-01-10', quantity: 0.2887, price: 700 },
    { id: 't2', accountId: 'mb', instrumentId: 'pko', side: 'BUY', date: '2025-02-10', quantity: 10, price: 60 },
    { id: 't3', accountId: 'mb', instrumentId: 'pzu', side: 'BUY', date: '2025-02-10', quantity: 5, price: 40 },
    { id: 't4', accountId: 'mb', instrumentId: 'pzu', side: 'SELL', date: '2025-06-10', quantity: 5, price: 45 },
  ],
  income: [],
  dividendSchedule: [{ id: 'dfact_KTY-2026-II', instrumentId: 'kty', dps: 32.64, currency: 'PLN', exDate: '2026-08-18', payDate: '2026-11-04', payDateEstimated: false, estimated: false, source: 'VERIFIED' }],
  settings: {},
};
let yahoo = {
  'KTY.WA': { currency: 'PLN', events: [{ exDate: '2026-06-01', amount: 30 }, { exDate: '2026-08-17', amount: 32.64 }] },
  'PKO.WA': { currency: 'PLN', events: [{ exDate: '2026-06-20', amount: 5.6 }] },
};
const asked = [];
const sub = { id: 's1', user_id: 'u1', endpoint: 'e', p256dh: 'p', auth: 'a', prefs: { enabled: true, tasks: { on: false } }, watch: [], tz: 'Europe/Warsaw', last_sent: {} };
const db = fakeDb({ push_subscriptions: [sub], owner_coach_profile: [] });
let sent = [];
const loaders = (extra = {}) => ({ loadPortfolio: async () => state, loadDividends: async (s) => (asked.push(s), yahoo[s] || { events: [], currency: 'PLN' }), send: async (_s, m) => (sent.push(m), { ok: true }), loadShorts: async () => ({ positions: [] }), ...extra });
const run = (iso, extra) => runPushCron({ cfg: {}, sb: db, now: new Date(iso), loaders: loaders(extra) });
const divMsgs = () => sent.filter((m) => m.tag === 'dividends');

// 1) Pierwsze uruchomienie po wdrożeniu (9:30 PL) – baseline, 0 powiadomień
let t0 = performance.now();
await run('2026-12-23T08:30:00Z');
let ms1 = performance.now() - t0;
assert.equal(divMsgs().length, 0);
assert.deepEqual([...new Set(asked)].sort(), ['KTY.WA', 'PKO.WA'], 'tylko posiadane (bez sprzedanego PZU)');
const ls = db.tables.push_subscriptions[0].last_sent;
assert.equal(ls.dividends, '2026-12-23');
console.log(`✓ 1. uruchomienie: 0 powiadomień, baseline ${Object.keys(ls.divSeen.keys).length} kluczy, sprawdzone tylko posiadane: ${[...new Set(asked)].join(', ')} (${ms1.toFixed(0)} ms)`);

// Ten sam dzień, kolejna godzina – bez zapytań
asked.length = 0;
await run('2026-12-23T10:30:00Z');
assert.equal(asked.length, 0);
console.log('✓ raz dziennie: kolejna godzina bez zapytań do Yahoo');

// 2) Nowa dywidenda (PKO ogłasza / Yahoo pokazuje dzień dywidendy w 2027) → 1 powiadomienie
yahoo['PKO.WA'].events.push({ exDate: '2027-01-05', amount: 6.1 });
await run('2026-12-24T08:30:00Z');
assert.equal(divMsgs().length, 1);
console.log('✓ nowa dywidenda → 1 powiadomienie:', JSON.stringify(divMsgs()[0]));
assert.match(divMsgs()[0].body, /PKO Bank Polski — 6,10 zł\/akcję \(szac\. 49,41 zł netto · dzień dyw\. 05\.01\.2027\)/);
assert.equal(divMsgs()[0].title, 'FinTrack 📊');
assert.equal(divMsgs()[0].url, '/#/dividends');

// 3) Ponowne uruchomienie (następny dzień, te same dane) → 0
await run('2026-12-25T08:30:00Z');
assert.equal(divMsgs().length, 1);
// To samo zdarzenie z harmonogramu (dzień wypłaty, data ±1 dzień) – bez duplikatu
state.dividendSchedule.push({ id: 'dman', instrumentId: 'pko', dps: 6.1, currency: 'PLN', exDate: '2027-01-04', payDate: '2027-01-20', payDateEstimated: false, estimated: false, source: 'MANUAL' });
await run('2026-12-26T08:30:00Z');
assert.equal(divMsgs().length, 1);
console.log('✓ ponowne uruchomienie: 0 powiadomień; to samo zdarzenie z harmonogramu (±1 dzień) – bez duplikatu');

// 4) Przejście 2026 → 2027: KTY – nowa dywidenda 2027 w harmonogramie (wypłata 04.11.2027) i Yahoo; wpis 2026 nie wraca
state.dividendSchedule.push({ id: 'd27', instrumentId: 'kty', dps: 32.64, currency: 'PLN', exDate: '2027-08-18', payDate: '2027-11-04', payDateEstimated: false, estimated: false, source: 'MANUAL' });
await run('2027-08-10T08:30:00Z');
assert.equal(divMsgs().length, 2);
console.log('✓ 2027:', divMsgs()[1].body);
assert.match(divMsgs()[1].body, /Grupa Kęty — 32,64 zł\/akcję \(szac\. 9,42 zł netto · wypłata 04\.11\.2027\)/);
yahoo['KTY.WA'].events.push({ exDate: '2027-08-17', amount: 32.64 });
await run('2027-08-18T08:30:00Z');
assert.equal(divMsgs().length, 2, 'Yahoo potwierdza to samo zdarzenie – bez duplikatu');
console.log('✓ Yahoo potwierdza KTY 2027 (dzień −1) – bez duplikatu; wpis 2026 (KTY-2026-II) bez ponownego powiadomienia');

// 5) Zbiorcze: 2 nowe naraz → 1 powiadomienie
yahoo['KTY.WA'].events.push({ exDate: '2027-09-01', amount: 1.5 });
yahoo['PKO.WA'].events.push({ exDate: '2027-09-02', amount: 2.5 });
await run('2027-09-03T08:30:00Z');
assert.equal(divMsgs().length, 3);
console.log('✓ 2 nowe naraz → 1 zbiorcze:', divMsgs()[2].body);

// 6) Konto bez akcji (wersja domowa) – bez zapytań, bez powiadomień
const db2 = fakeDb({ push_subscriptions: [{ ...sub, id: 's2', user_id: 'u2', last_sent: {} }], owner_coach_profile: [] });
asked.length = 0;
await runPushCron({ cfg: {}, sb: db2, now: new Date('2026-12-23T08:30:00Z'), loaders: loaders({ loadPortfolio: async () => ({ accounts: [], instruments: [], trades: [], income: [], dividendSchedule: [], settings: {} }) }) });
assert.equal(asked.length, 0);
assert.equal(db2.tables.push_subscriptions[0].last_sent.divSeen, undefined);
// Przełącznik wyłączony
const db3 = fakeDb({ push_subscriptions: [{ ...sub, id: 's3', prefs: { enabled: true, dividends: { on: false } }, last_sent: {} }], owner_coach_profile: [] });
await runPushCron({ cfg: {}, sb: db3, now: new Date('2026-12-23T08:30:00Z'), loaders: loaders() });
assert.equal(asked.length, 0);
console.log('✓ konto bez akcji / ETF-ów i wyłączony przełącznik: brak zapytań i powiadomień');

// 7) Yahoo wolne – budżet czasu: przebieg kończy się w ~3,5 s, dzień nieoznaczony, symbol bez baseline'u
const db4 = fakeDb({ push_subscriptions: [{ ...sub, id: 's4', last_sent: {} }], owner_coach_profile: [] });
t0 = performance.now();
await runPushCron({ cfg: {}, sb: db4, now: new Date('2026-12-23T08:30:00Z'), loaders: loaders({ loadDividends: (s) => new Promise((r) => setTimeout(() => r(yahoo[s]), s === 'PKO.WA' ? 20000 : 50)) }) });
const ms4 = performance.now() - t0;
const l4 = db4.tables.push_subscriptions[0].last_sent;
assert.ok(ms4 < 3700, `czas ${ms4}`);
assert.equal(l4.dividends, undefined, 'dzień nieoznaczony – dokończenie w kolejnej godzinie');
assert.ok(l4.divSeen.base['KTY.WA'] && !l4.divSeen.base['PKO.WA']);
console.log(`✓ Yahoo nie odpowiada (PKO 20 s): przebieg ${ms4.toFixed(0)} ms (limit budżetu 3 s), KTY z baseline'em, PKO w kolejnym przebiegu`);

// 8) Czas przy realistycznych opóźnieniach (15 spółek × 400 ms, 5 równolegle)
const many = { ...state, instruments: Array.from({ length: 15 }, (_, i) => ({ id: `i${i}`, ticker: `T${i}`, yahooSymbol: `T${i}.WA`, name: `Spółka ${i}`, kind: 'STOCK', currency: 'PLN' })), trades: Array.from({ length: 15 }, (_, i) => ({ id: `x${i}`, accountId: 'mb', instrumentId: `i${i}`, side: 'BUY', date: '2025-01-01', quantity: 1, price: 10 })), dividendSchedule: [] };
const db5 = fakeDb({ push_subscriptions: [{ ...sub, id: 's5', last_sent: {} }], owner_coach_profile: [] });
t0 = performance.now();
await runPushCron({ cfg: {}, sb: db5, now: new Date('2026-12-23T08:30:00Z'), loaders: loaders({ loadPortfolio: async () => many, loadDividends: () => new Promise((r) => setTimeout(() => r({ events: [], currency: 'PLN' }), 400)) }) });
const ms5 = performance.now() - t0;
assert.ok(ms5 < 1500);
console.log(`✓ 15 spółek × 400 ms (5 równolegle): sprawdzenie dywidend ${ms5.toFixed(0)} ms`);

// Czyste funkcje: zdarzenie sprzed > 45 dni (uzupełnienie historii) – zapamiętane bez powiadomienia
const pos = [{ symbol: 'A', ticker: 'A', name: 'A', qtyTaxFree: 0, qtyTaxed: 1 }];
let r = detectNewDividends(pos, [], {}, { today: '2026-12-23', checked: new Set(['A']) });
r = detectNewDividends(pos, [{ symbol: 'A', exDate: '2026-03-01', dps: 1 }], r.seen, { today: '2026-12-24', checked: new Set(['A']) });
assert.equal(r.fresh.length, 0);
assert.equal(dividendMessage([]), null);
console.log('✓ stare uzupełnienie historii Yahoo – bez powiadomienia');
console.log('\nDYWIDENDY OK');
