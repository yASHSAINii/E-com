import { Router } from 'express';
import { z } from 'zod';
import { asStaff } from '../../db.js';
import { notFound } from '../../lib/errors.js';
import { idParam, offset, paged, paging, parse } from '../../lib/validate.js';
import { requireRole } from '../../middleware/index.js';

export const systemRouter = Router();
const admin = requireRole();

/** Everybody learns whether the worker runs: without it no mails and codes go out. Only admins see the details. */
systemRouter.get('/system', async (req, res) => {
  res.json(await asStaff(req, async (db) => {
    const { rows: [w] } = await db.query("SELECT COALESCE(MAX(last_run_at) > now() - INTERVAL '2 minutes', FALSE) AS worker_running FROM job_runs");
    if (req.auth.role !== 'admin') return w;
    const { rows: jobs } = await db.query(
      `SELECT * FROM (
         SELECT name, every_seconds, last_run_at, last_ok_at, last_error, last_error_at,
                COALESCE(last_error_at > COALESCE(last_ok_at, '-infinity'), FALSE) AS failing,
                last_run_at < now() - make_interval(secs => every_seconds * 2) - INTERVAL '5 minutes' AS late
         FROM job_runs) j ORDER BY failing OR late DESC, name`);
    return { ...w, jobs };
  }));
});

systemRouter.get('/error-logs', admin, async (req, res) => {
  const q = parse(z.object({ ...paging, resolved: z.enum(['true', 'false']).optional() }), req.query);
  const { rows } = await asStaff(req, (db) => db.query(
    `SELECT id, user_id, message, stack_trace, endpoint, http_method, status_code, resolved, occurred_at, COUNT(*) OVER () AS total_count
     FROM error_logs WHERE $3::boolean IS NULL OR resolved = $3 ORDER BY occurred_at DESC, id DESC LIMIT $1 OFFSET $2`, [q.limit, offset(q), q.resolved]));
  res.json(paged(rows, q));
});
/** Ticks off every error with the same message: one bug can leave thousands. */
systemRouter.post('/error-logs/:id/resolve', admin, async (req, res) => {
  const errorId = idParam(req);
  await asStaff(req, async (db) => {
    const { rows: [e] } = await db.query('SELECT message FROM error_logs WHERE id = $1', [errorId]);
    if (!e) throw notFound('Error');
    await db.query('UPDATE error_logs SET resolved = TRUE WHERE NOT resolved AND message = $1', [e.message]);
  });
  res.status(204).end();
});

/** Without the contents, which can hold a sign-in code: the database does not show them to staff either. */
systemRouter.get('/email-logs', requireRole('support'), async (req, res) => {
  const q = parse(z.object({ ...paging, status: z.string().max(20).optional(), email: z.string().trim().max(255).optional() }), req.query);
  const { rows } = await asStaff(req, (db) => db.query(
    `SELECT id, user_id, entity_type, entity_id, recipient_email, subject, status, attempts, error_message, sent_at, created_at, COUNT(*) OVER () AS total_count
     FROM email_logs WHERE ($3::text IS NULL OR status = $3) AND ($4::text IS NULL OR LOWER(recipient_email) = LOWER($4))
     ORDER BY created_at DESC, id DESC LIMIT $1 OFFSET $2`, [q.limit, offset(q), q.status, q.email || null]));
  res.json(paged(rows, q));
});
