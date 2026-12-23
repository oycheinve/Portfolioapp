import assert from 'node:assert/strict';
import http from 'node:http';
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.window = { addEventListener() {}, dispatchEvent() {}, localStorage: globalThis.localStorage };
globalThis.CustomEvent = class {};
const users = { tok_user: { id: 'u2', email: 'someone@example.test', email_confirmed_at: '2026-01-01' }, tok_owner: { id: 'u1', email: 'owner@example.test', email_confirmed_at: '2026-01-01' } };
const srv = http.createServer((req, res) => {
  const tok = String(req.headers.authorization || '').replace('Bearer ', '');
  res.setHeader('Content-Type', 'application/json');
  if (req.url.startsWith('/auth/v1/user') && users[tok]) return res.end(JSON.stringify(users[tok]));
  // Tabela owner_calendar_cache – brak (jak przed uruchomieniem SQL)
  if (req.url.startsWith('/rest/v1/owner_calendar_cache')) {
    res.statusCode = 404;
    return res.end(JSON.stringify({ code: 'PGRST205', message: "Could not find the table 'public.owner_calendar_cache'" }));
  }
  res.statusCode = 401;
  res.end('{}');
});
await new Promise((r) => srv.listen(0, r));
process.env.SUPABASE_URL = `http://127.0.0.1:${srv.address().port}`;
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-test';
process.env.OWNER_EMAIL = 'owner@example.test';
delete process.env.GOOGLE_CALENDAR_ICS_URL;
const { default: handler } = await import('../api/owner.js');
const call = (url, tok, method = 'GET', body) =>
  new Promise((resolve) => {
    const req = { url, method, headers: tok ? { authorization: `Bearer ${tok}` } : {}, body: body || {} };
    const res = { statusCode: 0, headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(b) { resolve({ status: this.statusCode, body: JSON.parse(b) }); } };
    handler(req, res);
  });
let r = await call('/api/owner?op=check', 'tok_user');
assert.deepEqual(r.body, { isOwner: false });
for (const [u, m] of [['/api/owner?op=calendar', 'GET'], ['/api/owner?op=calendar-sync', 'POST'], ['/api/calendar-sync', 'POST'], ['/api/owner?op=calendar', 'PUT']]) {
  r = await call(u, 'tok_user', m);
  assert.equal(r.status, 403, `${m} ${u}`);
  r = await call(u, null, m);
  assert.equal(r.status, 401);
}
console.log('✓ zwykłe konto (isOwner=false): calendar / calendar-sync / alias /api/calendar-sync → 403, bez logowania → 401');
r = await call('/api/calendar-sync', 'tok_owner', 'POST');
assert.deepEqual([r.status, r.body], [200, { configured: false }]);
r = await call('/api/owner?op=calendar', 'tok_owner');
assert.equal(r.status, 200);
assert.equal(r.body.configured, false);
assert.deepEqual(r.body.setup, ['owner_calendar.sql']);
console.log('✓ właściciel bez GOOGLE_CALENDAR_ICS_URL i bez tabeli: 200 { configured:false } + wskazówka SQL (bez błędów 500)');
process.env.GOOGLE_CALENDAR_ICS_URLS = 'https://a.example/secret1/basic.ics, https://b.example/secret2/basic.ics';
for (const [u, m] of [['/api/owner?op=calendar', 'GET'], ['/api/calendar-sync', 'POST']]) {
  r = await call(u, 'tok_user', m);
  assert.equal(r.status, 403, `${m} ${u} z wieloma źródłami`);
}
r = await call('/api/owner?op=calendar', 'tok_owner');
assert.equal(r.status, 200);
assert.ok(!/example|secret/.test(JSON.stringify(r.body)), 'brak adresów w odpowiedzi');
assert.equal(r.body.configured, true);
console.log('✓ GOOGLE_CALENDAR_ICS_URLS (2 źródła): zwykłe konto → 403; odpowiedź dla właściciela bez adresów URL');
srv.close();
console.log('\nGATE OK');
