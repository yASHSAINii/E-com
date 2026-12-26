import { Router } from 'express';
import { z } from 'zod';
import { asCustomer, asService } from '../db.js';
import { limit } from '../middleware/index.js';
import { badRequest, conflict, notFound, one } from '../lib/errors.js';
import { id, idParam, money, offset, paged, paging, parse, text } from '../lib/validate.js';
import * as cashfree from '../services/cashfree.js';
import { findCart } from './cart.js';

export const ordersRouter = Router();
const ORDER = `id, order_no, status, payment_status, currency, subtotal, shipping_fee, discount, total, tax, shipping_method_id,
  shipping_address, billing_address, expires_at, delivered_at, created_at`;

async function readOrder(db, orderId) {
  const o = one(await db.query(`SELECT ${ORDER} FROM orders WHERE id = $1`, [orderId]), 'Order');
  const all = async (sql) => (await db.query(sql, [orderId])).rows;
  Object.assign(o, one(await db.query(
    'SELECT customer_state, show_confirmation, amount_received, invoice_no FROM v_order_summary WHERE order_id = $1', [orderId])));
  o.items = await all('SELECT id, variant_id, sku, product_name, qty, list_price, unit_price, line_total FROM order_items WHERE order_id = $1 ORDER BY id');
  o.tax_lines = await all('SELECT tax_name, rate, tax_class, taxable_amount, tax_amount FROM order_tax_lines WHERE order_id = $1 ORDER BY id');
  o.payments = await all('SELECT id, method, amount, status, captured_at, created_at FROM payments WHERE order_id = $1 ORDER BY id');
  o.refunds = await all(`SELECT r.id, r.amount, r.return_fee, r.status, r.created_at
    FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE p.order_id = $1 ORDER BY r.id`);
  o.shipments = await all('SELECT id, courier, tracking_no, status, shipped_at, delivered_at FROM shipments WHERE order_id = $1 ORDER BY id');
  o.history = await all('SELECT old_status, new_status, changed_at FROM order_status_history WHERE order_id = $1 ORDER BY id');
  return o;
}

ordersRouter.get('/', async (req, res) => {
  const q = parse(z.object(paging), req.query);
  const { rows } = await asCustomer(req, (db) => db.query(
    `SELECT s.order_id AS id, s.order_no, s.status, s.payment_status, s.customer_state, s.currency, s.total, o.created_at,
            (SELECT SUM(qty)::int FROM order_items i WHERE i.order_id = o.id) AS units, COUNT(*) OVER () AS total_count
     FROM v_order_summary s JOIN orders o ON o.id = s.order_id ORDER BY o.id DESC LIMIT $1 OFFSET $2`, [q.limit, offset(q)]));
  res.json(paged(rows, q));
});

ordersRouter.get('/:id', async (req, res) => {
  const orderId = idParam(req);
  res.json(await asCustomer(req, (db) => readOrder(db, orderId)));
});

/** Checkout. The Idempotency-Key is a UUID the browser makes once per checkout: repeating the call returns the same order. */
ordersRouter.post('/', async (req, res) => {
  const { key } = parse(z.object({ key: z.uuid('send a UUID in the Idempotency-Key header') }), { key: req.get('idempotency-key') });
  const b = parse(z.object({
    shipping_address_id: id, billing_address_id: id.optional(), gstin: z.string().trim().toUpperCase().length(15).optional(),
    shipping_method_id: id, expected_subtotal: money, discount_code: text(50).optional(),
    utm_source: text(100).optional(), utm_medium: text(100).optional(), utm_campaign: text(100).optional(),
  }), req.body);
  const order = await asCustomer(req, async (db) => {
    const { rows } = await db.query(
      `SELECT id, jsonb_strip_nulls(jsonb_build_object('recipient_name', recipient_name, 'line1', line1, 'line2', line2, 'city', city,
              'state', state, 'postal_code', postal_code, 'country_code', country_code, 'ph_no', ph_no)) AS copy
       FROM addresses WHERE id = ANY ($1)`, [[b.shipping_address_id, b.billing_address_id ?? b.shipping_address_id]]);
    const copy = (addressId) => rows.find((r) => r.id === addressId)?.copy;
    const shipping = copy(b.shipping_address_id), billing = copy(b.billing_address_id ?? b.shipping_address_id);
    if (!shipping || !billing) throw notFound('Address');
    const { rows: [{ order_id: orderId }] } = await db.query(
      'SELECT place_order($1, $2, base_currency(), $3, $4, $5, $6, $7, $8) AS order_id',
      [key, await findCart(db, req, res), shipping, b.gstin ? { ...billing, gstin: b.gstin } : billing, b.shipping_method_id,
        b.expected_subtotal, b.discount_code, {
          ip: req.ip, user_agent: req.get('user-agent')?.slice(0, 500),
          utm_source: b.utm_source, utm_medium: b.utm_medium, utm_campaign: b.utm_campaign,
        }]);
    return readOrder(db, orderId);
  });
  res.status(201).json(order);
});

