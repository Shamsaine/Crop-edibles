import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

dotenv.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)), quiet: true });
// Hosting platforms such as Render put one reverse proxy in front of the app; trust it so
// req.ip is the visitor's address. Locally nothing is trusted, so X-Forwarded-For cannot be spoofed.
function trustProxy(): number | string | false {
  const value = (process.env.TRUST_PROXY || '').trim();
  if (!value) return process.env.NODE_ENV === 'production' ? 1 : false;
  if (value === 'false') return false;
  return /^\d+$/.test(value) ? Number(value) : value;
}
const expiry = Number(process.env.PAYMENT_EXPIRY_MINUTES || 60);
if (!Number.isInteger(expiry) || expiry < 15 || expiry > 10080) throw new Error('PAYMENT_EXPIRY_MINUTES must be a whole number from 15 to 10080.');
export const config = {
  port: Number(process.env.PORT || 4000),
  appUrl: (process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, ''),
  trustProxy: trustProxy(),
  // Unpaid online orders release their reserved stock after this long.
  paymentExpiryMinutes: expiry,
  urgentDeliveryFeeMinor: 50000,
  secureCookie: process.env.NODE_ENV === 'production' || process.env.SESSION_COOKIE_SECURE === 'true',
  flutterwavePublicKey: (process.env.PUBLIC_KEY || '').trim(),
  flutterwaveSecretKey: (process.env.SECRET_KEY || '').trim(),
  flutterwaveEncryptionKey: (process.env.ENCRYPTION_KEY || '').trim(),
  flutterwaveWebhookSecret: (process.env.FLUTTERWAVE_WEBHOOK_SECRET || '').trim(),
  smtpHost: (process.env.SMTP_HOST || '').trim(),
  smtpPort: Number(process.env.SMTP_PORT || 587),
  smtpSecure: process.env.SMTP_SECURE === 'true' || process.env.SMTP_PORT === '465',
  smtpUser: process.env.SMTP_USER || '',
  smtpPassword: process.env.SMTP_PASSWORD || '',
  emailFrom: process.env.EMAIL_FROM || process.env.SMTP_USER || '',
  googleClientId: (process.env.GOOGLE_CLIENT_ID || '').trim(),
};
const schema = process.env.DB_SCHEMA || 'public';
if (!/^[a-z][a-z0-9_]*$/.test(schema)) throw new Error('Invalid DB_SCHEMA');
export const pool = new pg.Pool({
  ...(process.env.DATABASE_URL ? { connectionString: process.env.DATABASE_URL } : {
    host: process.env.POSTGRES_HOST || '127.0.0.1', port: Number(process.env.POSTGRES_PORT || 5435),
    database: process.env.POSTGRES_DB, user: process.env.POSTGRES_USER, password: process.env.POSTGRES_PASSWORD,
  }),
  max: 10, connectionTimeoutMillis: 5000,
  options: `-c search_path=${schema}`,
  ...(process.env.DATABASE_SSL === 'true' ? { ssl: { rejectUnauthorized: true } } : {}),
});
export type DB = Pick<pg.PoolClient, 'query'>;
export async function transaction<T>(fn: (db: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try { await client.query('BEGIN'); const result = await fn(client); await client.query('COMMIT'); return result; }
  catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}
