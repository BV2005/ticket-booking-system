import type { Request } from 'express';

export type Role = 'customer' | 'organiser' | 'admin';
export interface AuthUser { id: string; email: string; role: Role; name: string; }
export interface AuthRequest extends Request { user?: AuthUser; }
export class HttpError extends Error { constructor(public status: number, message: string) { super(message); } }
export const asError = (error: unknown): HttpError => {
  if (error instanceof HttpError) return error;
  const code = typeof error === 'object' && error !== null && 'code' in error ? String((error as { code?: unknown }).code) : '';
  if (code === '28P01') return new HttpError(503, 'PostgreSQL rejected DATABASE_URL credentials. Check .env.');
  if (code === '3D000') return new HttpError(503, 'Database ticket_booking does not exist. Create it, then run migrations.');
  if (code === '42P01') return new HttpError(503, 'Database schema is missing. Run npm run migrate.');
  if (code === 'ECONNREFUSED') return new HttpError(503, 'PostgreSQL is not running or DATABASE_URL is unreachable.');
  if (code === '22P02' || code === '22007' || code === '22008') return new HttpError(400, 'One or more request values have an invalid format.');
  if (code === '23503') return new HttpError(400, 'A referenced record does not exist.');
  if (code === '23505') return new HttpError(409, 'This record already exists or conflicts with an existing record.');
  console.error('Unhandled API error:', error);
  return new HttpError(500, 'Server configuration error. Check the backend terminal output.');
};
