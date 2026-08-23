import { useEffect, useState } from 'react';
import { io } from 'socket.io-client';
import { api } from '../api';
import { formatTime12 } from '../utils';

type Booking = { id: string; event_id: string; event_title: string; show_date: string; show_time: string; booking_reference: string; status: string; total_amount: string; created_at: string; seats: { rowLabel: string; seatNumber: number }[] };

export function BookingHistory({ customerId }: { customerId: string }) {
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [error, setError] = useState('');
  const load = () => api<Booking[]>('/bookings/me').then(setBookings).catch(e => setError(e.message));
  useEffect(() => {
    load();
    const socket = io(import.meta.env.VITE_SOCKET_URL ?? 'http://localhost:3000', { transports: ['websocket'] });
    socket.emit('join:customer', { customerId });
    socket.on('booking:update', load);
    return () => { socket.disconnect(); };
  }, [customerId]);
  async function cancel(id: string) { try { await api(`/bookings/${id}/cancel`, { method: 'POST' }); load(); } catch (e: any) { setError(e.message); } }

  // One unified wallet across every event, not split up — a single table sorted by show date.
  const sorted = [...bookings].sort((a, b) => `${a.show_date}${a.show_time}`.localeCompare(`${b.show_date}${b.show_time}`));

  return <div className="card panel">
    {error && <div className="toast">{error}</div>}
    {sorted.length ? <div className="overflow-x-auto">
      <table>
        <thead><tr><th>Event</th><th>Date &amp; time</th><th>Reference</th><th>Seats</th><th>Amount</th><th>Status</th><th></th></tr></thead>
        <tbody>{sorted.map(b => <tr key={b.id}>
          <td className="font-medium">{b.event_title}</td>
          <td className="text-slate-500">{b.show_date} · {formatTime12(b.show_time)}</td>
          <td className="font-mono text-xs">{b.booking_reference}</td>
          <td>{b.seats.map(s => `${s.rowLabel}${s.seatNumber}`).join(', ') || '—'}</td>
          <td>₹{b.total_amount}</td>
          <td><span className={`badge ${b.status === 'confirmed' ? 'badge-success' : 'badge-neutral'} capitalize`}>{b.status}</span></td>
          <td>{b.status === 'confirmed' && <button className="btn btn-danger text-xs" onClick={() => cancel(b.id)}>Cancel</button>}</td>
        </tr>)}</tbody>
      </table>
    </div> : <p className="py-4 text-sm text-slate-500">Your confirmed tickets will appear here.</p>}
  </div>;
}
