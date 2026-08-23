import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import type { HeldSeat } from './SeatMap';

export function Checkout({ holds, onDone, onRelease }: { holds: HeldSeat[]; onDone: () => void; onRelease: (hold: HeldSeat) => void }) {
  const [seconds, setSeconds] = useState(0);
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const deadline = useMemo(() => holds.length ? Math.min(...holds.map(hold => new Date(hold.expiresAt).getTime())) : 0, [holds]);
  const total = holds.reduce((sum, hold) => sum + hold.price, 0);
  const latest = useRef({ holds, onRelease });
  latest.current = { holds, onRelease };

  useEffect(() => {
    if (!deadline) { setSeconds(0); return; }
    const tick = () => {
      setSeconds(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
      const now = Date.now();
      latest.current.holds.filter(hold => new Date(hold.expiresAt).getTime() <= now).forEach(latest.current.onRelease);
    };
    tick(); const id = setInterval(tick, 1000); return () => clearInterval(id);
  }, [deadline]);

  async function confirm() {
    setLoading(true); setMessage('');
    try { await api('/bookings/confirm', { method: 'POST', body: JSON.stringify({ holdIds: holds.map(hold => hold.holdId) }) }); setMessage('Booking confirmed. Your QR ticket is on its way.'); onDone(); }
    catch (requestError: any) { setMessage(requestError.message); }
    finally { setLoading(false); }
  }

  async function releaseAll() {
    setLoading(true); setMessage('');
    const results = await Promise.allSettled(holds.map(hold => api(`/bookings/hold/${hold.holdId}`, { method: 'DELETE' }).then(() => onRelease(hold))));
    const failures = results.filter(result => result.status === 'rejected');
    if (failures.length) setMessage('Some seats could not be released. Refresh and try again.');
    setLoading(false);
  }

  if (!holds.length) return <aside className="card panel sticky top-5"><p className="eyebrow">Your reservation</p><h3 className="m-0 text-lg font-bold text-slate-800">Choose seats to begin</h3><p className="mt-3 text-sm leading-6 text-slate-500">Select as many green seats as you need. Each seat is securely held while you check out.</p><div className="mt-6 rounded-2xl bg-violet-50 p-4 text-sm text-violet-900">✦ Your selected seats appear here.</div></aside>;
  return <aside className="card panel sticky top-5"><p className="eyebrow">Your reservation</p><h3 className="m-0 text-lg font-bold text-slate-800">{holds.length} seat{holds.length === 1 ? '' : 's'} selected</h3><div className="my-4 flex flex-wrap gap-2">{holds.map(hold => <button className="selected-seat-chip" title="Release this seat" disabled={loading} onClick={async () => { try { await api(`/bookings/hold/${hold.holdId}`, { method: 'DELETE' }); onRelease(hold); } catch (error: any) { setMessage(error.message); } }} key={hold.holdId}>{hold.label} <span>×</span></button>)}</div><div className="rounded-2xl bg-slate-950 p-5 text-white"><div className="flex items-start justify-between gap-4"><div><p className="m-0 text-xs font-bold uppercase tracking-[.14em] text-violet-300">Time remaining</p><p className="mt-2 mb-0 text-4xl font-black tracking-tight">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</p></div><p className="m-0 text-right text-sm font-bold text-white">₹{total.toFixed(2)}<span className="mt-1 block text-xs font-normal text-slate-400">total</span></p></div><p className="mb-0 mt-2 text-xs text-slate-400">Your earliest seat hold sets this checkout deadline.</p></div><button className="btn btn-primary mt-4 w-full" disabled={!seconds || loading} onClick={confirm}>{loading ? 'Confirming…' : `Confirm ${holds.length} seat${holds.length === 1 ? '' : 's'} →`}</button><button className="btn btn-ghost mt-2 w-full" disabled={loading} onClick={releaseAll}>Release all seats</button>{message && <div className="toast">{message}</div>}</aside>;
}
