import { assertRuntimeConfig } from './config/env.js';
import http from 'node:http';
import cors from 'cors';
import express from 'express';
import { authRouter } from './modules/auth/routes.js';
import { venuesRouter } from './modules/venues/routes.js';
import { eventsRouter } from './modules/events/routes.js';
import { seatsRouter } from './modules/seats/routes.js';
import { bookingsRouter } from './modules/bookings/routes.js';
import { waitlistRouter } from './modules/waitlist/routes.js';
import { notificationsRouter } from './modules/notifications/routes.js';
import { setupWebsocket } from './websocket/index.js';
import { pool } from './db/pool.js';
import { redis } from './config/redis.js';

assertRuntimeConfig();
const app=express(); app.use(cors({origin:process.env.FRONTEND_ORIGIN??'http://localhost:5173'})); app.use(express.json({ limit: '100kb' }));
app.get('/health',async(_req,res)=>{ try { await Promise.all([pool.query('SELECT 1'), redis.ping()]); res.json({ ok:true, database:'up', redis:'up' }); } catch { res.status(503).json({ error:'Service dependencies are unavailable.' }); } });
app.use('/api/auth',authRouter); app.use('/api/venues',venuesRouter); app.use('/api/events',eventsRouter); app.use('/api/seats',seatsRouter); app.use('/api/bookings',bookingsRouter); app.use('/api/waitlist',waitlistRouter); app.use('/api/notifications',notificationsRouter);
app.use((_req,res)=>res.status(404).json({error:'Not found'}));
app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const message = error instanceof SyntaxError && 'body' in error ? 'Request body must be valid JSON.' : 'Server configuration error. Check the backend terminal output.';
  if (!(error instanceof SyntaxError)) console.error('Unhandled Express error:', error);
  res.status(error instanceof SyntaxError ? 400 : 500).json({ error: message });
});
const server=http.createServer(app); await setupWebsocket(server);
server.listen(Number(process.env.PORT??3000),()=>console.log(`API listening on ${process.env.PORT??3000}`));
