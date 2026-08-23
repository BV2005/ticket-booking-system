import { config } from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Workspace npm scripts execute from backend/, while the documented .env lives at project root.
config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../../../.env') });

export function assertRuntimeConfig() {
  const missing = ['DATABASE_URL', 'REDIS_URL', 'JWT_SECRET'].filter(key => !process.env[key]?.trim());
  if (missing.length) throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  if ((process.env.JWT_SECRET?.trim().length ?? 0) < 32) throw new Error('JWT_SECRET must be at least 32 characters long.');
}
