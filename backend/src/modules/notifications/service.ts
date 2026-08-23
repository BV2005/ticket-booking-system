import nodemailer from 'nodemailer';
import QRCode from 'qrcode';
import { pool } from '../../db/pool.js';
import { HttpError } from '../../types.js';

const transport = nodemailer.createTransport({ host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT ?? 587), secure: false, auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined });
export async function sendBookingTicket(bookingId: string) {
  const q = await pool.query(`SELECT b.*,u.email,u.name,e.title,e.show_date,e.show_time FROM bookings b JOIN users u ON u.id=b.customer_id JOIN events e ON e.id=b.event_id WHERE b.id=$1`, [bookingId]);
  if (!q.rowCount) throw new HttpError(404, 'Booking not found');
  const booking=q.rows[0]; const qrCodeUrl=await QRCode.toDataURL(JSON.stringify({ bookingReference: booking.booking_reference, bookingId }));
  const qrCodePng=await QRCode.toBuffer(JSON.stringify({ bookingReference: booking.booking_reference, bookingId }));
  await pool.query('UPDATE bookings SET qr_code_url=$1 WHERE id=$2',[qrCodeUrl,bookingId]);
  // Gmail and other major clients strip data:-URI <img> sources from delivered mail for security
  // reasons, silently dropping inline base64 images. The QR must ride as a real MIME attachment
  // referenced via cid: instead — the qr_code_url data URI above is kept only for in-app display.
  await transport.sendMail({ from:process.env.SMTP_FROM, to:booking.email, subject:`Your ticket: ${booking.title}`, html:`<p>Hi ${booking.name}, your booking ${booking.booking_reference} is confirmed.</p><img src="cid:qr-${bookingId}" alt="Ticket QR code"/>`, attachments:[{ filename:'ticket-qr.png', content:qrCodePng, cid:`qr-${bookingId}` }] });
}
export async function sendWaitlistOffer(entryId:string) {
  const q=await pool.query<{email:string;title:string;seats_requested:number;expires_at:string}>(
    `SELECT u.email,e.title,w.seats_requested,min(h.expires_at) expires_at
     FROM waitlist_entries w JOIN users u ON u.id=w.customer_id JOIN events e ON e.id=w.event_id
     JOIN seat_holds h ON h.waitlist_entry_id=w.id AND h.released=false
     WHERE w.id=$1 GROUP BY u.email,e.title,w.seats_requested`,[entryId]);
  if(!q.rowCount) throw new HttpError(404,'Waitlist entry not found'); const row=q.rows[0];
  const seatWord=row.seats_requested===1?'seat':'seats';
  await transport.sendMail({from:process.env.SMTP_FROM,to:row.email,subject:`${row.seats_requested} ${seatWord} available: ${row.title}`,
    text:`Good news — ${row.seats_requested} ${seatWord} you were waiting for opened up for "${row.title}". Sign in before ${row.expires_at} and confirm from your Reservation panel: ${process.env.FRONTEND_ORIGIN ?? 'http://localhost:5173'}`});
}
