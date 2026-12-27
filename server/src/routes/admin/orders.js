import { Router } from 'express';
import { z } from 'zod';
import { asStaff } from '../../db.js';
import { badRequest, conflict, one } from '../../lib/errors.js';
import { datetime, id, idParam, insertRow, money, offset, paged, paging, parse, patchOf, text, updateRow } from '../../lib/validate.js';
import { requireRole } from '../../middleware/index.js';
import { sendRefund } from '../../services/cashfree.js';
import { invoicePdf } from '../../services/invoice-pdf.js';

export const adminOrdersRouter = Router();
const read = requireRole('support', 'finance'), support = requireRole('support'), finance = requireRole('finance');

async function readOrder(db, orderId) {
  const o = one(await db.query(
    `SELECT o.*, u.first_name, u.last_name, u.email, u.ph_no, i.id AS invoice_id, i.invoice_no
     FROM orders o JOIN users u ON u.user_id = o.user_id LEFT JOIN invoices i ON i.order_id = o.id WHERE o.id = $1`, [orderId]), 'Order');
  const all = async (sql) => (await db.query(sql, [orderId])).rows;
  o.items = await all('SELECT * FROM order_items WHERE order_id = $1 ORDER BY id');
  o.tax_lines = await all('SELECT * FROM order_tax_lines WHERE order_id = $1 ORDER BY id');
  o.payments = await all('SELECT * FROM payments WHERE order_id = $1 ORDER BY id');
  o.refunds = await all('SELECT r.* FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE p.order_id = $1 ORDER BY r.id');
  o.shipments = await all('SELECT * FROM shipments WHERE order_id = $1 ORDER BY id');
  o.returns = await all('SELECT * FROM returns WHERE order_id = $1 ORDER BY id');
  o.history = await all('SELECT old_status, new_status, changed_by, changed_at FROM order_status_history WHERE order_id = $1 ORDER BY id');
  return o;
}
const orderAfter = (req, orderId, change) => asStaff(req, async (db) => {
  one(await db.query('SELECT id FROM orders WHERE id = $1', [orderId]), 'Order');
  await change(db);
  return readOrder(db, orderId);
});

adminOrdersRouter.get('/orders', read, async (req, res) => {
  const q = parse(z.object({
    ...paging, status: z.string().max(20).optional(), payment_status: z.string().max(20).optional(), risk_status: z.string().max(20).optional(),
    q: z.string().trim().max(255).optional(), from: datetime.optional(), to: datetime.optional(),
    invoice: z.enum(['missing']).optional(), // shipped, but no invoice yet
  }), req.query);
  const { rows } = await asStaff(req, (db) => db.query(
    `SELECT o.id, o.order_no, o.status, o.payment_status, o.risk_status, o.currency, o.total, o.created_at, o.user_id, u.email,
            u.first_name || ' ' || u.last_name AS customer, COUNT(*) OVER () AS total_count
     FROM orders o JOIN users u ON u.user_id = o.user_id
     WHERE o.archived_at IS NULL AND ($3::text IS NULL OR o.status = $3) AND ($4::text IS NULL OR o.payment_status = $4)
       AND ($5::text IS NULL OR o.risk_status = $5) AND ($6::text IS NULL OR o.order_no = UPPER($6) OR LOWER(u.email) = LOWER($6))
       AND ($7::timestamptz IS NULL OR o.created_at >= $7) AND ($8::timestamptz IS NULL OR o.created_at < $8)
       AND ($9::text IS NULL OR (o.status IN ('shipped', 'delivered') AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.order_id = o.id)))
     ORDER BY o.id DESC LIMIT $1 OFFSET $2`,
    [q.limit, offset(q), q.status, q.payment_status, q.risk_status, q.q || null, q.from, q.to, q.invoice]));
  res.json(paged(rows, q));
});
adminOrdersRouter.get('/orders/:id', read, async (req, res) => {
  const orderId = idParam(req);
  res.json(await asStaff(req, (db) => readOrder(db, orderId)));
});
/** 'confirmed' follows the money, 'shipped' and 'delivered' follow the parcels. 'returned' = came back undelivered. */
adminOrdersRouter.post('/orders/:id/status', support, async (req, res) => {
  const orderId = idParam(req), b = parse(z.object({ status: z.enum(['processing', 'cancelled', 'returned']) }), req.body);
  res.json(await orderAfter(req, orderId, (db) => updateRow(db, 'orders', 'id', orderId, b, 'id')));
});
adminOrdersRouter.post('/orders/:id/risk', support, async (req, res) => {
  const orderId = idParam(req);
  const b = parse(z.object({ risk_status: z.enum(['clear', 'review', 'approved', 'rejected']), risk_score: z.number().int().min(0).max(100).optional() }), req.body);
  res.json(await orderAfter(req, orderId, (db) => updateRow(db, 'orders', 'id', orderId, b, 'id')));
});
adminOrdersRouter.post('/orders/:id/invoice', read, async (req, res) => {
  const orderId = idParam(req);
  res.status(201).json((await asStaff(req, (db) => db.query('INSERT INTO invoices (order_id) VALUES ($1) RETURNING *', [orderId]))).rows[0]);
});
adminOrdersRouter.get('/orders/:id/invoice', read, async (req, res) => {
  const orderId = idParam(req);
  res.json(one(await asStaff(req, (db) => db.query('SELECT * FROM invoices WHERE order_id = $1', [orderId])), 'Invoice'));
});
/** Drawn anew each time from the stored invoice, which cannot change; no file is kept. */
adminOrdersRouter.get('/orders/:id/invoice.pdf', read, async (req, res) => {
  const orderId = idParam(req);
  const invoice = one(await asStaff(req, (db) => db.query(
    `SELECT i.*, o.order_no, to_char(biz_date(i.issued_at), 'DD Mon YYYY') AS issued_on
     FROM invoices i JOIN orders o ON o.id = i.order_id WHERE i.order_id = $1`, [orderId])), 'Invoice');
  const pdf = await invoicePdf(invoice);
  res.set('Cache-Control', 'no-store').attachment(`${invoice.invoice_no.replaceAll('/', '-')}.pdf`).send(pdf);
});

