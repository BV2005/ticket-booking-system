import { useEffect, useState } from 'react';
import { io } from 'socket.io-client';
import { api } from '../api';

type Availability = { categoryId: string; category: string; available: number };
type WaitlistEntry = { id: string; event_id: string; category_id: string; status: string; seats_requested: number };

export function WaitlistJoin({ eventId }: { eventId: string }) {
  const [availability, setAvailability] = useState<Availability[]>([]);
  const [mine, setMine] = useState<WaitlistEntry[]>([]);
  const [message, setMessage] = useState('');
  const [busyId, setBusyId] = useState<string>();
  const [seatsWanted, setSeatsWanted] = useState<Record<string, string>>({});

  const load = () => Promise.all([
    api<Availability[]>(`/seats/event/${eventId}/availability`),
    api<WaitlistEntry[]>('/waitlist/me'),
  ]).then(([avail, waitlist]) => { setAvailability(avail); setMine(waitlist); }).catch(requestError => setMessage(requestError.message));

  useEffect(() => {
    load();
    const socket = io(import.meta.env.VITE_SOCKET_URL ?? 'http://localhost:3000', { transports: ['websocket'] });
    socket.emit('join:event', { eventId });
    socket.on('seat:update', load);
    socket.on('waitlist:update', load);
    return () => { socket.disconnect(); };
  }, [eventId]);

  if (!availability.length) return null;

  async function join(categoryId: string) {
    setBusyId(categoryId);
    setMessage('');
    try { await api('/waitlist', { method: 'POST', body: JSON.stringify({ eventId, categoryId, seatsRequested: Number(seatsWanted[categoryId] ?? 1) }) }); await load(); }
    catch (requestError: any) { setMessage(requestError.message); }
    finally { setBusyId(undefined); }
  }

  return <div className="card panel mt-5">
    <p className="eyebrow">Seats together</p>
    <h3 className="m-0 text-lg font-bold text-slate-800">Reserve a specific number of seats</h3>
    <p className="mt-2 text-sm text-slate-500">Need a set number of seats together — a family, a group? Tell us how many and we'll email you the moment that many open up, first come first served. This also works when some seats are already free but not enough for your group.</p>
    <div className="mt-4 grid gap-2">
      {availability.map(row => {
        const existing = mine.find(entry => entry.event_id === eventId && entry.category_id === row.categoryId && (entry.status === 'waiting' || entry.status === 'offered'));
        const wanted = Math.max(1, Number(seatsWanted[row.categoryId] ?? 1));
        const canBookNow = row.available >= wanted;
        return <div className="rounded-2xl border border-slate-100 p-3" key={row.categoryId}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="font-medium text-slate-700">{row.category} <small className="text-slate-400">· {row.available} available now</small></span>
            {existing
              ? <span className="rounded-full bg-amber-50 px-2.5 py-1 text-xs font-bold text-amber-700">{existing.status === 'offered' ? 'Seats ready — check your reservation' : `Waiting for ${existing.seats_requested} seat${existing.seats_requested === 1 ? '' : 's'}`}</span>
              : <div className="flex items-center gap-2">
                  <input aria-label={`Seats wanted for ${row.category}`} type="number" min="1" max="10" className="w-16" value={seatsWanted[row.categoryId] ?? '1'} onChange={input => setSeatsWanted({ ...seatsWanted, [row.categoryId]: input.target.value })} />
                  <button className="btn btn-secondary text-sm" disabled={busyId === row.categoryId} onClick={() => join(row.categoryId)}>{busyId === row.categoryId ? 'Joining…' : 'Join waitlist'}</button>
                </div>}
          </div>
          {!existing && canBookNow && <p className="m-0 mt-2 text-xs text-emerald-700">You can already book {wanted} seat{wanted === 1 ? '' : 's'} here right now from the seat map above — but you can still queue here if you'd rather wait for a specific arrangement, like seats together.</p>}
        </div>;
      })}
    </div>
    {message && <div className="toast">{message}</div>}
  </div>;
}
