import { useEffect, useMemo, useState } from 'react';
import { io } from 'socket.io-client';
import { api } from '../api';

export type Seat = { showSeatId: string; status: 'available' | 'held' | 'booked'; rowLabel: string; seatNumber: number; category: string; categoryId: string; price: string };
export type HeldSeat = { holdId: string; expiresAt: string; showSeatId: string; eventId: string; label: string; price: number };

export function SeatMap({ eventId, heldSeats, onHeld, onRelease }: { eventId: string; heldSeats: HeldSeat[]; onHeld: (hold: HeldSeat) => void; onRelease: (hold: HeldSeat) => void }) {
  const [seats, setSeats] = useState<Seat[]>([]);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState<string>();
  const heldByMe = useMemo(() => new Map(heldSeats.map(hold => [hold.showSeatId, hold])), [heldSeats]);
  const rows = useMemo(() => Object.entries(seats.reduce<Record<string, Seat[]>>((all, seat) => { (all[seat.rowLabel] ??= []).push(seat); return all; }, {})), [seats]);

  useEffect(() => {
    let mounted = true;
    api<Seat[]>(`/seats/event/${eventId}`).then(result => mounted && setSeats(result)).catch(requestError => mounted && setError(requestError.message));
    const socket = io(import.meta.env.VITE_SOCKET_URL ?? 'http://localhost:3000', { transports: ['websocket'] });
    socket.emit('join:event', { eventId });
    socket.on('seat:update', (update: { showSeatId: string; status: Seat['status'] }) => setSeats(old => old.map(seat => seat.showSeatId === update.showSeatId ? { ...seat, status: update.status } : seat)));
    return () => { mounted = false; socket.disconnect(); };
  }, [eventId]);

  async function choose(seat: Seat) {
    setError('');
    const currentHold = heldByMe.get(seat.showSeatId);
    if (currentHold) {
      setBusyId(seat.showSeatId);
      try { await api(`/bookings/hold/${currentHold.holdId}`, { method: 'DELETE' }); onRelease(currentHold); }
      catch (requestError: any) { setError(requestError.message); }
      finally { setBusyId(undefined); }
      return;
    }
    if (seat.status !== 'available' || busyId) return;
    setBusyId(seat.showSeatId);
    try {
      const result = await api<{ holdId: string; expiresAt: string }>('/bookings/hold', { method: 'POST', body: JSON.stringify({ showSeatId: seat.showSeatId }) });
      onHeld({ ...result, showSeatId: seat.showSeatId, eventId, label: `${seat.rowLabel}${seat.seatNumber}`, price: Number(seat.price) });
      setSeats(old => old.map(item => item.showSeatId === seat.showSeatId ? { ...item, status: 'held' } : item));
    } catch (requestError: any) { setError(requestError.message); }
    finally { setBusyId(undefined); }
  }

  return <div className="card panel">
    <div className="flex flex-wrap items-center justify-between gap-3"><div><p className="eyebrow">Live theatre layout</p><h3 className="m-0 text-lg font-bold text-slate-800">Choose one or more seats</h3></div><div className="seat-legend"><span><i className="seat-dot available" />Available</span><span><i className="seat-dot selected" />Your selection</span><span><i className="seat-dot held" />Held</span><span><i className="seat-dot booked" />Booked</span></div></div>
    {error && <div className="toast">{error}</div>}
    <div className="booking-theatre mt-6"><div className="booking-screen">SCREEN / STAGE</div><div className="booking-rows">{rows.map(([row, rowSeats]) => <div className="booking-row" key={row}><span className="booking-row-label">{row}</span><div className="booking-seat-list">{rowSeats.map(seat => { const mine = heldByMe.has(seat.showSeatId); const kind = mine ? 'selected' : seat.status; return <button title={`${seat.category} · ₹${seat.price}`} aria-label={`${seat.rowLabel}${seat.seatNumber}, ${seat.category}, ${kind}`} key={seat.showSeatId} disabled={Boolean(busyId) || (!mine && seat.status !== 'available')} onClick={() => choose(seat)} className={`booking-seat booking-seat-${kind}`}>{busyId === seat.showSeatId ? '…' : seat.seatNumber}</button>; })}</div><span className="booking-row-label">{row}</span></div>)}</div></div>
    <p className="mt-6 mb-0 text-sm text-slate-500">Tap green seats to reserve them. Tap your purple seats again to release them.</p>
  </div>;
}
