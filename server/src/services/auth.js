import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { asService } from '../db.js';
import * as c from '../lib/crypto.js';
import { ApiError, badRequest, notFound, unauthorized } from '../lib/errors.js';
import { queueEmail } from './email.js';

const MAX_FAILED = 5;
const SESSION_LENGTH = { customer: '30 days', staff: '12 hours' };
const BAD_LOGIN = 'Email or password is wrong, or the account is temporarily locked';
const BAD_CODE = 'This code is wrong or has expired';

const findUser = async (db, email) => (await db.query(
  `SELECT u.user_id, u.email, u.first_name, u.role, u.status, u.email_verified, a.password_hash,
          COALESCE(a.locked_until > now(), FALSE) AS locked, t.confirmed_at IS NOT NULL AS has_totp
   FROM users u LEFT JOIN auth a USING (user_id) LEFT JOIN user_totp t USING (user_id)
   WHERE LOWER(u.email) = LOWER($1)`, [email])).rows[0];

/** Mails a new code. Returns false when this person asked too often: every code brings 5 new guesses. */
export async function sendOtp(db, user, purpose, minutes = 10) {
  // The same lock issue_otp() takes, so parallel requests cannot all pass the count
  await db.query('SELECT 1 FROM users WHERE user_id = $1 FOR NO KEY UPDATE', [user.user_id]);
  const { rows: [{ n }] } = await db.query(
    `SELECT COUNT(*)::int AS n FROM otp_codes
     WHERE user_id = $1 AND purpose = $2 AND created_at > now() - INTERVAL '1 hour'`, [user.user_id, purpose]);
  if (n >= 5) return false;
  const code = c.newOtp();
  const { rows: [{ id }] } = await db.query('SELECT issue_otp($1, $2, $3, make_interval(mins => $4)) AS id',
    [user.user_id, purpose, c.hashOtp(user.user_id, purpose, code), minutes]);
  await queueEmail(db, {
    template: 'otp', to: user.email, userId: user.user_id, dedupKey: `otp:${id}`, data: { otp: code, minutes: String(minutes) },
  });
  return true;
}

/** Returns true or false instead of throwing: a wrong guess has to be counted, so its transaction must commit. */
async function useOtp(db, userId, purpose, code) {
  const { rows: [otp] } = await db.query(
    `SELECT id, otp_hash FROM otp_codes
     WHERE user_id = $1 AND purpose = $2 AND NOT used AND valid_until > now() FOR UPDATE`, [userId, purpose]);
  if (!otp) return false;
  const ok = c.safeEqual(otp.otp_hash, c.hashOtp(userId, purpose, code));
  await db.query(ok ? 'UPDATE otp_codes SET used = TRUE WHERE id = $1'
    : 'UPDATE otp_codes SET attempts = attempts + 1 WHERE id = $1', [otp.id]);
  return ok;
}

const countFailure = (db, userId) => db.query(
  `UPDATE auth SET locked_until = CASE WHEN failed_attempt + 1 >= $2 THEN now() + INTERVAL '15 minutes' ELSE locked_until END,
                   failed_attempt = CASE WHEN failed_attempt + 1 >= $2 THEN 0 ELSE failed_attempt + 1 END
   WHERE user_id = $1`, [userId, MAX_FAILED]);

async function createSession(db, req, userId, kind) {
  await db.query('UPDATE auth SET failed_attempt = 0, locked_until = NULL, last_login = now() WHERE user_id = $1', [userId]);
  const { rows: [s] } = await db.query(
    `INSERT INTO sessions (user_id, ip_address, user_agent, mfa_verified_at, expires_at)
     VALUES ($1, $2, $3, $4, now() + $5::interval) RETURNING jti, expires_at`,
    [userId, req.ip, req.get('user-agent')?.slice(0, 500), kind === 'staff' ? new Date() : null, SESSION_LENGTH[kind]]);
  return s;
}

const setPassword = (db, userId, hash) => db.query(
  `INSERT INTO auth (user_id, password_hash) VALUES ($1, $2)
   ON CONFLICT (user_id) DO UPDATE SET password_hash = $2, failed_attempt = 0, locked_until = NULL`, [userId, hash]);

