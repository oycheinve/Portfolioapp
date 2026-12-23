// Lekki parser iCalendar (.ics) – tylko serwer (adres kalendarza: zmienna GOOGLE_CALENDAR_ICS_URL, nigdy w przeglądarce).
// Obsługa: wydarzenia jednorazowe, całodniowe (VALUE=DATE, DTEND wyłącznie), wielodniowe, powtarzalne (RRULE: FREQ
// DAILY / WEEKLY / MONTHLY / YEARLY, INTERVAL, COUNT, UNTIL, BYDAY z numerem, BYMONTHDAY, BYMONTH), EXDATE,
// RECURRENCE-ID (zmienione pojedyncze wystąpienie), STATUS:CANCELLED. Strefy: „Z” (UTC), TZID (IANA; nieznana nazwa,
// np. z Outlooka → Europe/Warsaw) i czas „pływający” (= Europe/Warsaw). Wynik – wystąpienia w czasie polskim.
export const CAL_TZ = 'Europe/Warsaw';
const DAY_MS = 86400000;
const pad = (n) => String(n).padStart(2, '0');

// ── Strefy czasowe (Intl, bez bibliotek) ──
const fmtCache = new Map();
function fmt(tz) {
  if (!fmtCache.has(tz)) fmtCache.set(tz, new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }));
  return fmtCache.get(tz);
}
export function validTz(tz) {
  if (!tz) return CAL_TZ;
  try {
    fmt(tz);
    return tz;
  } catch {
    return CAL_TZ;
  }
}
// Składniki zegara ściennego w strefie tz dla chwili ms (UTC)
export function wallParts(ms, tz = CAL_TZ) {
  const p = Object.fromEntries(fmt(tz).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), h: Number(p.hour) % 24, mi: Number(p.minute), s: Number(p.second) };
}
const offsetAt = (ms, tz) => {
  const w = wallParts(ms, tz);
  return Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi, w.s) - Math.floor(ms / 1000) * 1000;
};
// Zegar ścienny w strefie tz → chwila UTC (ms); przy zmianie czasu – najbliższa poprawna godzina
export function zonedToUtc(y, m, d, h = 0, mi = 0, s = 0, tz = CAL_TZ) {
  const guess = Date.UTC(y, m - 1, d, h, mi, s);
  let utc = guess - offsetAt(guess, tz);
  const o2 = offsetAt(utc, tz);
  if (guess - o2 !== utc) utc = guess - o2;
  return utc;
}
export const warsawDayOf = (ms) => {
  const w = wallParts(ms, CAL_TZ);
  return `${w.y}-${pad(w.m)}-${pad(w.d)}`;
};
export const warsawTimeOf = (ms) => {
  const w = wallParts(ms, CAL_TZ);
  return `${pad(w.h)}:${pad(w.mi)}`;
};
const dayMs = (iso) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
const isoOfUtc = (ms) => new Date(ms).toISOString().slice(0, 10);
export const addDaysIso = (iso, n) => isoOfUtc(dayMs(iso) + n * DAY_MS);

// ── Odczyt pliku ──
const unescapeText = (v) => String(v || '').replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1').replace(/\s+/g, ' ').trim();

function parseLine(line) {
  // NAZWA;PARAM=x;PARAM2="a:b":WARTOŚĆ – dwukropek w cudzysłowie należy do parametru
  let i = 0;
  let quoted = false;
  for (; i < line.length; i += 1) {
    const c = line[i];
    if (c === '"') quoted = !quoted;
    else if (c === ':' && !quoted) break;
  }
  const head = line.slice(0, i);
  const value = line.slice(i + 1);
  const [name, ...rest] = head.split(';');
  const params = {};
  for (const r of rest) {
    const k = r.indexOf('=');
    if (k > 0) params[r.slice(0, k).toUpperCase()] = r.slice(k + 1).replace(/^"|"$/g, '');
  }
  return { name: name.toUpperCase(), params, value };
}

