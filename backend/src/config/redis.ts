import './env.js';
import { Redis } from 'ioredis';
import { Queue } from 'bullmq';

const url = process.env.REDIS_URL ?? 'redis://localhost:6379';
export const redis = new Redis(url, { maxRetriesPerRequest: null });
export const redisSubscriber = new Redis(url, { maxRetriesPerRequest: null });
export const bullConnection = new Redis(url, { maxRetriesPerRequest: null });
export const jobsQueue = new Queue('ticket-jobs', { connection: bullConnection });
export const holdTtl = Number(process.env.HOLD_TTL_SECONDS ?? 300);
export const offerTtl = Number(process.env.OFFER_TTL_SECONDS ?? 600);
