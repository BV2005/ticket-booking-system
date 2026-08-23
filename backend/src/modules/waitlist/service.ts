import { pool, withTransaction } from '../../db/pool.js';
import { jobsQueue, offerTtl, redis } from '../../config/redis.js';
import { broadcastSeatUpdate, broadcastWaitlistUpdate } from '../../websocket/index.js';
import { HttpError } from '../../types.js';
import { releaseHold } from '../bookings/service.js';

export async function joinWaitlist(customerId:string,input:{eventId:string;categoryId:string;seatsRequested?:number}) {
  if(!input.eventId||!input.categoryId) throw new HttpError(400,'eventId and categoryId are required');
  const seatsRequested=Number(input.seatsRequested ?? 1);
  if(!Number.isInteger(seatsRequested)||seatsRequested<1||seatsRequested>10) throw new HttpError(400,'seatsRequested must be a whole number between 1 and 10');
  const counts=await pool.query<{total:number;started:boolean}>(
    `SELECT count(ss.*)::int total, bool_or((e.show_date + e.show_time)<=now()) started
     FROM show_seats ss JOIN events e ON e.id=ss.event_id WHERE ss.event_id=$1 AND ss.category_id=$2`,[input.eventId,input.categoryId]);
  const row=counts.rows[0];
  if(!row || row.total===0) throw new HttpError(400,'Invalid event or category');
  if(row.started) throw new HttpError(409,'This event has already started; the waitlist is closed.');
  if(seatsRequested>row.total) throw new HttpError(400,`This category only has ${row.total} seats in total.`);
  // Joining is allowed even when the category isn't sold out — a customer may want more seats
  // together (e.g. a family wanting adjoining seats) than are currently free.
  let entry;
  try { entry=(await pool.query(`INSERT INTO waitlist_entries (event_id,category_id,customer_id,seats_requested) VALUES ($1,$2,$3,$4) RETURNING *`,[input.eventId,input.categoryId,customerId,seatsRequested])).rows[0]; }
  catch(e:any) { if(e.code==='23505') throw new HttpError(409,'Already on this waitlist'); throw e; }
  await broadcastWaitlistUpdate(customerId,input.eventId);
  // In case there's already enough availability to satisfy this request right now, try an
  // immediate match instead of waiting for some future seat-release event to trigger one.
  await jobsQueue.add('try-assign-waitlist',{eventId:input.eventId,categoryId:input.categoryId});
  return entry;
}
export async function myWaitlist(customerId:string) { return (await pool.query(`SELECT w.*,e.title,sc.name category FROM waitlist_entries w JOIN events e ON e.id=w.event_id JOIN seat_categories sc ON sc.id=w.category_id WHERE w.customer_id=$1 ORDER BY w.queue_position`,[customerId])).rows; }

