import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { pool } from '../../db/pool.js';
import { HttpError, type AuthUser, type Role } from '../../types.js';

const roles: Role[] = ['customer', 'organiser', 'admin'];
const sign = (user: AuthUser) => jwt.sign(user, process.env.JWT_SECRET!, { expiresIn: '7d' });

const commonDomainTypos: Record<string, string> = {
  'gmai.com': 'gmail.com', 'gmial.com': 'gmail.com', 'gmail.con': 'gmail.com',
  'hotmalil.com': 'hotmail.com', 'hotmal.com': 'hotmail.com', 'hotmial.com': 'hotmail.com',
  'outlok.com': 'outlook.com', 'outllok.com': 'outlook.com', 'yaho.com': 'yahoo.com',
};

export function normaliseEmail(value: string): string {
  const email = value.trim().toLowerCase();
  const match = /^([a-z0-9.!#$%&'*+/=?^_`{|}~-]+)@([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+)$/i.exec(email);
  if (!match) throw new HttpError(400, 'Enter a valid email address, for example name@gmail.com.');
  const correction = commonDomainTypos[match[2]];
  if (correction) throw new HttpError(400, `That email domain looks misspelled. Did you mean ${match[1]}@${correction}?`);
  return email;
}

export async function register(input: { name: string; email: string; password: string; role?: Role }) {
  if (!input.name?.trim() || !input.email?.trim() || !input.password || input.password.length < 8) throw new HttpError(400, 'Name, email and an 8-character password are required');
  if (input.role && !roles.includes(input.role)) throw new HttpError(400, 'Invalid role');
  if (input.role === 'admin') throw new HttpError(403, 'Admin accounts must be created by an administrator.');
  const email = normaliseEmail(input.email);
  const passwordHash = await bcrypt.hash(input.password, 12);
  try {
    const result = await pool.query<AuthUser>(
      `INSERT INTO users (name, email, password_hash, role) VALUES ($1, lower($2), $3, $4)
       RETURNING id, name, email, role`, [input.name.trim(), email, passwordHash, input.role ?? 'customer']);
    const user = result.rows[0];
    return { user, token: sign(user) };
  } catch (error: any) { if (error.code === '23505') throw new HttpError(409, 'An account already exists for this email. Please sign in.'); throw error; }
}

export async function me(userId: string) {
  const result = await pool.query<AuthUser>('SELECT id, name, email, role FROM users WHERE id = $1', [userId]);
  if (!result.rowCount) throw new HttpError(404, 'Account not found');
  return { user: result.rows[0] };
}

export async function login(input: { email: string; password: string }) {
  if (!input.email?.trim() || !input.password) throw new HttpError(400, 'Email and password are required');
  const email = normaliseEmail(input.email);
  const result = await pool.query<AuthUser & { password_hash: string }>('SELECT id, name, email, role, password_hash FROM users WHERE email = $1', [email]);
  const row = result.rows[0];
  if (!row) throw new HttpError(404, 'No account exists for this email. Please create an account.');
  if (!(await bcrypt.compare(input.password, row.password_hash))) throw new HttpError(401, 'Incorrect password. Please try again.');
  const user: AuthUser = { id: row.id, name: row.name, email: row.email, role: row.role };
  return { user, token: sign(user) };
}
