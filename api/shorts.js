// /api/shorts (GET) – bieżący rejestr krótkich pozycji netto KNF (dane publiczne, bez AI). Aplikacja dopasowuje pozycje
// do spółek z portfela (plakietka w Portfelu, alert). Odpowiedź buforowana przez CDN (1 h, z odświeżaniem w tle do 12 h).
import { fetchKnfShorts } from './_lib/knf.js';

export default async function handler(req, res) {
  const send = (status, body, cache = 'no-store') => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', cache);
    res.end(JSON.stringify(body));
  };
  if (req.method !== 'GET') return send(405, { error: 'Użyj GET' });
  try {
    const { positions, total } = await fetchKnfShorts();
    return send(200, { positions, total, fetchedAt: new Date().toISOString() }, 'public, s-maxage=3600, stale-while-revalidate=43200');
  } catch (e) {
    return send(e.maintenance ? 503 : 502, { error: e.message, maintenance: !!e.maintenance }, 'public, s-maxage=300');
  }
}
