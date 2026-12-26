import { Router } from 'express';
import { z } from 'zod';
import { asService, asStaff } from '../../db.js';
import { badRequest, one } from '../../lib/errors.js';
import { datetime, email, flag, id, idParam, insertRow, offset, paged, paging, parse, patchOf, phone, text, updateRow } from '../../lib/validate.js';
import { requireRole } from '../../middleware/index.js';
import { sendOtp } from '../../services/auth.js';
import { sendStored } from '../../services/files.js';
import { acceptTicketFile, sendTicketFile, TICKET_MEDIA } from '../account.js';

export const peopleRouter = Router();
const support = requireRole('support'), admin = requireRole();
const USER = 'user_id, first_name, last_name, email, ph_no, role, status, email_verified, anonymised_at, legal_hold, created_at';
const ROLES = ['customer', 'admin', 'support', 'finance', 'content'];

peopleRouter.get('/me', async (req, res) => {
  res.json(one(await asService((db) => db.query('SELECT user_id, first_name, last_name, email, role FROM users WHERE user_id = $1', [req.auth.userId]))));
});

// ---- Users ----
peopleRouter.get('/users', requireRole('support', 'finance'), async (req, res) => {
  const q = parse(z.object({ ...paging, role: z.enum(ROLES).optional(), q: z.string().trim().max(255).optional() }), req.query);
  const { rows } = await asStaff(req, (db) => db.query(
    `SELECT ${USER}, COUNT(*) OVER () AS total_count FROM users
     WHERE ($3::text IS NULL OR role = $3)
       AND ($4::text IS NULL OR STRPOS(LOWER(first_name || ' ' || last_name || ' ' || email), LOWER($4)) > 0 OR ph_no = $4)
     ORDER BY user_id DESC LIMIT $1 OFFSET $2`, [q.limit, offset(q), q.role, q.q || null]));
  res.json(paged(rows, q));
});
peopleRouter.get('/users/:id', requireRole('support', 'finance'), async (req, res) => {
  const userId = idParam(req);
  res.json(one(await asStaff(req, (db) => db.query(`SELECT ${USER} FROM users WHERE user_id = $1`, [userId])), 'User'));
});
peopleRouter.patch('/users/:id', admin, async (req, res) => {
  const userId = idParam(req);
  const b = parse(patchOf(z.object({ first_name: text(50), last_name: text(50), ph_no: phone.nullable(), role: z.enum(ROLES), status: flag, legal_hold: z.boolean() })), req.body);
  if (userId === req.auth.userId && (b.role !== undefined || b.status !== undefined)) throw badRequest('You cannot change your own role or status');
  res.json(one(await asStaff(req, (db) => updateRow(db, 'users', 'user_id', userId, b, USER)), 'User'));
});
/** Creates the account and mails a code, valid for a day, to choose a password with. Repeat it to send a new code. */
peopleRouter.post('/staff', admin, async (req, res) => {
  const b = parse(z.object({ first_name: text(50), last_name: text(50), email, role: z.enum(['admin', 'support', 'finance', 'content']) }), req.body);
  const user = await asService(async (db) => {
    const { rows: [old] } = await db.query(
      `SELECT ${USER}, EXISTS (SELECT 1 FROM auth a WHERE a.user_id = users.user_id) AS active FROM users WHERE LOWER(email) = LOWER($1)`, [b.email]);
    if (old && (old.active || old.role !== b.role)) throw badRequest('This email address already has an account');
    const u = old ?? (await insertRow(db, 'users', b, USER)).rows[0];
    if (!(await sendOtp(db, u, 'first_login', 24 * 60))) throw badRequest('Too many invitations sent, please try again in an hour');
    return u;
  }, { req, userId: req.auth.userId });
  res.status(201).json({ user_id: user.user_id, email: user.email, role: user.role });
});
/** The "delete my data" button. Cannot be undone; orders and invoices stay, as tax law requires. */
peopleRouter.post('/users/:id/anonymise', admin, async (req, res) => {
  const userId = idParam(req);
  if (userId === req.auth.userId) throw badRequest('You cannot delete your own account');
  await asService((db) => db.query('SELECT anonymise_user($1)', [userId]), { req, userId: req.auth.userId });
  res.status(204).end();
});

// ---- WhatsApp: what was sent, and why something was not ----
peopleRouter.get('/whatsapp-messages', support, async (req, res) => {
  const q = parse(z.object({ ...paging, status: z.string().max(20).optional(), user_id: id.optional() }), req.query);
  const { rows } = await asStaff(req, (db) => db.query(
    `SELECT id, user_id, template, entity_type, entity_id, status, attempts, error_message, sent_at, created_at, COUNT(*) OVER () AS total_count
     FROM whatsapp_messages WHERE ($3::text IS NULL OR status = $3) AND ($4::int IS NULL OR user_id = $4)
     ORDER BY id DESC LIMIT $1 OFFSET $2`, [q.limit, offset(q), q.status, q.user_id]));
  res.json(paged(rows, q));
});

