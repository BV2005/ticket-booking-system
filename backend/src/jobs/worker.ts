import { assertRuntimeConfig } from '../config/env.js';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { bullConnection } from '../config/redis.js';
import { runHoldExpirySweep, releaseExpiredHold } from './holdExpiry.js';
import { runTryAssignWaitlist } from './tryAssignWaitlist.js';
import { runExpireStaleWaitlist } from './waitlistEventStarted.js';
import { sendBookingTicket, sendWaitlistOffer } from '../modules/notifications/service.js';

assertRuntimeConfig();
const worker=new Worker('ticket-jobs',async job=>{
  if(job.name==='send-booking-ticket') return sendBookingTicket(job.data.bookingId);
  if(job.name==='send-waitlist-offer') return sendWaitlistOffer(job.data.entryId);
  if(job.name==='release-hold') return releaseExpiredHold(job.data.holdId);
  if(job.name==='try-assign-waitlist') return runTryAssignWaitlist(job.data);
  throw new Error(`Unknown job: ${job.name}`);
},{connection:bullConnection});
worker.on('failed',(job,error)=>console.error('Job failed',job?.name,error));
const keyEvents=new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379',{maxRetriesPerRequest:null});
await keyEvents.config('SET','notify-keyspace-events','Ex');
await keyEvents.subscribe('__keyevent@0__:expired');
keyEvents.on('message',async(_channel:string,key:string)=>{
  if(!key.startsWith('hold:')) return;
  const showSeatId=key.slice(5);
  const { jobsQueue }=await import('../config/redis.js');
  const q=await (await import('../db/pool.js')).pool.query('SELECT id FROM seat_holds WHERE show_seat_id=$1 AND released=false',[showSeatId]);
  for(const h of q.rows) await jobsQueue.add('release-hold',{holdId:h.id});
});
setInterval(()=>void runHoldExpirySweep().catch(console.error),30_000);
setInterval(()=>void runExpireStaleWaitlist().catch(console.error),60_000);
console.log('Ticket booking worker started');