// ---- Shipments: their dates move the order along ----
const parcel = z.object({
  courier: text(100), tracking_no: text(100).nullish(), cost: money.nullish(), weight_grams: id.nullish(), length_mm: id.nullish(), width_mm: id.nullish(),
  height_mm: id.nullish(), label_url: z.url().max(1000).nullish(), shipped_at: datetime.optional(),
});
adminOrdersRouter.post('/orders/:id/shipments', support, async (req, res) => {
  const orderId = idParam(req), b = parse(parcel, req.body);
  res.status(201).json(await orderAfter(req, orderId, (db) => insertRow(db, 'shipments', { ...b, order_id: orderId }, 'id')));
});
adminOrdersRouter.patch('/shipments/:id', support, async (req, res) => {
  const shipmentId = idParam(req), b = parse(patchOf(parcel.extend({ delivered_at: datetime })), req.body);
  res.json(await asStaff(req, async (db) => {
    const { order_id: orderId } = one(await updateRow(db, 'shipments', 'id', shipmentId, b, 'order_id'), 'Shipment');
    return readOrder(db, orderId);
  }));
});
adminOrdersRouter.delete('/shipments/:id', support, async (req, res) => {
  const shipmentId = idParam(req);
  one(await asStaff(req, (db) => db.query('DELETE FROM shipments WHERE id = $1 RETURNING id', [shipmentId])), 'Shipment');
  res.status(204).end();
});

// ---- Payments ----
/** Money that came straight to the bank. Card and UPI payments are recorded by the Cashfree webhook only. */
adminOrdersRouter.post('/orders/:id/bank-transfer', finance, async (req, res) => {
  const orderId = idParam(req), b = parse(z.object({ amount: money, reference: text(255) }), req.body);
  res.status(201).json(await orderAfter(req, orderId, (db) => db.query(
    `INSERT INTO payments (order_id, method, provider, provider_payment_id, amount, status)
     VALUES ($1, 'bank_transfer', 'bank_transfer', $2, $3, 'captured')`, [orderId, b.reference, b.amount])));
});
/** From the provider's payout report. Can be set once. */
adminOrdersRouter.patch('/payments/:id/settlement', finance, async (req, res) => {
  const paymentId = idParam(req);
  const b = parse(patchOf(z.object({ gateway_fee: money, settled_at: datetime, settled_amount: money, settlement_ref: text(255) })), req.body);
  res.json(one(await asStaff(req, (db) => updateRow(db, 'payments', 'id', paymentId, b)), 'Payment'));
});

// ---- Refunds ----
const REFUND = `SELECT r.*, p.provider, p.provider_order_id, p.order_id, o.currency
  FROM refunds r JOIN payments p ON p.id = r.payment_id JOIN orders o ON o.id = p.order_id WHERE r.id = $1`;
const readRefund = (req, refundId) => asStaff(req, async (db) => one(await db.query(REFUND, [refundId]), 'Refund'));

