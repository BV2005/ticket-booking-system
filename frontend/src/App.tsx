import { useCallback, useEffect, useState } from 'react';
import { io } from 'socket.io-client';
import { api, token } from './api';
import { SeatMap, type HeldSeat } from './components/SeatMap';
import { Checkout } from './components/Checkout';
import { WaitlistJoin } from './components/WaitlistJoin';
import { MyWaitlist } from './components/MyWaitlist';
import { OrganiserDashboard } from './components/OrganiserDashboard';
import { AdminDashboard } from './components/AdminDashboard';
import { BookingHistory } from './components/BookingHistory';
import { formatTime12 } from './utils';

type User = { id: string; name: string; email: string; role: 'customer' | 'organiser' | 'admin' };
type Event = { id: string; title: string; type: string; show_date: string; show_time: string; venue_name: string };
const emptyForm = { name: '', email: '', password: '', role: 'customer' };
const eventDate = (event: Event) => new Date(`${event.show_date}T${event.show_time}`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

function AuthScreen({ onAuthenticated }: { onAuthenticated: (user: User) => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [form, setForm] = useState(emptyForm);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function authenticate() {
    setError('');
    if (!form.email.trim() || !form.password) return setError('Enter your email and password.');
    if (mode === 'register' && !form.name.trim()) return setError('Enter your name to create an account.');
    setLoading(true);
    try {
      const body = mode === 'login' ? { email: form.email, password: form.password } : form;
      const result = await api<{ user: User; token: string }>(`/auth/${mode === 'login' ? 'login' : 'register'}`, { method: 'POST', body: JSON.stringify(body) });
      sessionStorage.setItem('token', result.token);
      sessionStorage.setItem('user', JSON.stringify(result.user));
      setForm(emptyForm);
      onAuthenticated(result.user);
    } catch (requestError: any) { setError(requestError.message); }
    finally { setLoading(false); }
  }

  return <div className="auth"><aside className="auth-art"><div className="brand"><span className="brand-mark">✦</span> seatly</div><h1>Every great night starts with a good seat.</h1><p>Discover events, choose your view, and keep every ticket close at hand.</p><div className="auth-points"><span>✦ Live seat availability</span><span>✦ Secure, timed reservations</span><span>✦ Tickets delivered with a QR code</span></div></aside><main className="auth-form-wrap"><div className="auth-form"><p className="eyebrow">Welcome to seatly</p><h2>{mode === 'login' ? 'Welcome back.' : 'Create your account.'}</h2><p className="muted">{mode === 'login' ? 'Sign in with the email and password you registered with.' : 'Already have a ticket account? Sign in instead.'}</p><form className="form-stack" onSubmit={event => { event.preventDefault(); authenticate(); }}>{mode === 'register' && <input autoComplete="name" placeholder="Your name" value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} />}<input autoComplete="email" type="email" placeholder="Email address" value={form.email} onChange={event => setForm({ ...form, email: event.target.value })} /><input autoComplete={mode === 'login' ? 'current-password' : 'new-password'} type="password" placeholder="Password" value={form.password} onChange={event => setForm({ ...form, password: event.target.value })} />{mode === 'register' && <select value={form.role} onChange={event => setForm({ ...form, role: event.target.value })}><option value="customer">Customer</option><option value="organiser">Organiser</option></select>}<button className="btn btn-primary w-full" type="submit" disabled={loading}>{loading ? 'Please wait…' : mode === 'login' ? 'Sign in →' : 'Create account →'}</button><button className="btn btn-ghost w-full" type="button" disabled={loading} onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setForm(emptyForm); setError(''); }}>{mode === 'login' ? 'New here? Create an account' : 'Already have an account? Sign in'}</button></form>{error && <div className="toast">{error}</div>}</div></main></div>;
}

