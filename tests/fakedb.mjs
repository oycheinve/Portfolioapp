// Atrapa klienta Supabase (in-memory) dla testów regresji (node --test tests/)
// Minimalna atrapa klienta Supabase (in-memory) do testów
export function fakeDb(tables = {}, { missingCols = [] } = {}) {
  const T = tables;
  let seq = 1;
  const from = (name) => {
    T[name] ||= [];
    const st = { name, filters: [], op: 'select', payload: null, cols: '*' };
    const rows = () => T[name].filter((r) => st.filters.every((f) => f(r)));
    const exec = () => {
      if (st.cols && missingCols.some((c) => st.cols.includes(c))) return { data: null, error: { code: '42703', message: `column ${missingCols[0]} does not exist` } };
      if (st.op === 'select') return { data: rows().map((r) => ({ ...r })), error: null };
      if (st.op === 'insert') {
        const list = Array.isArray(st.payload) ? st.payload : [st.payload];
        for (const r of list) {
          if (r.calendar_event_uid && T[name].some((x) => x.user_id === r.user_id && x.calendar_event_uid === r.calendar_event_uid)) return { data: null, error: { code: '23505', message: 'duplicate' } };
          T[name].push({ id: `id${seq++}`, ...r });
        }
        return { data: null, error: null };
      }
      if (st.op === 'update') {
        for (const r of rows()) Object.assign(r, st.payload);
        return { data: null, error: null };
      }
      if (st.op === 'delete') {
        const del = new Set(rows());
        T[name] = T[name].filter((r) => !del.has(r));
        return { data: null, error: null };
      }
      if (st.op === 'upsert') {
        const key = st.onConflict || 'id';
        const ex = T[name].find((r) => r[key] === st.payload[key]);
        if (ex) Object.assign(ex, st.payload);
        else T[name].push({ ...st.payload });
        return { data: null, error: null };
      }
      return { data: null, error: null };
    };
    const q = {
      select(cols = '*') {
        if (st.op === 'select') st.cols = cols;
        return q;
      },
      eq(k, v) {
        st.filters.push((r) => r[k] === v);
        return q;
      },
      gte(k, v) {
        st.filters.push((r) => r[k] >= v);
        return q;
      },
      not(k, op, v) {
        st.filters.push((r) => (op === 'is' && v === null ? r[k] !== null && r[k] !== undefined : true));
        return q;
      },
      in(k, vals) {
        st.filters.push((r) => vals.includes(r[k]));
        return q;
      },
      order() {
        return q;
      },
      limit() {
        return q;
      },
      insert(p) {
        st.op = 'insert';
        st.payload = p;
        st.cols = '';
        return q;
      },
      update(p) {
        st.op = 'update';
        st.payload = p;
        st.cols = '';
        return q;
      },
      delete() {
        st.op = 'delete';
        st.cols = '';
        return q;
      },
      upsert(p, o = {}) {
        st.op = 'upsert';
        st.payload = p;
        st.onConflict = o.onConflict;
        st.cols = '';
        return q;
      },
      maybeSingle() {
        const r = exec();
        return Promise.resolve({ data: r.data ? r.data[0] || null : null, error: r.error });
      },
      then(res, rej) {
        return Promise.resolve(exec()).then(res, rej);
      },
    };
    return q;
  };
  return { from, tables: T };
}