export async function register(req, { password, ...data }) {
  const hash = await c.hashPassword(password);
  await asService(async (db) => {
    const { rows: [user] } = await db.query(
      `INSERT INTO users (first_name, last_name, email, ph_no, first_utm_source, first_utm_medium, first_utm_campaign, whatsapp_opt_in_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, CASE WHEN $8 THEN now() END) RETURNING user_id, email`,
      [data.first_name, data.last_name, data.email, data.ph_no, data.utm_source, data.utm_medium, data.utm_campaign, data.whatsapp_opt_in ?? false]);
    await setPassword(db, user.user_id, hash);
    await sendOtp(db, user, 'email_verify');
  }, { req });
}

/** For "send again" and "forgot password". Says nothing about whether the account exists. */
export const requestCode = (req, email, purpose) => asService(async (db) => {
  const user = await findUser(db, email);
  if (!user || user.status !== 1 || !user.password_hash) return;
  if (purpose === 'email_verify' && user.email_verified) return;
  await sendOtp(db, user, purpose);
}, { req });

export async function verifyEmail(req, email, code) {
  const session = await asService(async (db) => {
    const user = await findUser(db, email);
    if (!user || user.status !== 1 || user.role !== 'customer' || !(await useOtp(db, user.user_id, 'email_verify', code))) return null;
    await db.query('UPDATE users SET email_verified = TRUE WHERE user_id = $1', [user.user_id]);
    return createSession(db, req, user.user_id, 'customer');
  }, { req });
  if (!session) throw badRequest(BAD_CODE);
  return session;
}

/** Password reset, and the first password of an invited staff member. Logs out every device. */
export async function setPasswordWithCode(req, email, purpose, code, password) {
  const hash = await c.hashPassword(password);
  const ok = await asService(async (db) => {
    const user = await findUser(db, email);
    if (!user || user.status !== 1 || !(await useOtp(db, user.user_id, purpose, code))) return false;
    await setPassword(db, user.user_id, hash);
    await db.query('UPDATE users SET email_verified = TRUE WHERE user_id = $1 AND NOT email_verified', [user.user_id]);
    return true;
  }, { req });
  if (!ok) throw badRequest(BAD_CODE);
}

/** Checks email + password. A lock and a wrong password look the same from outside. */
async function checkLogin(req, email, password) {
  const user = await asService((db) => findUser(db, email), { req });
  const ok = await c.checkPassword(user?.password_hash, password); // outside a transaction: it is slow on purpose
  if (!user || user.locked || user.status !== 1) throw unauthorized(BAD_LOGIN);
  if (!ok) {
    await asService((db) => countFailure(db, user.user_id), { req });
    throw unauthorized(BAD_LOGIN);
  }
  return user;
}

export async function loginCustomer(req, email, password) {
  const user = await checkLogin(req, email, password);
  if (user.role !== 'customer') throw new ApiError(403, 'USE_ADMIN_LOGIN', 'Staff accounts sign in to the admin panel');
  if (!user.email_verified) throw new ApiError(403, 'EMAIL_NOT_VERIFIED', 'Please confirm your email address first');
  return asService((db) => createSession(db, req, user.user_id, 'customer'), { req });
}

/** Step 1 for staff: the password. Returns a challenge that only step 2 accepts. */
export async function loginStaff(req, email, password) {
  const user = await checkLogin(req, email, password);
  if (user.role === 'customer') throw unauthorized(BAD_LOGIN);
  if (!user.has_totp && !(await asService((db) => sendOtp(db, user, 'admin_login_2fa'), { req }))) {
    throw new ApiError(429, 'TOO_MANY_REQUESTS', 'Too many codes requested, please try again in an hour');
  }
  const challenge = jwt.sign({ sub: String(user.user_id) }, config.JWT_SECRET, { audience: 'staff-mfa', expiresIn: '10m' });
  return { challenge, method: user.has_totp ? 'totp' : 'email' };
}

async function useTotp(db, userId, code, confirming) {
  const { rows: [t] } = await db.query(
    'SELECT secret_encrypted, confirmed_at FROM user_totp WHERE user_id = $1 FOR UPDATE', [userId]);
  if (!t || !!t.confirmed_at === confirming) return false;
  const step = c.matchTotp(c.decryptSecret(t.secret_encrypted), code);
  if (step === null) return false;
  const r = await db.query(
    `UPDATE user_totp SET last_used_step = $2, confirmed_at = COALESCE(confirmed_at, now())
     WHERE user_id = $1 AND (last_used_step IS NULL OR last_used_step < $2)`, [userId, step]);
  return r.rowCount === 1;
}

