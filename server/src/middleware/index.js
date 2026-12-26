import jwt from 'jsonwebtoken';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { config, isProd } from '../config.js';
import { asService, pools } from '../db.js';
import { ApiError, forbidden, fromDatabase, notFound, unauthorized } from '../lib/errors.js';

export const COOKIES = {
  customer: { name: 'shop_session', path: '/' },
  staff: { name: 'shop_admin_session', path: '/api/v1/admin' },
};
const cookieOptions = (kind) => ({ httpOnly: true, secure: isProd, sameSite: 'lax', path: COOKIES[kind].path });

export function setSessionCookie(res, kind, session) {
  const expires = new Date(session.expires_at);
  const token = jwt.sign({ jti: session.jti, exp: Math.floor(expires / 1000) }, config.JWT_SECRET, { audience: kind });
  res.cookie(COOKIES[kind].name, token, { ...cookieOptions(kind), expires });
}
export const clearSessionCookie = (res, kind) => res.clearCookie(COOKIES[kind].name, cookieOptions(kind));

/** Sets req.auth when there is a live session. The database has the last word, so logout is immediate. */
export const loadSession = (kind) => async (req, res, next) => {
  const token = req.cookies[COOKIES[kind].name];
  if (!token) return next();
  let jti;
  try {
    ({ jti } = jwt.verify(token, config.JWT_SECRET, { audience: kind, algorithms: ['HS256'] }));
  } catch {
    return next();
  }
  const { rows: [u] } = await pools.service.query(
    `SELECT u.user_id, u.role FROM sessions s JOIN users u USING (user_id)
     WHERE s.jti = $1 AND s.revoked_at IS NULL AND s.expires_at > now() AND u.status = 1`, [jti]);
  if (u && (u.role === 'customer') === (kind === 'customer')) {
    req.auth = { sessionId: jti, userId: u.user_id, role: u.role };
  }
  next();
};

export const requireAuth = (req, res, next) => next(req.auth ? undefined : unauthorized());

/** 'admin' may always. The database checks the same thing again through row level security. */
export const requireRole = (...roles) => (req, res, next) => {
  if (!req.auth) return next(unauthorized());
  next(['admin', ...roles].includes(req.auth.role) ? undefined : forbidden());
};

/** CSRF: browsers send Origin with every unsafe request; it must be one of our own apps. */
export const checkOrigin = (req, res, next) => {
  const origin = req.get('origin');
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || !origin || config.CORS_ORIGINS.includes(origin)) return next();
  next(forbidden('This origin is not allowed'));
};

/** In memory, so per process. Use a shared store (Redis) once there are several API servers. */
export const limit = (max, minutes, options) => rateLimit({
  windowMs: minutes * 60_000, limit: max, standardHeaders: 'draft-8', legacyHeaders: false,
  skip: () => config.NODE_ENV === 'test',
  handler: (req, res, next) => next(new ApiError(429, 'TOO_MANY_REQUESTS', 'Too many attempts, please try again later')),
  ...options,
});
/** Colleagues in one office share an IP address, so signed-in staff are counted one by one. */
export const staffLimit = limit(1500, 5, { keyGenerator: (req) => (req.auth ? `staff:${req.auth.userId}` : ipKeyGenerator(req.ip)) });

export const noRoute = (req, res, next) => next(notFound('Route'));

export function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);
  res.removeHeader('Set-Cookie'); // the transaction was rolled back, so its cookie changes must not reach the browser
  let e = err instanceof ApiError ? err : fromDatabase(err);
  if (!e && err.status >= 400 && err.status < 500) e = new ApiError(err.status, 'BAD_REQUEST', 'The request could not be read'); // body parser
  if (!e) {
    console.error(err);
    logError(err, req);
    e = new ApiError(500, 'INTERNAL', 'Something went wrong');
  }
  res.status(e.status).json({ error: { code: e.code, message: e.message, details: e.details } });
}

/** Never awaited: a failing log must not break the response. No body or query: they can hold secrets. */
export function logError(err, req) {
  asService((db) => db.query(
    `INSERT INTO error_logs (user_id, message, stack_trace, endpoint, http_method, status_code)
     VALUES ($1, $2, $3, $4, $5, 500)`,
    [req?.auth?.userId, String(err.message).slice(0, 2000), err.stack, req?.originalUrl.split('?')[0].slice(0, 255), req?.method],
  )).catch((e) => console.error('could not store the error:', e.message));
}
