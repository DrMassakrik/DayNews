// Usage: ADMIN_EMAILS=you@example.com node scripts/create-admin.js you@example.com "Your Name"
// The password is read from the DAYNEWS_ADMIN_PASSWORD environment variable or prompted (hidden is not possible in plain Node,
// so prefer the env variable for scripts).
import readline from 'node:readline/promises';
import { migrate, run, get } from '../lib/db.js';
import { hashPassword, isAdminEmail, validEmail } from '../lib/auth.js';

migrate();
const email = String(process.argv[2] || '').trim().toLowerCase();
const name = process.argv[3] || 'Admin';
if (!validEmail(email)) { console.error('Usage: node scripts/create-admin.js <email> [name]'); process.exit(1); }
if (!isAdminEmail(email)) { console.error(`"${email}" is not in ADMIN_EMAILS. Add it to ADMIN_EMAILS first (comma-separated allowlist).`); process.exit(1); }
let pw = process.env.DAYNEWS_ADMIN_PASSWORD;
if (!pw) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  pw = await rl.question('Password (min 10 chars): ');
  rl.close();
}
if (!pw || pw.length < 10) { console.error('Password must be at least 10 characters.'); process.exit(1); }
const exists = get('SELECT id FROM users WHERE email=?', email);
if (exists) run('UPDATE users SET pass_hash=?, name=? WHERE id=?', hashPassword(pw), name, exists.id);
else run('INSERT INTO users(email,name,pass_hash) VALUES(?,?,?)', email, name, hashPassword(pw));
console.log(exists ? `Updated admin ${email}` : `Created admin ${email}`);