// ---- Reviews ----
peopleRouter.get('/reviews', requireRole('support', 'content'), async (req, res) => {
  const q = parse(z.object({ ...paging, status: z.enum(['pending', 'approved', 'rejected']).optional() }), req.query);
  const { rows } = await asStaff(req, (db) => db.query(
    `SELECT r.*, p.name AS product,
            (SELECT COALESCE(json_agg(json_build_object('id', m.id, 'mime_type', m.mime_type) ORDER BY m.id), '[]') FROM review_media m WHERE m.review_id = r.id) AS media, COUNT(*) OVER () AS total_count FROM reviews r LEFT JOIN products p ON p.id = r.product_id
     WHERE $3::text IS NULL OR r.status = $3 ORDER BY r.id DESC LIMIT $1 OFFSET $2`, [q.limit, offset(q), q.status]));
  res.json(paged(rows, q));
});
/** So that moderators can look at a file before it is public. */
peopleRouter.get('/reviews/:id/media/:mediaId', requireRole('support', 'content'), async (req, res) => {
  const reviewId = idParam(req), mediaId = idParam(req, 'mediaId');
  const m = one(await asStaff(req, (db) => db.query('SELECT file_path FROM review_media WHERE id = $1 AND review_id = $2', [mediaId, reviewId])), 'File');
  await sendStored(res, m.file_path, { isPrivate: true });
});
peopleRouter.patch('/reviews/:id', requireRole('support', 'content'), async (req, res) => {
  const reviewId = idParam(req), b = parse(patchOf(z.object({ status: z.enum(['approved', 'rejected']), reply_body: text(5000) })), req.body);
  const data = b.reply_body ? { ...b, replied_by: req.auth.userId, replied_at: new Date() } : b;
  res.json(one(await asStaff(req, (db) => updateRow(db, 'reviews', 'id', reviewId, data)), 'Review'));
});

// ---- Tickets ----
peopleRouter.get('/tickets', support, async (req, res) => {
  const q = parse(z.object({ ...paging, status: z.string().max(20).optional(), priority: z.string().max(10).optional(), assigned_to: id.optional() }), req.query);
  const { rows } = await asStaff(req, (db) => db.query(
    `SELECT t.id, t.ticket_no, t.kind, t.subject, t.status, t.priority, t.order_id, t.assigned_to, t.created_at, t.first_response_at,
            t.first_response_due, t.resolve_due, t.user_id, u.first_name || ' ' || u.last_name AS customer, COUNT(*) OVER () AS total_count
     FROM queries t JOIN users u ON u.user_id = t.user_id
     WHERE ($3::text IS NULL OR t.status = $3) AND ($4::text IS NULL OR t.priority = $4) AND ($5::int IS NULL OR t.assigned_to = $5)
     ORDER BY t.id DESC LIMIT $1 OFFSET $2`, [q.limit, offset(q), q.status, q.priority, q.assigned_to]));
  res.json(paged(rows, q));
});
const readTicket = async (db, ticketId) => ({
  ...one(await db.query(`SELECT t.*, u.first_name || ' ' || u.last_name AS customer, u.email FROM queries t JOIN users u ON u.user_id = t.user_id WHERE t.id = $1`, [ticketId]), 'Ticket'),
  replies: (await db.query(
    'SELECT r.id, r.user_id, u.first_name AS author, u.role, r.body, r.created_at FROM query_replies r JOIN users u ON u.user_id = r.user_id WHERE r.query_id = $1 ORDER BY r.id', [ticketId])).rows,
  media: (await db.query(TICKET_MEDIA, [ticketId])).rows,
});
peopleRouter.get('/tickets/:id', support, async (req, res) => {
  const ticketId = idParam(req);
  res.json(await asStaff(req, (db) => readTicket(db, ticketId)));
});
peopleRouter.patch('/tickets/:id', support, async (req, res) => {
  const ticketId = idParam(req);
  const b = parse(patchOf(z.object({ status: z.enum(['open', 'in_progress', 'resolved', 'closed']), priority: z.enum(['low', 'medium', 'high']),
    assigned_to: id.nullable(), escalated_at: datetime.nullable(), escalation_note: text(5000).nullable() })), req.body);
  res.json(await asStaff(req, async (db) => {
    one(await updateRow(db, 'queries', 'id', ticketId, b, 'id'), 'Ticket');
    return readTicket(db, ticketId);
  }));
});
peopleRouter.post('/tickets/:id/media', support, async (req, res) => {
  const ticketId = idParam(req);
  res.status(201).json(await acceptTicketFile(req, res, asStaff, ticketId));
});
peopleRouter.get('/tickets/:id/media/:mediaId', support, async (req, res) => sendTicketFile(req, res, asStaff));
peopleRouter.post('/tickets/:id/replies', support, async (req, res) => {
  const ticketId = idParam(req), { body } = parse(z.object({ body: text(10000) }), req.body);
  let n;
  res.status(201).json(await asStaff(req, async (db) => {
    const t = one(await db.query('SELECT user_id, ticket_no FROM queries WHERE id = $1', [ticketId]), 'Ticket');
    const { rows: [r] } = await insertRow(db, 'query_replies', { query_id: ticketId, user_id: req.auth.userId, body }, 'id');
    n = { userId: t.user_id, ticketNo: t.ticket_no, replyId: r.id };
    return readTicket(db, ticketId);
  }));
  // The admin role may not write other people's notifications, so the service does. Losing one is no disaster.
  asService((db) => db.query(
    `INSERT INTO notifications (recipient_id, type, message, entity_type, entity_id, dedup_key)
     VALUES ($1, 'ticket_reply', $2, 'ticket', $3, $4) ON CONFLICT DO NOTHING`,
    [n.userId, `Support answered your ticket ${n.ticketNo}`, ticketId, `ticket_reply:${n.replyId}`])).catch((e) => console.error('notification failed:', e.message));
});
