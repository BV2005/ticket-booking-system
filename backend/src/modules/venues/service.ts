import { withTransaction, pool } from '../../db/pool.js';
import { HttpError } from '../../types.js';

type SeatInput = { rowLabel: string; seatNumber: number; category: string };
export async function createVenue(adminId: string, input: { name: string; address?: string; categories: (string | { name: string })[]; seats: SeatInput[] }) {
  if (!input.name?.trim() || !Array.isArray(input.categories) || !Array.isArray(input.seats) || !input.categories.length || !input.seats.length) throw new HttpError(400, 'name, at least one category, and at least one seat are required');
  const categories = input.categories.map(raw => (typeof raw === 'string' ? raw : raw?.name)?.trim()).filter((name): name is string => Boolean(name));
  if (categories.length !== input.categories.length || new Set(categories.map(name => name.toLowerCase())).size !== categories.length) throw new HttpError(400, 'Category names must be present and unique');
  const categoryByKey = new Map(categories.map(name => [name.toLowerCase(), name]));
  const seatKeys = new Set<string>();
  for (const seat of input.seats) {
    const key = `${seat.rowLabel?.trim().toUpperCase()}:${seat.seatNumber}`;
    if (!seat.rowLabel?.trim() || seat.rowLabel.trim().length > 5 || !Number.isInteger(seat.seatNumber) || seat.seatNumber < 1 || !categoryByKey.has(seat.category?.trim().toLowerCase()) || seatKeys.has(key)) throw new HttpError(400, 'Seats need a unique row/number, a positive integer number, and a known category');
    seatKeys.add(key);
  }
  const name = input.name.trim();
  const address = input.address?.trim() || null;
  try {
    return await withTransaction(async client => {
      const clash = await client.query('SELECT 1 FROM venues WHERE lower(name)=lower($1) AND lower(coalesce(address,\'\'))=lower(coalesce($2,\'\'))', [name, address]);
      if (clash.rowCount) throw new HttpError(409, 'A venue with this name and address already exists.');
      const venue = (await client.query('INSERT INTO venues (name, address, created_by) VALUES ($1,$2,$3) RETURNING *', [name, address, adminId])).rows[0];
      const categoryIds = new Map<string, string>();
      for (const catName of categories) {
        const category = (await client.query('INSERT INTO seat_categories (venue_id,name) VALUES ($1,$2) RETURNING id,name', [venue.id, catName])).rows[0];
        categoryIds.set(category.name.toLowerCase(), category.id);
      }
      for (const seat of input.seats) {
        const categoryId = categoryIds.get(seat.category.trim().toLowerCase())!;
        await client.query('INSERT INTO venue_seats (venue_id,category_id,row_label,seat_number) VALUES ($1,$2,$3,$4)', [venue.id, categoryId, seat.rowLabel.trim().toUpperCase(), seat.seatNumber]);
      }
      return { ...venue, categories: [...categoryIds.entries()].map(([catName, id]) => ({ id, name: categories.find(category => category.toLowerCase() === catName)! })), seatCount: input.seats.length };
    });
  } catch (error: any) { if (error.code === '23505') throw new HttpError(409, 'A venue with this name and address already exists.'); throw error; }
}
export async function listVenues() { return (await pool.query('SELECT id,name,address,created_at FROM venues ORDER BY created_at DESC')).rows; }
export async function layout(venueId: string) {
  const rows = await pool.query(`SELECT vs.id,vs.row_label "rowLabel",vs.seat_number "seatNumber",sc.id "categoryId",sc.name "category"
    FROM venue_seats vs JOIN seat_categories sc ON sc.id=vs.category_id WHERE vs.venue_id=$1 ORDER BY vs.row_label,vs.seat_number`, [venueId]);
  if (!rows.rowCount) { const venue = await pool.query('SELECT 1 FROM venues WHERE id=$1', [venueId]); if (!venue.rowCount) throw new HttpError(404, 'Venue not found'); }
  return rows.rows;
}