/** Cashfree and gift cards are paid out at once. A bank transfer stays pending until /complete. */
async function payOut(req, refund) {
  if (refund.provider === 'cashfree') await sendRefund(refund);
  else if (refund.provider === 'internal') {
    await asStaff(req, (db) => db.query("UPDATE refunds SET status = 'succeeded' WHERE id = $1 AND status = 'pending'", [refund.id]));
  }
  return readRefund(req, refund.id);
}
adminOrdersRouter.post('/refunds', finance, async (req, res) => {
  const b = parse(z.object({ payment_id: id, return_id: id.optional(), amount: money, reason: text(1000), override_reason: text(1000).optional() }), req.body);
  // Stored and committed before any money moves; linked to its return first, so the GST is split correctly
  const refund = await asStaff(req, async (db) => {
    const { return_id: returnId, ...data } = b;
    const { rows: [r] } = await insertRow(db, 'refunds', data, 'id');
    if (returnId) await db.query('INSERT INTO return_refunds (refund_id, return_id) VALUES ($1, $2)', [r.id, returnId]);
    return one(await db.query(REFUND, [r.id]));
  });
  res.status(201).json(await payOut(req, refund));
});
adminOrdersRouter.post('/refunds/:id/retry', finance, async (req, res) => {
  const refund = await readRefund(req, idParam(req));
  if (refund.status !== 'pending') throw conflict('NOT_PENDING', `This refund is ${refund.status}`);
  res.json(await payOut(req, refund));
});
adminOrdersRouter.post('/refunds/:id/complete', finance, async (req, res) => {
  const refundId = idParam(req), b = parse(z.object({ status: z.enum(['succeeded', 'failed']), reference: text(255).optional() }), req.body);
  const refund = await readRefund(req, refundId);
  if (['cashfree', 'internal'].includes(refund.provider)) throw badRequest('Only refunds paid by hand are completed by hand');
  if (refund.status !== 'pending') throw conflict('NOT_PENDING', `This refund is ${refund.status}`);
  await asStaff(req, (db) => updateRow(db, 'refunds', 'id', refundId, { status: b.status, provider_refund_id: b.reference }));
  res.json(await readRefund(req, refundId));
});

// ---- Returns ----
const readReturn = async (db, returnId) => {
  const r = one(await db.query('SELECT r.*, o.order_no, o.currency, o.delivered_at FROM returns r JOIN orders o ON o.id = r.order_id WHERE r.id = $1', [returnId]), 'Return');
  r.items = (await db.query(
    `SELECT i.*, oi.sku, oi.product_name, oi.unit_price FROM return_items i JOIN order_items oi ON oi.id = i.order_item_id WHERE i.return_id = $1 ORDER BY i.id`, [returnId])).rows;
  r.refunds = (await db.query('SELECT f.* FROM return_refunds l JOIN refunds f ON f.id = l.refund_id WHERE l.return_id = $1', [returnId])).rows;
  // Never delivered = nothing was sold; the whole payment goes back, see the refunds-owed report
  r.refund_due = r.delivered_at ? (await db.query('SELECT refund_for_return($1) AS due', [returnId])).rows[0].due : null;
  return r;
};
adminOrdersRouter.get('/returns', read, async (req, res) => {
  const q = parse(z.object({ ...paging, status: z.string().max(20).optional() }), req.query);
  const { rows } = await asStaff(req, (db) => db.query(
    `SELECT r.*, o.order_no, COUNT(*) OVER () AS total_count FROM returns r JOIN orders o ON o.id = r.order_id
     WHERE $3::text IS NULL OR r.status = $3 ORDER BY r.id DESC LIMIT $1 OFFSET $2`, [q.limit, offset(q), q.status]));
  res.json(paged(rows, q));
});
adminOrdersRouter.get('/returns/:id', read, async (req, res) => {
  const returnId = idParam(req);
  res.json(await asStaff(req, (db) => readReturn(db, returnId)));
});
adminOrdersRouter.patch('/returns/:id', read, async (req, res) => {
  const returnId = idParam(req);
  const b = parse(patchOf(z.object({
    status: z.enum(['approved', 'rejected', 'cancelled', 'received', 'completed']), return_fee: money, note: text(2000),
    reason: z.enum(['damaged', 'defective', 'wrong_item', 'not_as_described', 'changed_mind', 'undelivered', 'other']),
  })), req.body);
  res.json(await asStaff(req, async (db) => {
    one(await updateRow(db, 'returns', 'id', returnId, b, 'id'), 'Return');
    return readReturn(db, returnId);
  }));
});
/** 'restock' and 'scrap' are final and move the stock; 'refurbish' means decide later. */
adminOrdersRouter.patch('/return-items/:id', support, async (req, res) => {
  const itemId = idParam(req);
  const b = parse(z.object({ disposition: z.enum(['restock', 'refurbish', 'scrap']), inspection_note: text(2000).optional() }), req.body);
  res.json(await asStaff(req, async (db) => {
    const { return_id: returnId } = one(await updateRow(db, 'return_items', 'id', itemId, b, 'return_id'), 'Return item');
    return readReturn(db, returnId);
  }));
});