// Called whenever a category's available-seat pool may have changed (a cancellation, an
// expired/declined match, or a single released hold). Repeatedly matches the FCFS-earliest
// waiting entry whose requested seat count fits what's *currently* available — not only an exact
// match, so a bigger release than one party needs still gets used — and keeps going against the
// remaining pool until either it's exhausted or the next entry in line wants more than is left.
// A match becomes real seat_holds (using the offer TTL), so it shows up like any other held seat
// in the customer's reservation panel.
export async function tryAssignWaitlist(eventId:string,categoryId:string,excludeEntryId?:string) {
  const event=await pool.query<{started:boolean}>('SELECT (show_date + show_time)<=now() started FROM events WHERE id=$1',[eventId]);
  if(!event.rowCount || event.rows[0].started) return false;
  let matchedAny=false;
  while (true) {
    const assigned=await withTransaction(async client=>{
      const availableSeats=await client.query<{id:string}>(`SELECT id FROM show_seats WHERE event_id=$1 AND category_id=$2 AND status='available' FOR UPDATE SKIP LOCKED LIMIT 10`,[eventId,categoryId]);
      if(!availableSeats.rowCount) return undefined;
      // excludeEntryId keeps a customer who just declined/released this exact waitlist match from
      // being instantly re-offered the very seats they just gave up (they're often still the only
      // or front-most waiting entry) — it only applies to this one triggering release, not future ones.
      const nextEntry=await client.query<{id:string;customer_id:string;seats_requested:number}>(`SELECT id,customer_id,seats_requested FROM waitlist_entries WHERE event_id=$1 AND category_id=$2 AND status='waiting' AND seats_requested<=$3 AND ($4::uuid IS NULL OR id<>$4) ORDER BY queue_position ASC LIMIT 1 FOR UPDATE SKIP LOCKED`,[eventId,categoryId,availableSeats.rowCount,excludeEntryId ?? null]);
      if(!nextEntry.rowCount) return undefined;
      const entry=nextEntry.rows[0];
      const flipped=await client.query('UPDATE waitlist_entries SET status=\'offered\' WHERE id=$1 AND status=\'waiting\' RETURNING id',[entry.id]);
      if(!flipped.rowCount) return undefined;
      const seatIds=availableSeats.rows.slice(0,entry.seats_requested).map(s=>s.id);
      await client.query('UPDATE show_seats SET status=\'held\' WHERE id=ANY($1::uuid[])',[seatIds]);
      await client.query(`INSERT INTO seat_holds (show_seat_id,customer_id,expires_at,waitlist_entry_id)
        SELECT seat_id,$2,now()+($3 * interval '1 second'),$4 FROM unnest($1::uuid[]) AS seat_id`,[seatIds,entry.customer_id,offerTtl,entry.id]);
      return { entryId:entry.id, customerId:entry.customer_id, seatIds };
    });
    if(!assigned) break;
    matchedAny=true;
    for(const seatId of assigned.seatIds) await redis.set(`hold:${seatId}`,assigned.customerId,'EX',offerTtl);
    await Promise.all(assigned.seatIds.map(seatId=>broadcastSeatUpdate(eventId,seatId,'held')));
    await broadcastWaitlistUpdate(assigned.customerId,eventId);
    await jobsQueue.add('send-waitlist-offer',{entryId:assigned.entryId});
  }
  return matchedAny;
}

export async function leaveWaitlist(customerId:string,entryId:string) {
  const row=await pool.query<{status:string;event_id:string}>('SELECT status,event_id FROM waitlist_entries WHERE id=$1 AND customer_id=$2',[entryId,customerId]);
  if(!row.rowCount) throw new HttpError(404,'Waitlist entry not found');
  const { status, event_id:eventId } = row.rows[0];
  if(status==='converted'||status==='expired'||status==='cancelled') throw new HttpError(409,'Waitlist entry is no longer active');
  if(status==='offered') {
    const holds=await pool.query<{id:string}>('SELECT id FROM seat_holds WHERE waitlist_entry_id=$1 AND released=false',[entryId]);
    for(const hold of holds.rows) await releaseHold(hold.id);
    return {cancelled:true};
  }
  const updated=await pool.query('UPDATE waitlist_entries SET status=\'cancelled\' WHERE id=$1 AND status=\'waiting\'',[entryId]);
  if(updated.rowCount) await broadcastWaitlistUpdate(customerId,eventId);
  return {cancelled:true};
}

// Once a show has started, waiting for a seat in it no longer makes sense — sweep it out of the
// active waitlist for good. A 'waiting' entry just expires; an 'offered' entry has real held
// seats, released with `terminal: true` so it expires outright instead of requeuing (requeuing
// for a show that already started would be pointless — there's no future match coming).
export async function expireStaleWaitlistEntries() {
  const stale=await pool.query<{id:string;status:string;customer_id:string;event_id:string}>(
    `SELECT w.id,w.status,w.customer_id,w.event_id FROM waitlist_entries w JOIN events e ON e.id=w.event_id
     WHERE w.status IN ('waiting','offered') AND (e.show_date + e.show_time)<=now()`);
  for(const entry of stale.rows) {
    if(entry.status==='waiting') {
      const updated=await pool.query('UPDATE waitlist_entries SET status=\'expired\' WHERE id=$1 AND status=\'waiting\'',[entry.id]);
      if(updated.rowCount) await broadcastWaitlistUpdate(entry.customer_id,entry.event_id);
    } else {
      const holds=await pool.query<{id:string}>('SELECT id FROM seat_holds WHERE waitlist_entry_id=$1 AND released=false',[entry.id]);
      for(const hold of holds.rows) await releaseHold(hold.id, undefined, { terminal: true });
    }
  }
  return stale.rowCount ?? 0;
}
