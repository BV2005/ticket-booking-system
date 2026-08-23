import { useEffect, useState } from 'react';
import { io } from 'socket.io-client';
import { api } from '../api';
import { formatTime12, todayDateString } from '../utils';

type Venue = { id: string; name: string; address: string | null };
type LayoutSeat = { categoryId: string; category: string };
type Event = { id: string; title: string; venue_id: string; show_date: string; show_time: string };
type Revenue = { eventId: string; title: string; show_date: string; show_time: string; bookingCount: number; revenue: string; totalSeats: number; seatsBooked: number };

const hourOptions = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0'));
const minuteOptions = ['00', '15', '30', '45'];

function timeParts(value: string) {
  const [h, m] = (value || '19:00').split(':');
  const hour24 = Number(h);
  const period: 'AM' | 'PM' = hour24 >= 12 ? 'PM' : 'AM';
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return { hour: String(hour12).padStart(2, '0'), minute: minuteOptions.includes(m) ? m : '00', period };
}
function to24Hour(hour: string, minute: string, period: 'AM' | 'PM') {
  let h = Number(hour) % 12;
  if (period === 'PM') h += 12;
  return `${String(h).padStart(2, '0')}:${minute}`;
}

export function OrganiserDashboard() {
  const [venues, setVenues] = useState<Venue[]>([]);
  const [events, setEvents] = useState<Event[]>([]);
  const [revenue, setRevenue] = useState<Revenue[]>([]);
  const [categories, setCategories] = useState<{ id: string; name: string }[]>([]);
  const [message, setMessage] = useState('');
  const [event, setEvent] = useState({ venueId: '', title: '', type: 'movie', showDate: '', showTime: '19:00', prices: {} as Record<string, string> });
  const parts = timeParts(event.showTime);
  function setTime(patch: Partial<{ hour: string; minute: string; period: 'AM' | 'PM' }>) {
    const next = { ...parts, ...patch };
    setEvent(current => ({ ...current, showTime: to24Hour(next.hour, next.minute, next.period) }));
  }

  const loadRevenue = () => api<Revenue[]>('/events/mine/revenue').then(setRevenue).catch(error => setMessage(error.message));

  useEffect(() => {
    Promise.all([api<Venue[]>('/venues'), api<Event[]>('/events')]).then(([venueRows, eventRows]) => { setVenues(venueRows); setEvents(eventRows); }).catch(error => setMessage(error.message));
    loadRevenue();
  }, []);

  useEffect(() => {
    if (!events.length) return;
    const socket = io(import.meta.env.VITE_SOCKET_URL ?? 'http://localhost:3000', { transports: ['websocket'] });
    events.forEach(item => socket.emit('join:event', { eventId: item.id }));
    socket.on('booking:update', loadRevenue);
    return () => { socket.disconnect(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [events]);

  async function selectVenue(venueId: string) {
    setEvent({ ...event, venueId, prices: {} });
    setCategories([]);
    if (!venueId) return;
    try {
      const layout = await api<LayoutSeat[]>(`/venues/${venueId}/layout`);
      const unique = [...new Map(layout.map(seat => [seat.categoryId, { id: seat.categoryId, name: seat.category }])).values()];
      setCategories(unique);
    } catch (error: any) { setMessage(error.message); }
  }

  async function createEvent(formEvent: React.FormEvent) {
    formEvent.preventDefault();
    setMessage('');
    if (!event.showDate || Number.isNaN(new Date(`${event.showDate}T${event.showTime}`).getTime()) || new Date(`${event.showDate}T${event.showTime}`).getTime() < Date.now()) {
      return setMessage('Invalid date: pick a show date and time in the future.');
    }
    try {
      const pricing = categories.map(category => ({ categoryId: category.id, price: Number(event.prices[category.id]) }));
      const result = await api<{ id: string; seatCount: number }>('/events', { method: 'POST', body: JSON.stringify({ venueId: event.venueId, title: event.title, type: event.type, showDate: event.showDate, showTime: event.showTime, pricing }) });
      setMessage(`"${event.title}" is published with ${result.seatCount} live seats.`);
      const rows = await api<Event[]>('/events'); setEvents(rows);
      loadRevenue();
    } catch (error: any) { setMessage(error.message); }
  }

  const totalRevenue = revenue.reduce((sum, row) => sum + Number(row.revenue), 0);
  const totalSeatsBooked = revenue.reduce((sum, row) => sum + row.seatsBooked, 0);

  return <section>
    <section className="hero card">
      <p className="eyebrow !text-violet-200">Organiser studio</p><h1>Put on a great show.</h1><p>Choose an admin-created venue, set category pricing, and publish a live event in one place.</p>
      <div className="stat-grid">
        <div className="stat-tile"><span className="stat-tile-icon">🏛️</span><div><p className="stat-tile-value m-0">{venues.length}</p><p className="stat-tile-label m-0">Venues ready</p></div></div>
        <div className="stat-tile"><span className="stat-tile-icon">🎬</span><div><p className="stat-tile-value m-0">{events.length}</p><p className="stat-tile-label m-0">Events listed</p></div></div>
        <div className="stat-tile"><span className="stat-tile-icon">💰</span><div><p className="stat-tile-value m-0">₹{totalRevenue.toFixed(2)}</p><p className="stat-tile-label m-0">Total revenue</p></div></div>
        <div className="stat-tile"><span className="stat-tile-icon">🎟️</span><div><p className="stat-tile-value m-0">{totalSeatsBooked}</p><p className="stat-tile-label m-0">Seats sold</p></div></div>
      </div>
    </section>
    <div className="section-head"><div><p className="eyebrow">📅 Publish an event</p><h2>From venue to ticket sales</h2></div></div>
    <div className="grid gap-5 lg:grid-cols-[1.15fr_.85fr]">
      <form className="card panel grid gap-3" onSubmit={createEvent}>
        <div><p className="eyebrow">Step 1</p><h3 className="m-0 text-lg font-bold">Event details & pricing</h3></div>
        <select required value={event.venueId} onChange={input => selectVenue(input.target.value)}><option value="">Choose a venue</option>{venues.map(venue => <option value={venue.id} key={venue.id}>{venue.name}{venue.address ? ` — ${venue.address}` : ''}</option>)}</select>
        {!venues.length && <p className="m-0 text-sm text-amber-700">No venue exists yet. Ask an administrator to create one first.</p>}
        <input required placeholder="Event title" value={event.title} onChange={input => setEvent({ ...event, title: input.target.value })} />
        <div className="grid grid-cols-2 gap-2"><select value={event.type} onChange={input => setEvent({ ...event, type: input.target.value })}><option value="movie">Movie</option><option value="concert">Concert</option></select><input required type="date" min={todayDateString()} value={event.showDate} onChange={input => setEvent({ ...event, showDate: input.target.value })} /></div>
        <div className="grid grid-cols-[1fr_1fr_1fr] gap-2">
          <select aria-label="Hour" value={parts.hour} onChange={input => setTime({ hour: input.target.value })}>{hourOptions.map(hour => <option value={hour} key={hour}>{hour}</option>)}</select>
          <select aria-label="Minute" value={parts.minute} onChange={input => setTime({ minute: input.target.value })}>{minuteOptions.map(minute => <option value={minute} key={minute}>{minute}</option>)}</select>
          <select aria-label="AM or PM" value={parts.period} onChange={input => setTime({ period: input.target.value as 'AM' | 'PM' })}><option value="AM">AM</option><option value="PM">PM</option></select>
        </div>
        {categories.length > 0 && <div className="rounded-2xl bg-violet-50 p-4"><p className="m-0 text-sm font-bold text-violet-950">Set a price for every category</p><div className="mt-3 grid gap-2">{categories.map(category => <label className="grid grid-cols-[1fr_130px] items-center gap-3 text-sm text-slate-700" key={category.id}><span>{category.name}</span><input required min="0" step="0.01" type="number" placeholder="Price ₹" value={event.prices[category.id] ?? ''} onChange={input => setEvent({ ...event, prices: { ...event.prices, [category.id]: input.target.value } })} /></label>)}</div></div>}
        <button className="btn btn-primary justify-self-start" disabled={!categories.length}>Publish event →</button>
      </form>
      <section className="card panel"><p className="eyebrow">🎫 Your events</p><h3 className="m-0 text-lg font-bold">Published listings</h3><div className="mt-5 grid gap-3">{events.map(item => <article className="rounded-2xl border border-slate-100 p-4" key={item.id}><b>{item.title}</b><p className="mb-0 mt-1 text-sm text-slate-500">{item.show_date} · {formatTime12(item.show_time)}</p></article>)}{!events.length && <p className="text-sm text-slate-500">Your newly published events will appear here.</p>}</div></section>
    </div>
    <section className="card panel mt-5">
      <p className="eyebrow">📈 Revenue snapshot</p><h3 className="m-0 text-lg font-bold">Confirmed booking revenue, per event</h3>
      {revenue.length ? <div className="mt-5 overflow-x-auto">
        <table>
          <thead><tr><th>Event</th><th>Date &amp; time</th><th>Bookings</th><th>Occupancy</th><th>Revenue</th></tr></thead>
          <tbody>{revenue.map(row => {
            const occupancyPct = row.totalSeats ? Math.round((row.seatsBooked / row.totalSeats) * 100) : 0;
            return <tr key={row.eventId}>
              <td className="font-medium">{row.title}</td>
              <td className="text-slate-500">{row.show_date} · {formatTime12(row.show_time)}</td>
              <td><span className="badge badge-neutral">{row.bookingCount}</span></td>
              <td><div className="flex items-center gap-2"><div className="progress-track"><div className="progress-fill" style={{ width: `${occupancyPct}%` }} /></div><span className="text-xs text-slate-500">{occupancyPct}%</span></div></td>
              <td className="font-bold">₹{row.revenue}</td>
            </tr>;
          })}</tbody>
        </table>
      </div> : <p className="mt-3 text-sm text-slate-500">Publish an event to see its revenue here.</p>}
    </section>
    {message && <div className="toast">{message}</div>}
  </section>;
}