/** Step 2 for staff: the second factor. */
export async function verifyStaff(req, challenge, code) {
  let userId;
  try {
    userId = Number(jwt.verify(challenge, config.JWT_SECRET, { audience: 'staff-mfa', algorithms: ['HS256'] }).sub);
  } catch {
    throw unauthorized('This login has expired, please start again');
  }
  const session = await asService(async (db) => {
    // Locks the row: parallel guesses are counted one by one
    const { rows: [a] } = await db.query(
      `SELECT COALESCE(a.locked_until > now(), FALSE) AS locked, u.role,
              EXISTS (SELECT 1 FROM user_totp t WHERE t.user_id = u.user_id AND t.confirmed_at IS NOT NULL) AS has_totp
       FROM users u JOIN auth a USING (user_id) WHERE u.user_id = $1 AND u.status = 1 FOR UPDATE OF a`, [userId]);
    if (!a || a.locked || a.role === 'customer') return null;
    const ok = a.has_totp ? await useTotp(db, userId, code, false) : await useOtp(db, userId, 'admin_login_2fa', code);
    if (!ok) {
      await countFailure(db, userId);
      return null;
    }
    return createSession(db, req, userId, 'staff');
  }, { req });
  if (!session) throw unauthorized(BAD_CODE);
  return session;
}

/** Changes the password and signs in again, because the change revoked every session. */
export async function changePassword(req, kind, current, next) {
  const { userId } = req.auth;
  const { rows: [a] } = await asService((db) => db.query(
    'SELECT password_hash, COALESCE(locked_until > now(), FALSE) AS locked FROM auth WHERE user_id = $1', [userId]));
  if (a?.locked || !(await c.checkPassword(a?.password_hash, current))) {
    if (!a?.locked) await asService((db) => countFailure(db, userId), { req, userId });
    throw badRequest('The current password is wrong');
  }
  const hash = await c.hashPassword(next);
  return asService(async (db) => {
    await setPassword(db, userId, hash);
    return createSession(db, req, userId, kind);
  }, { req, userId });
}

export const logout = (req) => asService(
  (db) => db.query('UPDATE sessions SET revoked_at = now() WHERE jti = $1 AND revoked_at IS NULL', [req.auth.sessionId]), { req });

// The real id is half of the sign-in cookie, so the browser gets a fingerprint of it
const PUBLIC_ID = "LEFT(encode(sha256(convert_to(jti::text, 'UTF8')), 'hex'), 16)";
const LIVE = 'user_id = $1 AND revoked_at IS NULL AND expires_at > now()';
export const listSessions = async (req) => (await asService((db) => db.query(
  `SELECT ${PUBLIC_ID} AS id, jti = $2 AS current, host(ip_address) AS ip_address, user_agent, created_at, expires_at
   FROM sessions WHERE ${LIVE} ORDER BY jti = $2 DESC, created_at DESC`, [req.auth.userId, req.auth.sessionId]))).rows;
export async function endSession(req, id) {
  const { rowCount } = await asService((db) => db.query(
    `UPDATE sessions SET revoked_at = now() WHERE ${LIVE} AND ${PUBLIC_ID} = $2`, [req.auth.userId, id]), { req, userId: req.auth.userId });
  if (!rowCount) throw notFound('Device');
}
export const endOtherSessions = (req) => asService((db) => db.query(
  `UPDATE sessions SET revoked_at = now() WHERE ${LIVE} AND jti <> $2`, [req.auth.userId, req.auth.sessionId]), { req, userId: req.auth.userId });

export const startTotp = (req) => asService(async (db) => {
  const secret = c.newTotpSecret();
  const { rowCount } = await db.query(
    `INSERT INTO user_totp (user_id, secret_encrypted) VALUES ($1, $2)
     ON CONFLICT (user_id) DO UPDATE SET secret_encrypted = $2, last_used_step = NULL, created_at = now()
     WHERE user_totp.confirmed_at IS NULL`, [req.auth.userId, c.encryptSecret(secret)]);
  if (!rowCount) throw badRequest('An authenticator app is already set up');
  const { rows: [u] } = await db.query('SELECT email FROM users WHERE user_id = $1', [req.auth.userId]);
  const key = c.base32(secret);
  return { secret: key, otpauth_url: `otpauth://totp/Shop:${encodeURIComponent(u.email)}?secret=${key}&issuer=Shop` };
}, { req, userId: req.auth.userId });

export async function confirmTotp(req, code) {
  if (!(await asService((db) => useTotp(db, req.auth.userId, code, true), { req, userId: req.auth.userId }))) throw badRequest(BAD_CODE);
}
