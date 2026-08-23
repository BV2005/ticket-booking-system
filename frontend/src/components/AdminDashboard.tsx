import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { formatTime12 } from '../utils';

type Venue = { id: string; name: string; address: string | null; created_at: string };
type Event = { id: string; venue_id: string; title: string; type: string; show_date: string; show_time: string };
type LayoutSeat = { id: string; rowLabel: string; seatNumber: number; categoryId: string; category: string };
type RowGroup = { id: string; rowLabel: string; count: string; category: string };

export function AdminDashboard() {
  const [venues, setVenues] = useState<Venue[]>([]);
  const [events, setEvents] = useState<Event[]>([]);
  const [activeVenueId, setActiveVenueId] = useState('');
  const [layout, setLayout] = useState<LayoutSeat[]>([]);
  const [message, setMessage] = useState('');
  const [creating, setCreating] = useState(false);
  const [venue, setVenue] = useState({ name: '', address: '', categories: 'Premium,Standard' });
  const nextRowId = useRef(2);
  const [rowGroups, setRowGroups] = useState<RowGroup[]>([
    { id: '0', rowLabel: 'A', count: '8', category: 'Premium' },
    { id: '1', rowLabel: 'B', count: '8', category: 'Standard' },
  ]);

  const categoryOptions = useMemo(() => venue.categories.split(',').map(name => name.trim()).filter(Boolean), [venue.categories]);

  // Keep each row's category valid as the category list changes, without fighting the user's in-progress typing.
  useEffect(() => {
    setRowGroups(current => current.map(group => categoryOptions.includes(group.category) ? group : { ...group, category: categoryOptions[0] ?? '' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [venue.categories]);

  const generatedSeats = useMemo(() => rowGroups.flatMap(group => {
    const count = Number(group.count);
    const rowLabel = group.rowLabel.trim().toUpperCase();
    if (!rowLabel || !Number.isInteger(count) || count < 1 || !group.category) return [];
    return Array.from({ length: count }, (_, index) => ({ rowLabel, seatNumber: index + 1, category: group.category }));
  }), [rowGroups]);

  const loadDirectory = () => {
    Promise.all([api<Venue[]>('/venues'), api<Event[]>('/events')])
      .then(([venueRows, eventRows]) => { setVenues(venueRows); setEvents(eventRows); })
      .catch(error => setMessage(error.message));
  };
  useEffect(() => { loadDirectory(); }, []);

  async function showLayout(venueId: string) {
    setActiveVenueId(venueId);
    try { setLayout(await api<LayoutSeat[]>(`/venues/${venueId}/layout`)); }
    catch (error: any) { setMessage(error.message); }
  }

  function addRow() {
    const usedLabels = new Set(rowGroups.map(group => group.rowLabel.trim().toUpperCase()));
    let nextLabel = 'A';
    for (let code = 65; code <= 90; code++) { const letter = String.fromCharCode(code); if (!usedLabels.has(letter)) { nextLabel = letter; break; } }
    setRowGroups(current => [...current, { id: String(nextRowId.current++), rowLabel: nextLabel, count: '10', category: categoryOptions[0] ?? '' }]);
  }
  function removeRow(id: string) { setRowGroups(current => current.filter(group => group.id !== id)); }
  function updateRow(id: string, patch: Partial<RowGroup>) { setRowGroups(current => current.map(group => group.id === id ? { ...group, ...patch } : group)); }

  async function createVenue(event: React.FormEvent) {
    event.preventDefault();
    setMessage('');
    const labels = rowGroups.map(group => group.rowLabel.trim().toUpperCase());
    if (!rowGroups.length || rowGroups.some(group => !group.rowLabel.trim() || !group.category)) return setMessage('Every row needs a label and a category.');
    if (new Set(labels).size !== labels.length) return setMessage('Row labels must be unique — combine rows that share a label instead of repeating it.');
    if (!generatedSeats.length) return setMessage('Add at least one row with a seat count of 1 or more.');
    setCreating(true);
    try {
      const result = await api<{ id: string; name: string }>('/venues', {
        method: 'POST',
        body: JSON.stringify({
          name: venue.name,
          address: venue.address,
          categories: categoryOptions,
          seats: generatedSeats,
        }),
      });
      setMessage(`Venue "${result.name}" is ready with ${generatedSeats.length} seats. ID: ${result.id}`);
      setVenue({ ...venue, name: '', address: '' });
      loadDirectory();
    } catch (error: any) { setMessage(error.message); }
    finally { setCreating(false); }
  }

  return <section>
    <section className="hero card">
      <p className="eyebrow !text-violet-200">Administrator workspace</p>
      <h1>Set the stage.</h1>
      <p>Create and manage the venues that organisers use to publish great events.</p>
      <div className="stat-grid">
        <div className="stat-tile"><span className="stat-tile-icon">🏛️</span><div><p className="stat-tile-value m-0">{venues.length}</p><p className="stat-tile-label m-0">Venues configured</p></div></div>
        <div className="stat-tile"><span className="stat-tile-icon">🎬</span><div><p className="stat-tile-value m-0">{events.length}</p><p className="stat-tile-label m-0">Events published</p></div></div>
        <div className="stat-tile"><span className="stat-tile-icon">🛡️</span><div><p className="stat-tile-value m-0">Admin</p><p className="stat-tile-label m-0">Secure access</p></div></div>
      </div>
    </section>
    <div className="section-head"><div><p className="eyebrow">🏗️ Venue management</p><h2>Create a new venue</h2></div></div>
    <div className="grid gap-5 lg:grid-cols-[1.08fr_.92fr]">
      <form className="card panel grid gap-3" onSubmit={createVenue}>
        <div><p className="eyebrow">Physical layout</p><h3 className="m-0 text-lg font-bold">Venue details</h3></div>
        <input required placeholder="Venue name" value={venue.name} onChange={event => setVenue({ ...venue, name: event.target.value })} />
        <input placeholder="Address" value={venue.address} onChange={event => setVenue({ ...venue, address: event.target.value })} />
        <input required placeholder="Categories, comma separated" value={venue.categories} onChange={event => setVenue({ ...venue, categories: event.target.value })} />

        <div className="mt-2 grid gap-2">
          <p className="m-0 text-sm font-bold text-slate-700">Rows</p>
          {rowGroups.map(group => <div className="grid grid-cols-[70px_1fr_1.3fr_32px] items-center gap-2" key={group.id}>
            <input aria-label="Row label" placeholder="Row" maxLength={5} value={group.rowLabel} onChange={event => updateRow(group.id, { rowLabel: event.target.value })} />
            <input aria-label="Seats in this row" type="number" min="1" placeholder="Seats" value={group.count} onChange={event => updateRow(group.id, { count: event.target.value })} />
            <select aria-label="Category" value={group.category} onChange={event => updateRow(group.id, { category: event.target.value })}>
              <option value="" disabled>Choose a category</option>
              {categoryOptions.map(name => <option value={name} key={name}>{name}</option>)}
            </select>
            <button type="button" className="btn btn-ghost !px-0 text-lg" title="Remove row" onClick={() => removeRow(group.id)} disabled={rowGroups.length <= 1}>×</button>
          </div>)}
          <button type="button" className="btn btn-secondary justify-self-start text-sm" onClick={addRow}>+ Add row</button>
          <p className="m-0 text-xs text-slate-500">Each row gets seats numbered 1 through the count you enter, all in the category you pick — no need to list every seat by hand.</p>
          <p className="m-0 text-sm font-medium text-violet-700">{generatedSeats.length} seat{generatedSeats.length === 1 ? '' : 's'} across {rowGroups.length} row{rowGroups.length === 1 ? '' : 's'}</p>
        </div>

        <button className="btn btn-primary justify-self-start mt-2" disabled={creating}>{creating ? 'Creating…' : 'Create venue →'}</button>
      </form>
      <section className="card panel"><p className="eyebrow">📍 Configured venues</p><h3 className="m-0 text-lg font-bold">Venue directory</h3><div className="mt-5 grid gap-3">{venues.map(item => { const venueEvents = events.filter(event => event.venue_id === item.id); return <article className="rounded-2xl border border-slate-100 p-4" key={item.id}><div className="flex items-start justify-between gap-3"><div><b className="text-slate-800">{item.name}</b><p className="mb-0 mt-1 text-sm text-slate-500">{item.address || 'No address added'}</p></div><span className="rounded-full bg-violet-50 px-2.5 py-1 text-xs font-bold text-violet-700">{venueEvents.length} event{venueEvents.length === 1 ? '' : 's'}</span></div>{venueEvents.length > 0 && <div className="mt-3 grid gap-2 border-t border-slate-100 pt-3">{venueEvents.map(event => <div className="flex items-center justify-between gap-2 text-sm" key={event.id}><span className="font-medium text-slate-700">{event.title} <small className="capitalize text-slate-400">· {event.type}</small></span><span className="text-xs text-slate-500">{event.show_date} · {formatTime12(event.show_time)}</span></div>)}</div>}<button type="button" className="btn btn-secondary mt-3 text-sm" onClick={() => showLayout(item.id)}>{activeVenueId === item.id ? 'Layout shown below' : 'View theatre layout'}</button><p className="mb-0 mt-3 font-mono text-[10px] text-slate-400">{item.id}</p></article>; })}{!venues.length && <p className="text-sm text-slate-500">No venues created yet.</p>}</div></section>
    </div>
    {activeVenueId && <section className="card panel mt-5"><p className="eyebrow">🎭 Theatre blueprint</p><h3 className="m-0 text-lg font-bold">Physical seat layout</h3><div className="theatre-shell mt-5"><div className="theatre-screen">SCREEN / STAGE</div><div className="theatre-rows">{Object.entries(layout.reduce<Record<string, LayoutSeat[]>>((all, seat) => { (all[seat.rowLabel] ??= []).push(seat); return all; }, {})).map(([row, seats]) => <div className="theatre-row" key={row}><span className="theatre-row-label">{row}</span><div className="theatre-seats">{seats.map(seat => <span className={`theatre-seat theatre-${seat.category.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`} title={`${seat.category} · ${seat.rowLabel}${seat.seatNumber}`} key={seat.id}>{seat.seatNumber}</span>)}</div></div>)}</div></div><div className="mt-4 flex flex-wrap gap-3 text-xs text-slate-500">{[...new Set(layout.map(seat => seat.category))].map(category => <span key={category}>● {category}</span>)}</div></section>}
    {message && <div className="toast">{message}</div>}
  </section>;
}
