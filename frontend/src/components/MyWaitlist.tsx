import { useEffect, useState } from 'react';
import { io } from 'socket.io-client';
import { api } from '../api';

type WaitlistEntry = {
  id: string; event_id: string; category_id: string;
  status: 'waiting' | 'offered' | 'expired' | 'converted' | 'cancelled';
  queue_position: string; seats_requested: number;
  title: string; category: string;
};

function EntryRow({ entry, onChange }: { entry: WaitlistEntry; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function leave() {
    setBusy(true); setError('');
    try { await api(`/waitlist/${entry.id}`, { method: 'DELETE' }); onChange(); }
    catch (requestError: any) { setError(requestError.message); }
    finally { setBusy(false); }
  }

  return <article className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-100 p-4">
    <div className="flex items-center gap-3">
      <span className="grid h-11 w-11 place-items-center rounded-xl bg-amber-100 text-lg text-amber-700">⏳</span>
      <div>
        <b className="text-sm text-slate-800">{entry.title}</b>
        <p className="m-0 mt-1 text-xs text-slate-500">{entry.category} · {entry.seats_requested} seat{entry.seats_requested === 1 ? '' : 's'} · position #{entry.queue_position}</p>
        {error && <p className="m-0 mt-1 text-xs text-rose-600">{error}</p>}
      </div>
    </div>
    <div className="flex items-center gap-3">
      <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-bold capitalize text-slate-600">waiting</span>
      <button className="btn btn-ghost text-sm" disabled={busy} onClick={leave}>Leave</button>
    </div>
  </article>;
}

export function MyWaitlist({ customerId }: { customerId: string }) {
  const [entries, setEntries] = useState<WaitlistEntry[]>([]);
  const [error, setError] = useState('');
  const load = () => api<WaitlistEntry[]>('/waitlist/me').then(setEntries).catch(requestError => setError(requestError.message));

  useEffect(() => {
    load();
    const socket = io(import.meta.env.VITE_SOCKET_URL ?? 'http://localhost:3000', { transports: ['websocket'] });
    socket.emit('join:customer', { customerId });
    socket.on('waitlist:update', load);
    return () => { socket.disconnect(); };
  }, [customerId]);

  // Entries stop being "waiting" the moment they're matched — matched seats move to the
  // reservation panel instead, so this list only ever shows what's still queued.
  const waiting = entries.filter(entry => entry.status === 'waiting');

  return <div className="card panel">
    {error && <div className="toast">{error}</div>}
    <div className="grid gap-3">{waiting.map(entry => <EntryRow key={entry.id} entry={entry} onChange={load} />)}</div>
    {!waiting.length && <p className="py-4 text-sm text-slate-500">Join a waitlist from a sold-out event to see it here. Once seats free up, they'll appear in your reservation.</p>}
  </div>;
}
