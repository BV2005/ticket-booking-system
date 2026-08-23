import '../config/env.js';
import bcrypt from 'bcryptjs';
import { pool } from '../db/pool.js';
import { normaliseEmail } from '../modules/auth/service.js';

const argument = (name: string) => process.argv[process.argv.indexOf(name) + 1];
const name = argument('--name');
const rawEmail = argument('--email');
const password = argument('--password');

if (!name?.trim() || !rawEmail || !password || password.length < 8) {
  console.error('Usage: npm run create-admin --workspace backend -- --name "Admin Name" --email admin@example.com --password "at-least-8-chars"');
  process.exit(1);
}

const email = normaliseEmail(rawEmail);
const passwordHash = await bcrypt.hash(password, 12);
try {
  const result = await pool.query(`INSERT INTO users (name, email, password_hash, role)
    VALUES ($1, $2, $3, 'admin')
    ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name, password_hash = EXCLUDED.password_hash, role = 'admin'
    RETURNING id, name, email, role`, [name.trim(), email, passwordHash]);
  console.log(`Admin ready: ${result.rows[0].email}`);
} finally { await pool.end(); }