// Data / czas z właściwości → { allDay, y, m, d, h, mi, s, tz, utc } (utc – czas bezwzględny albo null dla całodniowych)
export function parseDate(value, params = {}) {
  const v = String(value || '').trim();
  const m = v.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, z] = m;
  if (params.VALUE === 'DATE' || h === undefined) return { allDay: true, y: +y, m: +mo, d: +d, h: 0, mi: 0, s: 0, tz: CAL_TZ, utc: null };
  const tz = z ? 'UTC' : validTz(params.TZID);
  const utc = zonedToUtc(+y, +mo, +d, +h, +mi, +(s || 0), tz);
  // Wystąpienia liczone w zegarze ściennym strefy wydarzenia (stała godzina przy zmianie czasu letni / zimowy)
  const w = z ? wallParts(utc, CAL_TZ) : { y: +y, m: +mo, d: +d, h: +h, mi: +mi, s: +(s || 0) };
  return { allDay: false, ...w, tz: z ? CAL_TZ : tz, utc };
}

const durationMs = (v) => {
  const m = String(v || '').match(/^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  if (!m) return null;
  const [, sign, w, d, h, mi, s] = m;
  const ms = (((+w || 0) * 7 + (+d || 0)) * 24 * 3600 + (+h || 0) * 3600 + (+mi || 0) * 60 + (+s || 0)) * 1000;
  return sign === '-' ? -ms : ms;
};

export function parseIcs(text) {
  const lines = String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n[ \t]/g, '') // zawinięte linie (RFC 5545 §3.1)
    .split('\n');
  const events = [];
  let cur = null;
  let depth = 0; // VALARM itp. wewnątrz VEVENT – pomijane
  for (const raw of lines) {
    if (!raw.trim()) continue;
    const { name, params, value } = parseLine(raw);
    if (name === 'BEGIN') {
      if (value.toUpperCase() === 'VEVENT' && !cur) cur = { exdates: [] };
      else if (cur) depth += 1;
      continue;
    }
    if (name === 'END') {
      if (cur && depth > 0) depth -= 1;
      else if (cur && value.toUpperCase() === 'VEVENT') {
        if (cur.uid && cur.start) events.push(cur);
        cur = null;
      }
      continue;
    }
    if (!cur || depth > 0) continue;
    if (name === 'UID') cur.uid = value.trim();
    else if (name === 'SUMMARY') cur.summary = unescapeText(value);
    else if (name === 'LOCATION') cur.location = unescapeText(value);
    else if (name === 'STATUS') cur.status = value.trim().toUpperCase();
    else if (name === 'DTSTART') cur.start = parseDate(value, params);
    else if (name === 'DTEND') cur.end = parseDate(value, params);
    else if (name === 'DURATION') cur.duration = durationMs(value);
    else if (name === 'RRULE') cur.rrule = parseRrule(value);
    else if (name === 'RECURRENCE-ID') cur.recurrenceId = parseDate(value, params);
    else if (name === 'EXDATE') for (const v of value.split(',')) cur.exdates.push(parseDate(v, params));
  }
  return events;
}

