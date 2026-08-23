import { randomBytes } from 'node:crypto';
import { pool, withTransaction } from '../../db/pool.js';
import { holdTtl, jobsQueue, redis } from '../../config/redis.js';
import { broadcastBookingUpdate, broadcastSeatUpdate, broadcastWaitlistUpdate } from '../../websocket/index.js';
import { HttpError } from '../../types.js';

type SeatChange={eventId:string;showSeatId:string;status:string};
const addSeatBroadcasts=(changes:SeatChange[])=>Promise.all(changes.map(x=>broadcastSeatUpdate(x.eventId,x.showSeatId,x.status)));
export async function holdSeat(customerId:string, showSeatId:string) {
  if(!showSeatId) throw new HttpError(400,'showSeatId is required');
  const lock=await redis.set(`hold:${showSeatId}`,customerId,'EX',holdTtl,'NX');
  if(lock!=='OK') throw new HttpError(409,'Seat is unavailable');
  try {
    const held=await withTransaction(async client=>{
      const seat=await client.query<{id:string;event_id:string;status:string}>('SELECT id,event_id,status FROM show_seats WHERE id=$1 FOR UPDATE',[showSeatId]);
      if(!seat.rowCount) throw new HttpError(404,'Seat not found');
      if(seat.rows[0].status!=='available') throw new HttpError(409,'Seat is unavailable');
      await client.query("UPDATE show_seats SET status='held' WHERE id=$1",[showSeatId]);
      const hold=await client.query(`INSERT INTO seat_holds (show_seat_id,customer_id,expires_at) VALUES ($1,$2,now()+($3 * interval '1 second')) RETURNING id,expires_at`,[showSeatId,customerId,holdTtl]);
      return {...hold.rows[0],eventId:seat.rows[0].event_id};
    });
    await broadcastSeatUpdate(held.eventId,showSeatId,'held'); return { holdId:held.id,expiresAt:held.expires_at };
  } catch(error:any) { await redis.del(`hold:${showSeatId}`); if(error.code==='23505') throw new HttpError(409,'Seat is unavailable'); throw error; }
}
export async function releaseHold(holdId:string, customerId?:string, opts?:{terminal?:boolean}) {
  const released=await withTransaction(async client=>{
    const params=customerId?[holdId,customerId]:[holdId];
    const hold=await client.query<{show_seat_id:string;event_id:string;category_id:string;customer_id:string;waitlist_entry_id:string|null;expires_at:string}>(`SELECT h.show_seat_id,ss.event_id,ss.category_id,h.customer_id,h.waitlist_entry_id,h.expires_at FROM seat_holds h JOIN show_seats ss ON ss.id=h.show_seat_id WHERE h.id=$1 ${customerId?'AND h.customer_id=$2':''} FOR UPDATE`,params);
    if(!hold.rowCount) { if(customerId) throw new HttpError(404,'Hold not found'); return undefined; }
    const row=hold.rows[0]; const updated=await client.query('UPDATE seat_holds SET released=true WHERE id=$1 AND released=false RETURNING id',[holdId]);
    if(!updated.rowCount) return undefined;
    await client.query("UPDATE show_seats SET status='available' WHERE id=$1 AND status='held'",[row.show_seat_id]);
    let waitlistOutcome: {entryId:string;customerId:string;seatsRequested:number;requeued:boolean} | undefined;
    if (row.waitlist_entry_id) {
      // A multi-seat waitlist match is no longer all-or-nothing: the customer can release one seat
      // from the offer (to pick a different one themselves) while keeping the rest. The entry only
      // goes back into the queue once every seat from this offer has been given up. Lock the parent
      // entry first (not the sibling hold rows) so two concurrent per-seat releases from the same
      // offer serialize cleanly instead of deadlocking against each other.
      await client.query('SELECT 1 FROM waitlist_entries WHERE id=$1 FOR UPDATE',[row.waitlist_entry_id]);
      const remaining = await client.query('SELECT 1 FROM seat_holds WHERE waitlist_entry_id=$1 AND released=false',[row.waitlist_entry_id]);
      if (!remaining.rowCount) {
        // Not accepting the last seat of an offer (declining, or letting it time out) sends the
        // customer back to the *end* of the queue rather than dropping them — they get another shot
        // at a future match. The one exception is when the show has already started (see
        // expireStaleWaitlistEntries), which passes `terminal: true` since there's no future match
        // worth waiting for anymore.
        const flipped = opts?.terminal
          ? await client.query<{seats_requested:number}>(`UPDATE waitlist_entries SET status='expired' WHERE id=$1 AND status='offered' RETURNING seats_requested`,[row.waitlist_entry_id])
          : await client.query<{seats_requested:number}>(`UPDATE waitlist_entries SET status='waiting', queue_position=nextval(pg_get_serial_sequence('waitlist_entries','queue_position')) WHERE id=$1 AND status='offered' RETURNING seats_requested`,[row.waitlist_entry_id]);
        if (flipped.rowCount) waitlistOutcome = { entryId: row.waitlist_entry_id, customerId: row.customer_id, seatsRequested: flipped.rows[0].seats_requested, requeued: !opts?.terminal };
      }
    }
    return {eventId:row.event_id,showSeatId:row.show_seat_id,categoryId:row.category_id,waitlistEntryId:row.waitlist_entry_id,waitlistOutcome};
  });
  if(released) {
    await redis.del(`hold:${released.showSeatId}`);
    await broadcastSeatUpdate(released.eventId,released.showSeatId,'available');
    // A seat came back to 'available' — reconcile the whole category against the current
    // waitlist queue, regardless of why this particular hold was released. If this hold itself
    // came from a waitlist match, exclude that entry so declining/swapping seats doesn't just
    // instantly hand the same seats right back to the same customer.
    await jobsQueue.add('try-assign-waitlist', { eventId: released.eventId, categoryId: released.categoryId, excludeEntryId: released.waitlistEntryId ?? undefined });
    if (released.waitlistOutcome) {
      // The last seat from this offer was just given up, so the entry itself moved back into the
      // queue (or expired) — let the customer's other tabs/views know.
      await broadcastWaitlistUpdate(released.waitlistOutcome.customerId, released.eventId);
    }
  }
  return released;
}
export async function myActiveHolds(customerId:string) {
  const rows=await pool.query(`SELECT h.id "holdId",h.expires_at "expiresAt",h.show_seat_id "showSeatId",ss.event_id "eventId",
    vs.row_label "rowLabel",vs.seat_number "seatNumber",ecp.price
    FROM seat_holds h JOIN show_seats ss ON ss.id=h.show_seat_id JOIN venue_seats vs ON vs.id=ss.venue_seat_id
    JOIN event_category_pricing ecp ON ecp.event_id=ss.event_id AND ecp.category_id=ss.category_id
    WHERE h.customer_id=$1 AND h.released=false AND h.expires_at>now() ORDER BY h.expires_at`,[customerId]);
  return rows.rows.map(row=>({holdId:row.holdId,expiresAt:row.expiresAt,showSeatId:row.showSeatId,eventId:row.eventId,label:`${row.rowLabel}${row.seatNumber}`,price:Number(row.price)}));
}
export async function releaseExpiredHolds() {
  const expired=await pool.query('SELECT id FROM seat_holds WHERE released=false AND expires_at < now()');
  for(const hold of expired.rows) await releaseHold(hold.id);
  return expired.rowCount ?? 0;
}
export async function confirmHolds(customerId:string, holdIds:string[]) {
  if(!Array.isArray(holdIds)||!holdIds.length) throw new HttpError(400,'holdIds is required');
  let result: {booking:any;holds:{id:string;show_seat_id:string;event_id:string;price:string}[];waitlistEntryIds:string[]};
  try { result=await withTransaction(async client=>{
    const holds=await client.query<{id:string;show_seat_id:string;event_id:string;price:string;waitlist_entry_id:string|null}>(`SELECT h.id,h.show_seat_id,ss.event_id,ecp.price,h.waitlist_entry_id FROM seat_holds h JOIN show_seats ss ON ss.id=h.show_seat_id JOIN event_category_pricing ecp ON ecp.event_id=ss.event_id AND ecp.category_id=ss.category_id WHERE h.id=ANY($1::uuid[]) AND h.customer_id=$2 FOR UPDATE`,[holdIds,customerId]);
    if(holds.rowCount!==holdIds.length || new Set(holds.rows.map(h=>h.event_id)).size!==1) throw new HttpError(409,'One or more holds are invalid');
    const now=await client.query('SELECT count(*)::int count FROM seat_holds WHERE id=ANY($1::uuid[]) AND released=false AND expires_at>now()', [holdIds]);
    if(now.rows[0].count!==holdIds.length) throw new HttpError(409,'One or more holds have expired');
    const eventId=holds.rows[0].event_id; const total=holds.rows.reduce((sum,h)=>sum+Number(h.price),0); const ref=`TB-${randomBytes(5).toString('hex').toUpperCase()}`;
    const booking=(await client.query(`INSERT INTO bookings (booking_reference,customer_id,event_id,total_amount) VALUES ($1,$2,$3,$4) RETURNING *`,[ref,customerId,eventId,total])).rows[0];
    for(const hold of holds.rows) { const changed=await client.query("UPDATE show_seats SET status='booked' WHERE id=$1 AND status='held' RETURNING id",[hold.show_seat_id]); if(!changed.rowCount) throw new HttpError(409,'Seat is unavailable'); await client.query('INSERT INTO booking_seats (booking_id,show_seat_id,price) VALUES ($1,$2,$3)',[booking.id,hold.show_seat_id,hold.price]); }
    await client.query('UPDATE seat_holds SET released=true WHERE id=ANY($1::uuid[]) AND released=false',[holdIds]);
    const waitlistEntryIds=[...new Set(holds.rows.map(h=>h.waitlist_entry_id).filter((id):id is string=>Boolean(id)))];
    if (waitlistEntryIds.length) await client.query(`UPDATE waitlist_entries SET status='converted' WHERE id=ANY($1::uuid[]) AND status='offered'`,[waitlistEntryIds]);
    return {booking,holds:holds.rows,waitlistEntryIds};
  }); } catch(error:any) { if(error.code==='23505') throw new HttpError(409,'Seat is unavailable'); throw error; }
  for(const hold of result.holds) await redis.del(`hold:${hold.show_seat_id}`);
  await addSeatBroadcasts(result.holds.map(h=>({eventId:h.event_id,showSeatId:h.show_seat_id,status:'booked'})));
  await broadcastBookingUpdate(result.booking.event_id,customerId);
  if (result.waitlistEntryIds.length) await broadcastWaitlistUpdate(customerId,result.booking.event_id);
  await jobsQueue.add('send-booking-ticket',{bookingId:result.booking.id}); return result.booking;
}
export async function myBookings(customerId:string) { return (await pool.query(`SELECT b.*,e.title event_title,e.show_date,e.show_time,coalesce(json_agg(json_build_object('showSeatId',bs.show_seat_id,'price',bs.price,'rowLabel',vs.row_label,'seatNumber',vs.seat_number)) FILTER (WHERE bs.id IS NOT NULL),'[]') seats FROM bookings b JOIN events e ON e.id=b.event_id LEFT JOIN booking_seats bs ON bs.booking_id=b.id LEFT JOIN show_seats ss ON ss.id=bs.show_seat_id LEFT JOIN venue_seats vs ON vs.id=ss.venue_seat_id WHERE b.customer_id=$1 GROUP BY b.id,e.title,e.show_date,e.show_time ORDER BY e.show_date,e.show_time,b.created_at DESC`,[customerId])).rows; }
export async function cancelBooking(customerId:string,bookingId:string) {
  const result=await withTransaction(async client=>{
    const booking=await client.query<{event_id:string}>('SELECT event_id FROM bookings WHERE id=$1 AND customer_id=$2 AND status=\'confirmed\' FOR UPDATE',[bookingId,customerId]); if(!booking.rowCount) throw new HttpError(404,'Confirmed booking not found');
    const seats=await client.query<{id:string;category_id:string}>('SELECT ss.id,ss.category_id FROM booking_seats bs JOIN show_seats ss ON ss.id=bs.show_seat_id WHERE bs.booking_id=$1 FOR UPDATE',[bookingId]);
    await client.query("UPDATE bookings SET status='cancelled',cancelled_at=now() WHERE id=$1",[bookingId]); await client.query("UPDATE show_seats SET status='available' WHERE id=ANY($1::uuid[])",[seats.rows.map(s=>s.id)]); await client.query('DELETE FROM booking_seats WHERE booking_id=$1',[bookingId]);
    return {eventId:booking.rows[0].event_id,seats:seats.rows};
  });
  await addSeatBroadcasts(result.seats.map(s=>({eventId:result.eventId,showSeatId:s.id,status:'available'})));
  await broadcastBookingUpdate(result.eventId,customerId);
  const categoriesFreed=new Set(result.seats.map(s=>s.category_id));
  for(const categoryId of categoriesFreed) await jobsQueue.add('try-assign-waitlist',{eventId:result.eventId,categoryId});
  return {cancelled:true};
}
