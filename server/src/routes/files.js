import { Router } from 'express';
import { asService } from '../db.js';
import { notFound } from '../lib/errors.js';
import { sendStored } from '../services/files.js';

/** GET /files/<file_path>: product pictures and review media. Ticket attachments have their own, private routes. */
export const filesRouter = Router();

filesRouter.get('/products/:id/:name', (req, res) => sendStored(res, `products/${req.params.id}/${req.params.name}`));

// Not public before a moderator approved the review; its author sees it at once
filesRouter.get('/reviews/:id/:name', async (req, res) => {
  const key = `reviews/${req.params.id}/${req.params.name}`;
  if (!/^\d{1,9}$/.test(req.params.id)) throw notFound('File');
  const { rows: [r] } = await asService((db) => db.query(
    `SELECT r.status = 'approved' AS public, r.user_id FROM review_media m JOIN reviews r ON r.id = m.review_id
     WHERE m.review_id = $1 AND m.file_path = $2`, [req.params.id, key]));
  if (!r || (!r.public && r.user_id !== req.auth?.userId)) throw notFound('File');
  await sendStored(res, key, { isPrivate: !r.public });
});