export function App() {
  const [user, setUser] = useState<User | null>(() => JSON.parse(sessionStorage.getItem('user') ?? 'null'));
  const [checkingSession, setCheckingSession] = useState(() => Boolean(token()));
  const [events, setEvents] = useState<Event[]>([]);
  const [selected, setSelected] = useState<Event | null>(null);
  const [holds, setHolds] = useState<HeldSeat[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!token()) { setCheckingSession(false); return; }
    api<{ user: User }>('/auth/me')
      .then(result => { sessionStorage.setItem('user', JSON.stringify(result.user)); setUser(result.user); })
      .catch(() => { sessionStorage.removeItem('token'); sessionStorage.removeItem('user'); setUser(null); })
      .finally(() => setCheckingSession(false));
  }, []);

  useEffect(() => { if (token() && user?.role === 'customer') api<Event[]>('/events').then(setEvents).catch(requestError => setError(requestError.message)); }, [user]);

  const refreshHolds = useCallback(() => {
    if (!token() || user?.role !== 'customer') return;
    api<HeldSeat[]>('/bookings/holds')
      .then(async activeHolds => {
        setHolds(activeHolds);
        if (activeHolds.length) { try { setSelected(await api<Event>(`/events/${activeHolds[0].eventId}`)); } catch { /* event no longer available */ } }
      })
      .catch(() => {});
  }, [user]);

  useEffect(() => { refreshHolds(); }, [refreshHolds]);

  useEffect(() => {
    if (!token() || user?.role !== 'customer') return;
    const socket = io(import.meta.env.VITE_SOCKET_URL ?? 'http://localhost:3000', { transports: ['websocket'] });
    socket.emit('join:customer', { customerId: user.id });
    socket.on('waitlist:update', refreshHolds);
    return () => { socket.disconnect(); };
  }, [user, refreshHolds]);

  const currentHolds = selected ? holds.filter(hold => hold.eventId === selected.id) : [];

  function addHold(hold: HeldSeat) { setHolds(current => [...current, hold]); }
  function removeHold(hold: HeldSeat) { setHolds(current => current.filter(item => item.holdId !== hold.holdId)); }
  async function releaseAll(list: HeldSeat[]) {
    await Promise.allSettled(list.map(hold => api(`/bookings/hold/${hold.holdId}`, { method: 'DELETE' })));
    setHolds(current => current.filter(item => !list.some(released => released.holdId === item.holdId)));
  }

  function chooseEvent(event: Event) {
    setSelected(event);
  }

  async function closeMap() {
    if (currentHolds.length) await releaseAll(currentHolds);
    setSelected(null);
  }

  async function logout() {
    if (holds.length) await releaseAll(holds);
    sessionStorage.clear();
    window.location.reload();
  }

  if (checkingSession) return <div className="shell"><main className="page"><div className="card empty">Checking your session…</div></main></div>;
  if (!user) return <AuthScreen onAuthenticated={setUser} />;
  return <div className="shell"><main className="page">
    <header className="topbar"><div className="brand"><span className="brand-mark">✦</span> seatly</div><div className="user-chip"><span className="avatar">{user.name.slice(0, 2).toUpperCase()}</span><span>{user.name}<small className="block capitalize text-slate-400">{user.role}</small></span><button className="btn btn-ghost" onClick={logout}>Log out</button></div></header>
    {user.role === 'admin' ? <AdminDashboard /> : user.role === 'organiser' ? <OrganiserDashboard /> : <>
      <section className="hero card"><p className="eyebrow !text-violet-200">Find your next experience</p><h1>Make a night of it.</h1><p>Browse what's on, pick the perfect view, and reserve your seat in a few unhurried moments.</p><div className="hero-stats"><span><strong>{events.length}</strong>events to explore</span><span><strong>Live</strong>seat availability</span><span><strong>Instant</strong>QR delivery</span></div></section>
      <section>
        <div className="section-head"><div><p className="eyebrow">Now showing</p><h2>Choose an event</h2></div><span className="muted text-sm">{events.length} available</span></div>
        {error && <div className="toast">{error}</div>}
        <div className="event-grid">{events.map(event => <button key={event.id} className={`event-card ${selected?.id === event.id ? 'selected' : ''}`} onClick={() => chooseEvent(event)}><span className="event-pill">{event.type}</span><h3>{event.title}</h3><p>{event.venue_name}</p><p className="mt-2 font-medium text-slate-500">{eventDate(event)} · {formatTime12(event.show_time)}</p><span className="arrow">→</span></button>)}</div>
        {!events.length && <div className="card empty">No events are available yet. Check back soon.</div>}
      </section>
      {selected && <section className="booking-layout mt-8">
        <div>
          <div className="section-head !mt-0"><div><p className="eyebrow">Select your seats</p><h2>{selected.title}</h2></div><button className="btn btn-ghost" onClick={closeMap}>Close map</button></div>
          <SeatMap eventId={selected.id} heldSeats={currentHolds} onHeld={addHold} onRelease={removeHold} />
          <WaitlistJoin eventId={selected.id} />
        </div>
        <Checkout holds={currentHolds} onDone={() => setHolds(current => current.filter(hold => hold.eventId !== selected.id))} onRelease={removeHold} />
      </section>}
      <section className="mt-8">
        <div className="section-head"><div><p className="eyebrow">Your account</p><h2>Ticket wallet</h2></div></div>
        <div className="grid gap-5 lg:grid-cols-2">
          <div><p className="eyebrow">Confirmed bookings</p><BookingHistory customerId={user.id} /></div>
          <div><p className="eyebrow">Waitlist</p><MyWaitlist customerId={user.id} /></div>
        </div>
      </section>
    </>}
  </main></div>;
}