export function parseRrule(v) {
  const r = {};
  for (const part of String(v || '').split(';')) {
    const [k, val] = part.split('=');
    if (k && val !== undefined) r[k.toUpperCase()] = val;
  }
  const byday = (r.BYDAY || '')
    .split(',')
    .filter(Boolean)
    .map((x) => {
      const m = x.match(/^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$/i);
      return m ? { n: m[1] ? Number(m[1]) : 0, wd: ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'].indexOf(m[2].toUpperCase()) } : null;
    })
    .filter(Boolean);
  const nums = (s) => String(s || '').split(',').filter(Boolean).map(Number).filter(Number.isFinite);
  return {
    freq: String(r.FREQ || '').toUpperCase(),
    interval: Math.max(1, Number(r.INTERVAL) || 1),
    count: r.COUNT ? Math.max(0, Number(r.COUNT)) : null,
    until: r.UNTIL ? parseDate(r.UNTIL, {}) : null,
    byday,
    bymonthday: nums(r.BYMONTHDAY),
    bymonth: nums(r.BYMONTH),
  };
}

// ── Wystąpienia ──
const wallKey = (p) => `${p.y}-${pad(p.m)}-${pad(p.d)}`;
const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

// Dni (zegar ścienny, „RRRR-MM-DD”) kolejnych wystąpień reguły – w kolejności, od dnia startu
function* ruleDays(start, rule) {
  const s0 = Date.UTC(start.y, start.m - 1, start.d);
  const startWd = new Date(s0).getUTCDay();
  const iv = rule.interval;
  const MAX_PERIODS = 3000;
  if (rule.freq === 'DAILY') {
    for (let k = 0; k < MAX_PERIODS * 3; k += 1) {
      const ms = s0 + k * iv * DAY_MS;
      const dt = new Date(ms);
      if (rule.bymonth.length && !rule.bymonth.includes(dt.getUTCMonth() + 1)) continue;
      if (rule.byday.length && !rule.byday.some((b) => b.wd === dt.getUTCDay())) continue;
      yield isoOfUtc(ms);
    }
  } else if (rule.freq === 'WEEKLY') {
    const wds = rule.byday.length ? rule.byday.map((b) => b.wd) : [startWd];
    // Tydzień od poniedziałku (WKST=MO – domyślny w Google)
    const monday = s0 - ((startWd + 6) % 7) * DAY_MS;
    for (let k = 0; k < MAX_PERIODS; k += 1) {
      const base = monday + k * iv * 7 * DAY_MS;
      const days = wds.map((wd) => base + ((wd + 6) % 7) * DAY_MS).sort((a, b) => a - b);
      for (const ms of days) if (ms >= s0) yield isoOfUtc(ms);
    }
  } else if (rule.freq === 'MONTHLY' || rule.freq === 'YEARLY') {
    const step = rule.freq === 'MONTHLY' ? iv : 12 * iv;
    for (let k = 0; k < MAX_PERIODS; k += 1) {
      const mIdx = start.m - 1 + k * step;
      const y = start.y + Math.floor(mIdx / 12);
      const months = rule.freq === 'YEARLY' && rule.bymonth.length ? rule.bymonth : [(mIdx % 12) + 1];
      const out = [];
      for (const m of months) {
        if (rule.freq === 'MONTHLY' && rule.bymonth.length && !rule.bymonth.includes(m)) continue;
        const n = daysInMonth(y, m);
        if (rule.byday.length) {
          for (const b of rule.byday) {
            const all = [];
            for (let d = 1; d <= n; d += 1) if (new Date(Date.UTC(y, m - 1, d)).getUTCDay() === b.wd) all.push(d);
            const pick = b.n > 0 ? [all[b.n - 1]] : b.n < 0 ? [all[all.length + b.n]] : all;
            for (const d of pick) if (d) out.push(Date.UTC(y, m - 1, d));
          }
        } else if (rule.bymonthday.length) {
          for (const md of rule.bymonthday) {
            const d = md > 0 ? md : n + md + 1;
            if (d >= 1 && d <= n) out.push(Date.UTC(y, m - 1, d));
          }
        } else if (start.d <= n) out.push(Date.UTC(y, m - 1, start.d)); // 31. dnia – miesiące krótsze pomijane (RFC)
      }
      for (const ms of [...new Set(out)].sort((a, b) => a - b)) if (ms >= s0) yield isoOfUtc(ms);
    }
  }
}

// Wystąpienia wydarzeń, które nachodzą na dni [fromDay, toDay] (czas polski). Wynik (posortowany):
// { id, uid, title, location, day, endDay (włącznie), allDay, start ('HH:MM' | null), end, hours }
// id – stały identyfikator wystąpienia: UID dla wydarzenia jednorazowego, „UID|RRRR-MM-DD” (dzień pierwotny) dla serii.
export function expandEvents(events, fromDay, toDay, { max = 600 } = {}) {
  const out = [];
  const overrides = new Map(); // UID → Set(dzień pierwotny) – wystąpienia zastąpione przez RECURRENCE-ID
  for (const ev of events) if (ev.recurrenceId) {
    if (!overrides.has(ev.uid)) overrides.set(ev.uid, new Set());
    overrides.get(ev.uid).add(wallKey(ev.recurrenceId));
  }
  const fromMs = dayMs(fromDay);
  const toMs = dayMs(toDay);
  const push = (ev, id, startUtc, endUtc, allDay, startDay, endDay) => {
    if (endDay < fromDay || startDay > toDay) return;
    const hours = allDay ? 0 : Math.max(0, Math.round(((endUtc - startUtc) / 3600000) * 100) / 100);
    out.push({ id, uid: ev.uid, title: ev.summary || '', location: ev.location || '', day: startDay, endDay, allDay, start: allDay ? null : warsawTimeOf(startUtc), end: allDay ? null : warsawTimeOf(endUtc), hours });
  };
  for (const ev of events) {
    if (ev.status === 'CANCELLED') continue;
    const s = ev.start;
    // Długość wydarzenia: DTEND, DURATION albo domyślnie (całodniowe – 1 dzień, z godziną – 0)
    let spanMs;
    let spanDays = 1;
    if (s.allDay) {
      if (ev.end?.allDay) spanDays = Math.max(1, Math.round((Date.UTC(ev.end.y, ev.end.m - 1, ev.end.d) - Date.UTC(s.y, s.m - 1, s.d)) / DAY_MS));
      else if (ev.duration) spanDays = Math.max(1, Math.round(ev.duration / DAY_MS));
    } else spanMs = ev.end?.utc ? Math.max(0, ev.end.utc - s.utc) : ev.duration ?? 0;
    const occurrence = (dayIso, id) => {
      const [y, m, d] = dayIso.split('-').map(Number);
      if (s.allDay) {
        push(ev, id, null, null, true, dayIso, addDaysIso(dayIso, spanDays - 1));
      } else {
        const st = zonedToUtc(y, m, d, s.h, s.mi, s.s, s.tz);
        const en = st + spanMs;
        // Koniec dokładnie o północy należy do dnia poprzedniego
        push(ev, id, st, en, false, warsawDayOf(st), warsawDayOf(Math.max(st, en - 1)));
      }
    };
    if (ev.recurrenceId) {
      // Zmienione wystąpienie serii – własna data, identyfikator wg dnia pierwotnego
      const dayIso = s.allDay ? wallKey(s) : wallKey(s);
      occurrence(dayIso, `${ev.uid}|${wallKey(ev.recurrenceId)}`);
      continue;
    }
    if (!ev.rrule?.freq || !['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(ev.rrule.freq)) {
      occurrence(wallKey(s), ev.uid);
      continue;
    }
    const ex = new Set(ev.exdates.filter(Boolean).map(wallKey));
    const skip = overrides.get(ev.uid) || new Set();
    const until = ev.rrule.until ? (ev.rrule.until.utc ? warsawDayOf(ev.rrule.until.utc) : wallKey(ev.rrule.until)) : null;
    let n = 0;
    for (const dayIso of ruleDays(s, ev.rrule)) {
      if (until && dayIso > until) break;
      n += 1;
      if (ev.rrule.count !== null && n > ev.rrule.count) break;
      if (dayMs(dayIso) > toMs + DAY_MS) break; // po końcu okna (z zapasem na strefę)
      if (dayMs(dayIso) + (spanDays + 1) * DAY_MS + (spanMs || 0) < fromMs) continue;
      if (ex.has(dayIso) || skip.has(dayIso)) continue;
      occurrence(dayIso, `${ev.uid}|${dayIso}`);
      if (out.length > max * 3) break;
    }
  }
  return out.sort((a, b) => a.day.localeCompare(b.day) || String(a.start || '').localeCompare(String(b.start || ''))).slice(0, max);
}