/** Customers may only cancel what is not paid yet; afterwards support does it, since money has to go back. */
ordersRouter.post('/:id/cancel', async (req, res) => {
  const orderId = idParam(req), { userId } = req.auth;
  await asCustomer(req, (db) => readOrder(db, orderId)); // 404 for somebody else's
  await cashfree.syncOrder(orderId);
  // The storefront role cannot change orders, so this runs as the service and checks the owner itself
  const { rowCount } = await asService((db) => db.query(
    `UPDATE orders SET status = 'cancelled' WHERE id = $1 AND user_id = $2 AND status = 'pending' AND payment_status = 'unpaid'`,
    [orderId, userId]), { req, userId });
  if (!rowCount) throw conflict('NOT_CANCELLABLE', 'This order can no longer be cancelled here, please contact support');
  await cashfree.closeUnusedPayments(orderId);
  res.json(await asCustomer(req, (db) => readOrder(db, orderId)));
});

// ---- Paying ----
ordersRouter.post('/:id/gift-card', limit(10, 15), async (req, res) => {
  const orderId = idParam(req), { code } = parse(z.object({ code: text(100) }), req.body);
  await asCustomer(req, (db) => readOrder(db, orderId)); // 404 for somebody else's
  await cashfree.syncOrder(orderId);
  const result = await asCustomer(req, async (db) => {
    const { rows: [r] } = await db.query('SELECT redeem_gift_card($1, $2) AS amount_used', [orderId, code]);
    return { ...r, order: await readOrder(db, orderId) };
  });
  await cashfree.closeUnusedPayments(orderId); // it was for the old amount
  res.json(result);
});
ordersRouter.post('/:id/cashfree', limit(30, 15), async (req, res) => res.json(await cashfree.startPayment(req, idParam(req))));
/** After Cashfree Checkout closes. The webhook does the same, for browsers that never come back. */
ordersRouter.post('/:id/cashfree/verify', limit(60, 15), async (req, res) => {
  const orderId = idParam(req);
  await cashfree.verifyReturn(req, orderId, parse(z.object({ cashfree_order_id: text(50) }), req.body).cashfree_order_id);
  res.json(await asCustomer(req, (db) => readOrder(db, orderId)));
});

ordersRouter.get('/:id/invoice', async (req, res) => {
  const orderId = idParam(req);
  res.json(one(await asCustomer(req, (db) => db.query(
    `SELECT invoice_no, issued_at, seller_name, seller_address, seller_gstin, billing_address, shipping_address, place_of_supply, lines,
            currency, subtotal, shipping_fee, discount, total, tax, tax_breakdown, amount_due FROM invoices WHERE order_id = $1`, [orderId])), 'Invoice'));
});

// ---- Returns ----
const reason = z.enum(['damaged', 'defective', 'wrong_item', 'not_as_described', 'changed_mind', 'other']);
ordersRouter.get('/:id/return-fee', async (req, res) => {
  const orderId = idParam(req), q = parse(z.object({ reason }), req.query);
  res.json((await asCustomer(req, (db) => db.query('SELECT default_return_fee($1, $2) AS return_fee', [orderId, q.reason]))).rows[0]);
});
ordersRouter.get('/:id/returns', async (req, res) => {
  const orderId = idParam(req);
  const { rows } = await asCustomer(req, (db) => db.query(
    `SELECT r.id, r.rma_no, r.status, r.reason, r.note, r.return_fee, r.created_at, r.received_at, r.completed_at,
            (SELECT json_agg(json_build_object('order_item_id', i.order_item_id, 'qty', i.qty)) FROM return_items i WHERE i.return_id = r.id) AS items
     FROM returns r WHERE r.order_id = $1 ORDER BY r.id`, [orderId]));
  res.json({ items: rows });
});
ordersRouter.post('/:id/returns', async (req, res) => {
  const orderId = idParam(req);
  const b = parse(z.object({
    reason, note: text(2000).optional(), items: z.array(z.object({ order_item_id: id, qty: z.number().int().min(1).max(9999) })).min(1).max(100),
  }), req.body);
  const created = await asCustomer(req, async (db) => {
    const { rows: own } = await db.query('SELECT i.id FROM orders o JOIN order_items i ON i.order_id = o.id WHERE o.id = $1', [orderId]);
    if (!own.length) throw notFound('Order');
    if (b.items.some((i) => !own.some((x) => x.id === i.order_item_id))) throw badRequest('An item does not belong to this order');
    const { rows: [r] } = await db.query(
      'INSERT INTO returns (order_id, reason, note) VALUES ($1, $2, $3) RETURNING id, rma_no, status, reason, return_fee', [orderId, b.reason, b.note]);
    for (const i of b.items) await db.query('INSERT INTO return_items (return_id, order_item_id, qty) VALUES ($1, $2, $3)', [r.id, i.order_item_id, i.qty]);
    return r;
  });
  res.status(201).json(created);
});
