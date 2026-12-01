import { useEffect, useState } from 'react';
import { History, Loader2 } from 'lucide-react';
import { getClient, getSession } from '../../lib/cloud.js';
import { useOwner } from '../../lib/owner.js';
import { Card } from '../ui.jsx';

// Edytor historii wykonań zadań (tylko właściciel, zwinięty w „Mój Profil i Strategia”). Czas odhaczenia zapisuje się
// cicho przy każdym odhaczeniu (kolumna done_at w daily / weekly / monthly_task_logs – data, dzień tygodnia, godzina);
// tutaj można rzadko poprawić dzień (zadania dzienne) albo godzinę, gdy odhaczenie było spóźnione.
const WEEKDAYS = ['nd', 'pn', 'wt', 'śr', 'cz', 'pt', 'sb'];
const pad = (n) => String(n).padStart(2, '0');
const localDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localTime = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const KINDS = [
  { id: 'daily', label: 'dzienne', tasks: 'daily_tasks', logs: 'daily_task_logs', key: 'day' },
  { id: 'weekly', label: 'tygodniowe', tasks: 'weekly_tasks', logs: 'weekly_task_logs', key: 'week_id' },
  { id: 'monthly', label: 'miesięczne', tasks: 'monthly_tasks', logs: 'monthly_task_logs', key: 'month' },
];
const field = 'h-8 min-w-0 rounded-md border border-stone-200 bg-white px-1.5 text-xs dark:border-white/10 dark:bg-neutral-800';

export default function TaskHistoryEditor() {
  const { isOwner } = useOwner();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState(null);
  const [msg, setMsg] = useState('');
  const [edits, setEdits] = useState({});

  const load = async () => {
    setMsg('');
    try {
      const user = (await getSession())?.user;
      if (!user) return setMsg('Zaloguj się – historia wykonań jest na koncie w chmurze.');
      const sb = await getClient();
      const out = [];
      for (const k of KINDS) {
        const [t, l] = await Promise.all([
          sb.from(k.tasks).select('id, title').eq('user_id', user.id),
          sb.from(k.logs).select(`task_id, ${k.key}, done_at`).eq('user_id', user.id).order('done_at', { ascending: false }).limit(60),
        ]);
        if (t.error || l.error) continue; // tabela niedostępna – pominięta
        const titles = new Map((t.data || []).map((x) => [x.id, x.title]));
        for (const x of l.data || []) if (x.done_at) out.push({ kind: k, taskId: x.task_id, key: x[k.key], doneAt: x.done_at, title: titles.get(x.task_id) || '(usunięte zadanie)' });
      }
      out.sort((a, b) => String(b.doneAt).localeCompare(String(a.doneAt)));
      setRows(out.slice(0, 80));
    } catch (e) {
      setMsg(e.message);
    }
    return undefined;
  };
  useEffect(() => {
    if (open && isOwner && rows === null) load();
  }, [open, isOwner]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!isOwner) return null;

  const id = (r) => `${r.kind.id}|${r.taskId}|${r.key}`;
  const save = async (r) => {
    const e = edits[id(r)] || {};
    const d = new Date(r.doneAt);
    const date = e.date || localDate(d);
    const time = e.time || localTime(d);
    const at = new Date(`${date}T${time}:00`);
    if (Number.isNaN(at.getTime())) return setMsg('Nieprawidłowa data lub godzina');
    try {
      const sb = await getClient();
      const user = (await getSession())?.user;
      if (r.kind.id === 'daily' && date !== r.key) {
        // Inny dzień zadania dziennego: przeniesienie odhaczenia (nowy wpis, stary usunięty)
        const ins = await sb.from(r.kind.logs).upsert({ task_id: r.taskId, day: date, user_id: user.id, done_at: at.toISOString() }, { onConflict: 'task_id,day' });
        if (ins.error) throw ins.error;
        const del = await sb.from(r.kind.logs).delete().eq('task_id', r.taskId).eq('day', r.key).eq('user_id', user.id);
        if (del.error) throw del.error;
      } else {
        const upd = await sb.from(r.kind.logs).update({ done_at: at.toISOString() }).eq('task_id', r.taskId).eq(r.kind.key, r.key).eq('user_id', user.id);
        if (upd.error) throw upd.error;
      }
      setEdits((x) => ({ ...x, [id(r)]: undefined }));
      setMsg(`Zapisano: ${r.title} – ${date} ${time} (widok Zadań odświeży się po ponownym otwarciu)`);
      await load();
    } catch (err) {
      setMsg(`Błąd zapisu: ${err.message}`);
    }
    return undefined;
  };

  return (
    <Card collapsible defaultOpen={false} storageKey="fintrack-owner-task-history" title="Edytor historii wykonań zadań" subtitle="Rzadkie poprawki dnia lub godziny odhaczenia" icon={History} summary="czas odhaczeń zapisuje się automatycznie">
      <div className="space-y-2" ref={(el) => el && !open && setOpen(true)}>
        {rows === null && !msg && (
          <p className="flex items-center gap-2 text-xs text-stone-500">
            <Loader2 size={14} className="animate-spin" /> Wczytywanie…
          </p>
        )}
        {msg && <p className="text-xs text-stone-600 dark:text-stone-300" role="status">{msg}</p>}
        {rows?.length === 0 && <p className="text-xs text-stone-500">Brak odhaczonych zadań.</p>}
        <ul className="divide-y divide-stone-100 dark:divide-white/5" aria-label="Historia wykonań zadań">
          {(rows || []).map((r) => {
            const d = new Date(r.doneAt);
            const e = edits[id(r)] || {};
            const set = (patch) => setEdits((x) => ({ ...x, [id(r)]: { ...e, ...patch } }));
            return (
              <li key={id(r)} className="py-2">
                <div className="flex items-baseline justify-between gap-2 text-xs">
                  <span className="min-w-0 truncate font-medium">{r.title}</span>
                  <span className="shrink-0 text-stone-500 tabular">
                    {r.kind.label} · {WEEKDAYS[d.getDay()]} {localDate(d)} {localTime(d)}
                  </span>
                </div>
                <div className="mt-1 flex items-center gap-1.5">
                  <input type="date" className={field} value={e.date || localDate(d)} onChange={(ev) => set({ date: ev.target.value })} aria-label={`Dzień: ${r.title}`} />
                  <input type="time" className={`${field} w-24`} value={e.time || localTime(d)} onChange={(ev) => set({ time: ev.target.value })} aria-label={`Godzina: ${r.title}`} />
                  <button type="button" disabled={!e.date && !e.time} onClick={() => save(r)} className="h-8 rounded-md bg-blue-600 px-2.5 text-xs font-semibold text-white disabled:opacity-40 dark:bg-blue-500 dark:text-neutral-950">
                    Zapisz
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </Card>
  );
}
