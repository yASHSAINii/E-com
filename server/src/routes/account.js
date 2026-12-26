import { Router } from 'express';
import { z } from 'zod';
import { asCustomer } from '../db.js';
import { badRequest, conflict, notFound, one } from '../lib/errors.js';
import { limit } from '../middleware/index.js';
import { acceptUpload, IMAGES, removeFiles, sendStored } from '../services/files.js';
import { canonicalRegion } from '../lib/regions.js';
import { country, id, idParam, insertRow, offset, paged, paging, parse, patchOf, phone, text, updateRow } from '../lib/validate.js';

export const accountRouter = Router();
const uploading = limit(40, 60);
const ME = 'user_id, first_name, last_name, email, ph_no, email_verified, whatsapp_opt_in_at IS NOT NULL AS whatsapp_opt_in, created_at';

accountRouter.get('/', async (req, res) => {
  res.json(one(await asCustomer(req, (db) => db.query(`SELECT ${ME} FROM users WHERE user_id = $1`, [req.auth.userId]))));
});
accountRouter.patch('/', async (req, res) => {
  const b = parse(patchOf(z.object({ first_name: text(50), last_name: text(50), ph_no: phone.nullable(), whatsapp_opt_in: z.boolean() })), req.body);
  const { whatsapp_opt_in: optIn, ...data } = b;
  if (optIn !== undefined) data.whatsapp_opt_in_at = optIn ? new Date() : null;
  res.json(await asCustomer(req, async (db) => {
    const me = one(await updateRow(db, 'users', 'user_id', req.auth.userId, data, ME));
    if (optIn && !me.ph_no) throw badRequest('Please add your mobile number first');
    return me;
  }));
});

// ---- Addresses ----
const address = z.object({
  recipient_name: text(100), ph_no: phone.nullish(), line1: text(255), line2: text(255).nullish(), city: text(100),
  state: text(100).nullish(), postal_code: text(20).nullish(), country_code: country,
  is_default_shipping: z.boolean().optional(), is_default_billing: z.boolean().optional(),
}).transform((a, ctx) => {
  if (a.country_code !== 'IN') return a;
  const state = canonicalRegion('IN', a.state);
  if (!state) ctx.addIssue({ code: 'custom', path: ['state'], message: 'pick a state from /regions/IN' });
  if (!/^[1-9]\d{5}$/.test(a.postal_code ?? '')) ctx.addIssue({ code: 'custom', path: ['postal_code'], message: 'must be a 6-digit PIN code' });
  return { ...a, state };
});
async function saveAddress(req, data, addressId) {
  return asCustomer(req, async (db) => {
    // Only one default of each kind per user: take it from the old one first
    for (const col of ['is_default_shipping', 'is_default_billing']) {
      if (data[col]) await db.query(`UPDATE addresses SET ${col} = FALSE WHERE user_id = $1 AND ${col}`, [req.auth.userId]);
    }
    return one(addressId ? await updateRow(db, 'addresses', 'id', addressId, data)
      : await insertRow(db, 'addresses', { ...data, user_id: req.auth.userId }), 'Address');
  });
}
accountRouter.get('/addresses', async (req, res) => {
  const { rows } = await asCustomer(req, (db) => db.query('SELECT * FROM addresses ORDER BY is_default_shipping DESC, id'));
  res.json({ items: rows });
});
accountRouter.post('/addresses', async (req, res) => res.status(201).json(await saveAddress(req, parse(address, req.body))));
// PUT, not PATCH: state and country are checked together
accountRouter.put('/addresses/:id', async (req, res) => res.json(await saveAddress(req, parse(address, req.body), idParam(req))));
accountRouter.delete('/addresses/:id', async (req, res) => {
  const addressId = idParam(req);
  one(await asCustomer(req, (db) => db.query('DELETE FROM addresses WHERE id = $1 RETURNING id', [addressId])), 'Address');
  res.status(204).end();
});

