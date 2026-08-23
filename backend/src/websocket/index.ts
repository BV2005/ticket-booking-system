import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { redis, redisSubscriber } from '../config/redis.js';

let io: Server | undefined;
export async function setupWebsocket(server: HttpServer) {
  io = new Server(server, { cors: { origin: process.env.FRONTEND_ORIGIN ?? 'http://localhost:5173' } });
  io.on('connection', socket => {
    socket.on('join:event', ({ eventId }) => { if (typeof eventId === 'string') socket.join(`event:${eventId}`); });
    socket.on('join:customer', ({ customerId }) => { if (typeof customerId === 'string') socket.join(`customer:${customerId}`); });
  });
  await redisSubscriber.subscribe('ticket:seat-update', 'ticket:booking-update', 'ticket:waitlist-update');
  redisSubscriber.on('message', (channel: string, message: string) => {
    if (channel === 'ticket:seat-update') {
      const update = JSON.parse(message) as { eventId: string; showSeatId: string; status: string };
      io?.to(`event:${update.eventId}`).emit('seat:update', { showSeatId: update.showSeatId, status: update.status });
    } else if (channel === 'ticket:booking-update') {
      const update = JSON.parse(message) as { eventId: string; customerId: string };
      io?.to(`event:${update.eventId}`).emit('booking:update', { eventId: update.eventId });
      io?.to(`customer:${update.customerId}`).emit('booking:update', { eventId: update.eventId });
    } else if (channel === 'ticket:waitlist-update') {
      const update = JSON.parse(message) as { eventId: string; customerId: string };
      io?.to(`event:${update.eventId}`).emit('waitlist:update', { eventId: update.eventId });
      io?.to(`customer:${update.customerId}`).emit('waitlist:update', { eventId: update.eventId });
    }
  });
  return io;
}
export async function broadcastSeatUpdate(eventId: string, showSeatId: string, status: string) {
  await redis.publish('ticket:seat-update', JSON.stringify({ eventId, showSeatId, status }));
}
export async function broadcastBookingUpdate(eventId: string, customerId: string) {
  await redis.publish('ticket:booking-update', JSON.stringify({ eventId, customerId }));
}
export async function broadcastWaitlistUpdate(customerId: string, eventId: string) {
  await redis.publish('ticket:waitlist-update', JSON.stringify({ eventId, customerId }));
}
