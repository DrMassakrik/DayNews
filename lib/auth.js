import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { get, run } from './db.js';
import { sha256, nowIso } from './util.js';

const SESSION_DAYS = 30;

export function adminEmails() {
  return (process.env.ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
}
export const isAdminEmail = (email) => adminEmails().includes(String(email || '').toLowerCase());

export function hashPassword(pw) {
  const salt = randomBytes(16);
  const hash = scryptSync(pw, salt, 64);
  return `s1$${salt.toString('hex')}$${hash.toString('hex')}`;
}
export function verifyPassword(pw, stored) {
  try {
    const [v, saltHex, hashHex] = String(stored).split('$');
    if (v !== 's1') return false;
    const expected = Buffer.from(hashHex, 'hex');
    const actual = scryptSync(pw, Buffer.from(saltHex, 'hex'), expected.length);
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}
// Used to spend equal time when the email does not exist (avoids revealing which emails are registered).
const DUMMY = hashPassword('dummy-password-for-timing');
export const burnPasswordTime = (pw) => verifyPassword(pw, DUMMY);

export function createSession(userId, days = SESSION_DAYS) {
  const token = randomBytes(32).toString('base64url');
  const exp = new Date(Date.now() + days * 864e5).toISOString();
  run('INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)', sha256(token), userId, exp, nowIso());
  return { token, maxAge: days * 86400 };
}
export const destroySession = (token) => token && run('DELETE FROM sessions WHERE token_hash=?', sha256(token));

export function userFromToken(token) {
  if (!token) return null;
  const row = get(
    `SELECT u.id,u.email,u.name,u.lang,u.notify_breaking,u.notify_cats,u.notify_regions
       FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?`,
    sha256(token),
    nowIso(),
  );
  if (!row) return null;
  return { ...row, isAdmin: isAdminEmail(row.email) };
}

export const csrfFor = (token) => sha256(`csrf:${token || 'anon'}`).slice(0, 32);

// Simple in-memory sliding-window limiter (single-process deployment).
const buckets = new Map();
export function rateLimit(key, max, windowMs) {
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || b.reset < now) {
    buckets.set(key, { n: 1, reset: now + windowMs });
    if (buckets.size > 5000) for (const [k, v] of buckets) if (v.reset < now) buckets.delete(k);
    return true;
  }
  b.n++;
  return b.n <= max;
}

export const _resetRateLimits = () => buckets.clear(); // tests only

export const validEmail = (e) => typeof e === 'string' && e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e);

/** Create/refresh the main admin from env: ADMIN_EMAILS (first entry) + ADMIN_PASSWORD_HASH (scrypt hash, never the plain password). */
export function bootstrapAdmin() {
  const email = adminEmails()[0];
  const hash = process.env.ADMIN_PASSWORD_HASH;
  if (!email || !hash || !hash.startsWith('s1$')) return false;
  const row = get('SELECT id, pass_hash FROM users WHERE email=?', email);
  if (!row) run("INSERT INTO users(email,name,pass_hash,created_at) VALUES(?,?,?,?)", email, 'Admin', hash, nowIso());
  else if (row.pass_hash !== hash) run('UPDATE users SET pass_hash=? WHERE id=?', hash, row.id);
  return true;
}
