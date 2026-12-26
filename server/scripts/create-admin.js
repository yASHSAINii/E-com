// The first admin; invite the others from the admin panel.
//   npm run create-admin -- jane@example.com Jane Doe
// Asks for the password, so that it does not end up in your shell history.
import { createInterface } from 'node:readline/promises';
import { asService, closePools } from '../src/db.js';
import { hashPassword } from '../src/lib/crypto.js';
import { email, parse, password, text } from '../src/lib/validate.js';
import { z } from 'zod';

const [mail, first, last] = process.argv.slice(2);
try {
  if (!mail || !first || !last) throw new Error('Usage: npm run create-admin -- <email> <first name> <last name>');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const pw = await rl.question('Password (at least 10 characters, shown while typing): ');
  rl.close();
  const b = parse(z.object({ mail: email, first: text(50), last: text(50), pw: password }), { mail, first, last, pw });
  const hash = await hashPassword(b.pw);
  const id = await asService(async (db) => {
    const { rows: [u] } = await db.query(
      `INSERT INTO users (first_name, last_name, email, role, email_verified) VALUES ($1, $2, $3, 'admin', TRUE) RETURNING user_id`, [b.first, b.last, b.mail]);
    await db.query('INSERT INTO auth (user_id, password_hash) VALUES ($1, $2)', [u.user_id, hash]);
    return u.user_id;
  });
  console.log(`Admin created (user ${id}). Signing in needs a code by mail, so the worker must be running.`);
} catch (err) {
  console.error(err.constraint === 'uq_users_email_lower' ? 'This email address already has an account' : err.message, err.details ?? '');
  process.exitCode = 1;
}
await closePools();
