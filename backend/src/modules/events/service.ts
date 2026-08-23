import { pool, withTransaction } from '../../db/pool.js';
import { HttpError } from '../../types.js';

type Price = { categoryId: string; price: number };
export async function createEvent(organiserId: string, input: { venueId: string; title: string; type: 'movie'|'concert'; description?: string; showDate: string; showTime: string; pricing: Price[] }) {
  if (!input.venueId || !input.title?.trim() || !['movie','concert'].includes(input.type) || !/^\d{4}-\d{2}-\d{2}$/.test(input.showDate ?? '') || !/^\d{2}:\d{2}(:\d{2})?$/.test(input.showTime ?? '') || !Array.isArray(input.pricing) || !input.pricing.length) throw new HttpError(400, 'venueId, title, type, valid showDate/showTime, and pricing are required');
  const showDateTime = new Date(`${input.showDate}T${input.showTime}`);
  if (Number.isNaN(showDateTime.getTime()) || showDateTime.getTime() < Date.now()) throw new HttpError(400, 'Invalid date: the show date and time must be in the future.');
  if (new Set(input.pricing.map(item => item.categoryId)).size !== input.pricing.length || input.pricing.some(item => !item.categoryId || !Number.isFinite(Number(item.price)) || Number(item.price) < 0)) throw new HttpError(400, 'Each category needs one non-negative price');
  try {
    return await withTransaction(async client => {
      const venue = await client.query('SELECT id FROM venues WHERE id=$1 FOR KEY SHARE', [input.venueId]); if (!venue.rowCount) throw new HttpError(404,'Venue not found');
      const venueCategories = await client.query<{ id: string }>('SELECT id FROM seat_categories WHERE venue_id=$1 ORDER BY name', [input.venueId]);
      const requestedCategories = new Set(input.pricing.map(item => item.categoryId));
      if (venueCategories.rows.length !== requestedCategories.size || venueCategories.rows.some(category => !requestedCategories.has(category.id))) throw new HttpError(400, 'Pricing must include every category in this venue exactly once');
      const clash = await client.query('SELECT 1 FROM events WHERE venue_id=$1 AND show_date=$2 AND show_time=$3', [input.venueId, input.showDate, input.showTime]);
      if (clash.rowCount) throw new HttpError(409, 'This venue already has an event scheduled at that date and time.');
      const event = (await client.query(`INSERT INTO events (organiser_id,venue_id,title,type,description,show_date,show_time)
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [organiserId,input.venueId,input.title.trim(),input.type,input.description?.trim()||null,input.showDate,input.showTime])).rows[0];
      for (const price of input.pricing) {
        await client.query('INSERT INTO event_category_pricing (event_id,category_id,price) VALUES ($1,$2,$3)', [event.id,price.categoryId,price.price]);
      }
      const materialized = await client.query(`INSERT INTO show_seats (event_id,venue_seat_id,category_id)
        SELECT $1,id,category_id FROM venue_seats WHERE venue_id=$2`, [event.id,input.venueId]);
      return { ...event, seatCount: materialized.rowCount };
    });
  } catch (error: any) { if (error.code === '23505') throw new HttpError(409, 'This venue already has an event scheduled at that date and time.'); throw error; }
}
export async function listEvents(filters: { type?: string; date?: string; search?: string }) {
  const values: string[]=[]; const where: string[]=[];
  if(filters.type) { values.push(filters.type); where.push(`e.type=$${values.length}`); }
  if(filters.date) { values.push(filters.date); where.push(`e.show_date=$${values.length}`); }
  if(filters.search) { values.push(`%${filters.search}%`); where.push(`e.title ILIKE $${values.length}`); }
  return (await pool.query(`SELECT e.*,v.name venue_name FROM events e JOIN venues v ON v.id=e.venue_id ${where.length?'WHERE '+where.join(' AND '):''} ORDER BY e.show_date,e.show_time`,values)).rows;
}
export async function eventDetail(id: string) {
  const event = await pool.query('SELECT e.*,v.name venue_name,v.address FROM events e JOIN venues v ON v.id=e.venue_id WHERE e.id=$1',[id]); if(!event.rowCount) throw new HttpError(404,'Event not found');
  const pricing=await pool.query('SELECT ecp.category_id "categoryId",sc.name category,ecp.price FROM event_category_pricing ecp JOIN seat_categories sc ON sc.id=ecp.category_id WHERE ecp.event_id=$1',[id]);
  return {...event.rows[0],pricing:pricing.rows};
}
export async function summary(eventId: string, organiserId: string) {
  const event=await pool.query('SELECT id FROM events WHERE id=$1 AND organiser_id=$2',[eventId,organiserId]); if(!event.rowCount) throw new HttpError(404,'Event not found');
  return (await pool.query(`SELECT count(*)::int "bookingCount",coalesce(sum(total_amount),0) revenue FROM bookings WHERE event_id=$1 AND status='confirmed'`,[eventId])).rows[0];
}
export async function organiserRevenue(organiserId: string) {
  return (await pool.query(`SELECT e.id "eventId",e.title,e.show_date,e.show_time,
      count(b.*) FILTER (WHERE b.status='confirmed')::int "bookingCount",
      coalesce(sum(b.total_amount) FILTER (WHERE b.status='confirmed'),0) revenue,
      (SELECT count(*)::int FROM show_seats ss WHERE ss.event_id=e.id) "totalSeats",
      (SELECT count(*)::int FROM booking_seats bs JOIN bookings b2 ON b2.id=bs.booking_id WHERE b2.event_id=e.id AND b2.status='confirmed') "seatsBooked"
    FROM events e LEFT JOIN bookings b ON b.event_id=e.id
    WHERE e.organiser_id=$1 GROUP BY e.id ORDER BY e.show_date,e.show_time`,[organiserId])).rows;
}