// ---- Wishlist ----
accountRouter.get('/wishlist', async (req, res) => {
  const { rows } = await asCustomer(req, (db) => db.query(
    `SELECT p.id, p.name, p.slug, w.added_at, (SELECT MIN(price) FROM v_variant_prices v WHERE v.product_id = p.id) AS price_from
     FROM wishlists w JOIN products p ON p.id = w.product_id ORDER BY w.added_at DESC`));
  res.json({ items: rows });
});
accountRouter.put('/wishlist/:productId', async (req, res) => {
  const productId = idParam(req, 'productId');
  await asCustomer(req, async (db) => {
    one(await db.query('SELECT id FROM products WHERE id = $1', [productId]), 'Product');
    await db.query('INSERT INTO wishlists (user_id, product_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [req.auth.userId, productId]);
  });
  res.status(204).end();
});
accountRouter.delete('/wishlist/:productId', async (req, res) => {
  const productId = idParam(req, 'productId');
  await asCustomer(req, (db) => db.query('DELETE FROM wishlists WHERE product_id = $1', [productId]));
  res.status(204).end();
});

// ---- Reviews (to change one: delete it and write it again, so that it is moderated again) ----
accountRouter.get('/reviews', async (req, res) => {
  const { rows } = await asCustomer(req, (db) => db.query(
    `SELECT id, product_id, order_id, kind, rating, title, body, status, reply_body, created_at,
            ARRAY(SELECT file_path FROM review_media m WHERE m.review_id = reviews.id ORDER BY m.id) AS media
     FROM reviews ORDER BY id DESC`));
  res.json({ items: rows });
});
accountRouter.post('/reviews', async (req, res) => {
  const b = parse(z.object({ product_id: id, rating: z.number().int().min(1).max(5), title: text(150).optional(), body: text(5000) }), req.body);
  const review = await asCustomer(req, async (db) => {
    one(await db.query('SELECT id FROM products WHERE id = $1', [b.product_id]), 'Product');
    // Marks it as a verified purchase when they really bought it
    const { rows: [bought] } = await db.query(
      `SELECT o.id FROM orders o JOIN order_items i ON i.order_id = o.id JOIN product_variants v ON v.id = i.variant_id
       WHERE v.product_id = $1 AND o.status NOT IN ('pending', 'cancelled') ORDER BY o.id DESC LIMIT 1`, [b.product_id]);
    return (await insertRow(db, 'reviews', { ...b, user_id: req.auth.userId, order_id: bought?.id }, 'id, status, order_id, created_at')).rows[0];
  });
  res.status(201).json(review);
});
accountRouter.delete('/reviews/:id', async (req, res) => {
  const reviewId = idParam(req);
  const media = await asCustomer(req, async (db) => {
    const { rows } = await db.query('SELECT file_path FROM review_media WHERE review_id = $1', [reviewId]);
    one(await db.query('DELETE FROM reviews WHERE id = $1 RETURNING id', [reviewId]), 'Review');
    return rows.map((r) => r.file_path);
  });
  await removeFiles(media);
  res.status(204).end();
});
/** Only while the review waits for a moderator: afterwards nobody would look at the new file before it is public. */
async function openReview(db, reviewId) {
  const r = one(await db.query(
    'SELECT status, (SELECT COUNT(*)::int FROM review_media m WHERE m.review_id = r.id) AS files FROM reviews r WHERE id = $1', [reviewId]), 'Review');
  if (r.status !== 'pending') throw conflict('ALREADY_MODERATED', 'This review was already checked; delete it and write a new one to add files');
  if (r.files >= 5) throw conflict('TOO_MANY_FILES', 'A review can have at most 5 files');
}
accountRouter.post('/reviews/:id/media', uploading, async (req, res) => {
  const reviewId = idParam(req);
  await asCustomer(req, (db) => openReview(db, reviewId));
  res.status(201).json(await acceptUpload(req, res, { folder: 'reviews', ownerId: reviewId, types: [...IMAGES, 'video/mp4'], maxMb: 25 },
    ({ key, mime }) => asCustomer(req, async (db) => {
      await openReview(db, reviewId); // again: the upload took a while
      return (await insertRow(db, 'review_media', { review_id: reviewId, file_path: key, mime_type: mime })).rows[0];
    })));
});

// ---- Support tickets ----
const TICKET = 'id, ticket_no, order_id, kind, subject, body, status, created_at, updated_at, resolved_at';
// Shared with the admin panel. Row level security decides whose tickets each side can reach.
export const TICKET_MEDIA = 'SELECT id, reply_id, original_filename, mime_type, file_size, uploaded_at FROM query_media WHERE query_id = $1 ORDER BY id';
async function openTicket(db, ticketId) {
  const t = one(await db.query('SELECT status, (SELECT COUNT(*)::int FROM query_media m WHERE m.query_id = q.id) AS files FROM queries q WHERE id = $1', [ticketId]), 'Ticket');
  if (t.status === 'closed') throw badRequest('This ticket is closed, please open a new one');
  if (t.files >= 20) throw conflict('TOO_MANY_FILES', 'A ticket can have at most 20 files');
}
export async function acceptTicketFile(req, res, run, ticketId) {
  await run(req, (db) => openTicket(db, ticketId));
  return acceptUpload(req, res, { folder: 'tickets', ownerId: ticketId, types: [...IMAGES, 'video/mp4', 'application/pdf'], maxMb: 25 },
    ({ key, mime, size, name }) => run(req, async (db) => {
      const { reply_id: replyId } = parse(z.object({ reply_id: id.optional() }), req.body);
      await openTicket(db, ticketId);
      if (replyId) {
        one(await db.query('SELECT id FROM query_replies WHERE id = $1 AND query_id = $2 AND user_id = $3', [replyId, ticketId, req.auth.userId]), 'Reply');
      }
      return (await insertRow(db, 'query_media', {
        query_id: ticketId, reply_id: replyId, file_path: key, original_filename: name, mime_type: mime, file_size: size,
      }, 'id, reply_id, original_filename, mime_type, file_size, uploaded_at')).rows[0];
    }));
}
export async function sendTicketFile(req, res, run) {
  const ticketId = idParam(req), mediaId = idParam(req, 'mediaId');
  const f = one(await run(req, (db) => db.query(
    'SELECT file_path, original_filename, mime_type FROM query_media WHERE id = $1 AND query_id = $2', [mediaId, ticketId])), 'File');
  // Pictures and videos open in the page, a PDF is downloaded
  await sendStored(res, f.file_path, { isPrivate: true, name: f.mime_type === 'application/pdf' ? f.original_filename : undefined });
}

accountRouter.get('/tickets', async (req, res) => {
  const q = parse(z.object(paging), req.query);
  const { rows } = await asCustomer(req, (db) => db.query(
    `SELECT ${TICKET}, COUNT(*) OVER () AS total_count FROM queries ORDER BY id DESC LIMIT $1 OFFSET $2`, [q.limit, offset(q)]));
  res.json(paged(rows, q));
});
accountRouter.post('/tickets', async (req, res) => {
  const b = parse(z.object({ order_id: id.optional(), kind: z.enum(['query', 'complaint']).optional(), subject: text(255), body: text(10000) }), req.body);
  const ticket = await asCustomer(req, async (db) => {
    if (b.order_id) one(await db.query('SELECT id FROM orders WHERE id = $1', [b.order_id]), 'Order');
    return (await insertRow(db, 'queries', { ...b, user_id: req.auth.userId }, TICKET)).rows[0];
  });
  res.status(201).json(ticket);
});
accountRouter.get('/tickets/:id', async (req, res) => {
  const ticketId = idParam(req);
  res.json(await asCustomer(req, async (db) => {
    const t = one(await db.query(`SELECT ${TICKET} FROM queries WHERE id = $1`, [ticketId]), 'Ticket');
    t.replies = (await db.query(
      `SELECT id, body, created_at, CASE WHEN user_id = $2 THEN 'you' ELSE 'support' END AS author
       FROM query_replies WHERE query_id = $1 ORDER BY id`, [ticketId, req.auth.userId])).rows;
    t.media = (await db.query(TICKET_MEDIA, [ticketId])).rows;
    return t;
  }));
});
/** multipart/form-data: file, and optionally reply_id (one of your own replies). */
accountRouter.post('/tickets/:id/media', uploading, async (req, res) => {
  const ticketId = idParam(req);
  res.status(201).json(await acceptTicketFile(req, res, asCustomer, ticketId));
});
accountRouter.get('/tickets/:id/media/:mediaId', async (req, res) => sendTicketFile(req, res, asCustomer));
accountRouter.post('/tickets/:id/replies', async (req, res) => {
  const ticketId = idParam(req), { body } = parse(z.object({ body: text(10000) }), req.body);
  const reply = await asCustomer(req, async (db) => {
    const t = one(await db.query('SELECT status FROM queries WHERE id = $1', [ticketId]), 'Ticket');
    if (t.status === 'closed') throw badRequest('This ticket is closed, please open a new one');
    return (await insertRow(db, 'query_replies', { query_id: ticketId, user_id: req.auth.userId, body }, 'id, body, created_at')).rows[0];
  });
  res.status(201).json(reply);
});

// ---- Notifications ----
/** Also used by the admin panel: both pools show people only their own ones. */
export function notificationsRouter(run) {
  const r = Router();
  r.get('/', async (req, res) => {
    const q = parse(z.object(paging), req.query);
    const { rows } = await run(req, (db) => db.query(
      `SELECT id, type, message, data, entity_type, entity_id, read_at, created_at, COUNT(*) OVER () AS total_count
       FROM notifications ORDER BY created_at DESC, id DESC LIMIT $1 OFFSET $2`, [q.limit, offset(q)]));
    res.json(paged(rows, q));
  });
  r.post('/:id/read', async (req, res) => {
    const nId = idParam(req);
    const { rowCount } = await run(req, (db) => db.query('UPDATE notifications SET read_at = COALESCE(read_at, now()) WHERE id = $1', [nId]));
    if (!rowCount) throw notFound('Notification');
    res.status(204).end();
  });
  return r;
}
accountRouter.use('/notifications', notificationsRouter(asCustomer));
