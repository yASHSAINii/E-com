// Cashfree Payments. Webhooks and returning browsers are only a signal: what happened is always asked from Cashfree itself.
import { createHmac } from 'node:crypto';
import { config } from '../config.js';
import { asService } from '../db.js';
import { safeEqual } from '../lib/crypto.js';
import { ApiError, badRequest, conflict, notFound } from '../lib/errors.js';
import { toWhatsAppNumber } from '../lib/phone.js';

const API_VERSION = '2026-01-01'; // the one Cashfree's own SDK 6.0.6 sends
const BASE = config.CASHFREE_API_URL ?? `https://${config.CASHFREE_MODE === 'production' ? 'api' : 'sandbox'}.cashfree.com/pg`;
const MINUTE = 60_000;
export const cashfreeOn = !!(config.CASHFREE_CLIENT_ID && config.CASHFREE_CLIENT_SECRET);

class GatewayError extends ApiError {
  constructor(message, httpStatus) {
    super(502, 'PAYMENT_GATEWAY', message);
    this.httpStatus = httpStatus; // undefined = no answer
    // true = Cashfree said no; false = we do not know what happened
    this.definite = httpStatus >= 400 && httpStatus < 500 && ![408, 409, 429].includes(httpStatus);
  }
}

async function call(method, path, body, idempotencyKey) {
  if (!cashfreeOn) throw new ApiError(503, 'PAYMENTS_OFF', 'Online payments are not set up');
  let res, data;
  try {
    res = await fetch(BASE + path, {
      method,
      headers: {
        'content-type': 'application/json', 'x-api-version': API_VERSION, 'x-client-id': config.CASHFREE_CLIENT_ID,
        'x-client-secret': config.CASHFREE_CLIENT_SECRET, ...(idempotencyKey && { 'x-idempotency-key': idempotencyKey }),
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    data = await res.json();
  } catch (err) {
    throw new GatewayError(`Cashfree did not answer: ${err.message}`);
  }
  if (!res.ok) throw new GatewayError(data?.message ?? `Cashfree answered ${res.status}`, res.status);
  return data;
}
/** null when Cashfree does not know it */
const find = (path) => call('GET', path).catch((err) => { if (err.httpStatus === 404) return null; throw err; });
const enc = encodeURIComponent;

// ---- Cashfree's order id: <order_no>-<part of the idempotency key>-<amount> ----
// Opening the page twice gives the same id, a changed rest (gift card) a new one, and the middle part keeps
// databases that share a sandbox account apart. 45 characters at most.
const cfOrderId = (o) => `${o.order_no}-${o.key8}-${o.due.replace('.', '')}`;
async function findOrder(db, cfId) {
  const m = /^(ORD-\d+-\d+)-([0-9a-f]{8})-\d+$/.exec(cfId ?? '');
  if (!m) return null;
  return (await db.query('SELECT id, user_id, currency FROM orders WHERE order_no = $1 AND LEFT(idempotency_key::text, 8) = $2', [m[1], m[2]])).rows[0] ?? null;
}

const PAYABLE = `SELECT o.id, o.order_no, o.currency, o.status, o.created_at, o.expires_at, LEFT(o.idempotency_key::text, 8) AS key8,
    (o.total - COALESCE((SELECT SUM(amount) FROM payments WHERE order_id = o.id AND status = 'captured'), 0)
      + COALESCE((SELECT SUM(r.amount) FROM refunds r JOIN payments p ON p.id = r.payment_id
                  WHERE p.order_id = o.id AND r.status = 'succeeded'), 0))::numeric(12,2)::text AS due,
    u.user_id, u.first_name || ' ' || u.last_name AS name, u.email, COALESCE(u.ph_no, o.shipping_address->>'ph_no') AS phone
  FROM orders o JOIN users u USING (user_id)`;

const session = (cf) => {
  if (cf.order_status !== 'ACTIVE') throw conflict('ORDER_NOT_PAYABLE', 'This payment is already finished or has expired');
  return { payment_session_id: cf.payment_session_id, cashfree_order_id: cf.order_id, mode: config.CASHFREE_MODE };
};

async function payable(orderId, userId) {
  const { rows: [o] } = await asService((db) => db.query(`${PAYABLE} WHERE o.id = $1 AND o.user_id = $2`, [orderId, userId]));
  if (!o) throw notFound('Order');
  if (o.status !== 'pending' || o.expires_at < new Date()) throw conflict('ORDER_NOT_PAYABLE', 'This order can no longer be paid');
  if (Number(o.due) <= 0) throw conflict('NOTHING_DUE', 'Nothing is left to pay on this order');
  return o;
}

/** What the browser needs to open Cashfree Checkout for the rest of this order. */
export async function startPayment(req, orderId) {
  let o = await payable(orderId, req.auth.userId);
  // Never two windows for different amounts: the customer could pay in both
  const unused = await findUnused(orderId);
  if (unused.length) {
    for (const cf of unused) {
      if (!(await closePayment(cf))) throw conflict('PAYMENT_IN_PROGRESS', 'An earlier payment for this order is still being processed. Please wait a moment and try again.');
    }
    o = await payable(orderId, req.auth.userId); // it may have been paid in there
  }
  const phone = toWhatsAppNumber(o.phone);
  if (!phone) throw new ApiError(400, 'PHONE_NEEDED', 'Please add your mobile number to your profile first');

  const cfId = cfOrderId(o), path = `/orders/${enc(cfId)}`;
  const remember = (db) => db.query('INSERT INTO cashfree_orders (id, order_id, amount) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [cfId, o.id, o.due]);
  const existing = await find(path);
  if (existing) {
    await asService(remember);
    return session(existing);
  }

  // Cashfree stops taking money 5 minutes before we give the stock back, so a late payment does not meet a
  // cancelled order. Somebody who starts late gets 20 minutes, but never more than 2 hours in all.
  const latest = +o.created_at + 120 * MINUTE;
  const until = Math.min(Math.max(+o.expires_at - 5 * MINUTE, Date.now() + 20 * MINUTE), latest);
  if (until < Date.now() + 16 * MINUTE) throw conflict('ORDER_NOT_PAYABLE', 'This order can no longer be paid, please order again');
  const { rowCount } = await asService(async (db) => {
    const r = await db.query(
      "UPDATE orders SET expires_at = GREATEST(expires_at, $2) WHERE id = $1 AND status = 'pending' AND expires_at > now()",
      [o.id, new Date(until + 5 * MINUTE)]);
    if (r.rowCount) await remember(db); // before Cashfree makes it, so that none is ever forgotten
    return r;
  });
  if (!rowCount) throw conflict('ORDER_NOT_PAYABLE', 'This order can no longer be paid');

  const name = o.name.replace(/[^A-Za-z0-9 ]+/g, ' ').trim(); // Cashfree refuses special characters
  try {
    return session(await call('POST', '/orders', {
      order_id: cfId, order_amount: Number(o.due), order_currency: o.currency, order_expiry_time: new Date(until).toISOString(),
      customer_details: {
        customer_id: `user${o.user_id}`, customer_email: o.email, ...(name && { customer_name: name }),
        customer_phone: phone.startsWith('91') && phone.length === 12 ? phone.slice(2) : `+${phone}`,
      },
      ...(config.SHOP_URL && { order_meta: { return_url: `${config.SHOP_URL}/orders/${o.id}?cashfree_order_id={order_id}` } }),
    }));
  } catch (err) {
    if (!(err instanceof GatewayError)) throw err;
    const twin = await find(path); // two clicks at once: the other one made it
    if (twin) return session(twin);
    throw err;
  }
}

const METHODS = { net_banking: 'netbanking', bank_transfer: 'bank_transfer', cash: 'bank_transfer', wallet: 'wallet', pay_later: 'wallet', paypal: 'wallet' };
const methodOf = (group = '') => METHODS[group] ?? (group.startsWith('upi') ? 'upi' : 'card');
const STATUSES = { SUCCESS: 'captured', FAILED: 'failed', USER_DROPPED: 'failed', CANCELLED: 'failed', VOID: 'failed' };

/** Copies every payment Cashfree knows for this order. Safe to repeat. Returns false for orders that are not ours. */
async function syncPayments(cfId) {
  const order = await asService((db) => findOrder(db, cfId));
  if (!order) return false;
  const list = await find(`/orders/${enc(cfId)}/payments`);
  await asService(async (db) => {
    for (const p of list ?? []) {
      if (p.payment_currency !== order.currency) throw new Error(`payment ${p.cf_payment_id} is in ${p.payment_currency}, order ${order.id} in ${order.currency}`);
      const status = p.payment_status === 'SUCCESS' && p.is_captured === false ? 'authorized' : STATUSES[p.payment_status] ?? 'pending';
      // payment_amount can include a service fee on top, which is not ours to count
      const amount = Math.min(p.payment_amount, p.order_amount ?? p.payment_amount).toFixed(2);
      await db.query(
        `INSERT INTO payments (order_id, method, provider, provider_payment_id, provider_order_id, amount, status, failure_reason)
         VALUES ($1, $2, 'cashfree', $3, $4, $5, $6, $7)
         ON CONFLICT (provider, provider_payment_id) DO UPDATE
           SET status = EXCLUDED.status, method = EXCLUDED.method, amount = EXCLUDED.amount, failure_reason = EXCLUDED.failure_reason
           WHERE payments.status <> 'captured'`,
        [order.id, methodOf(p.payment_group), String(p.cf_payment_id), cfId, amount, status,
          status === 'failed' ? (p.error_details?.error_description ?? p.payment_message ?? p.payment_status) : null]);
    }
  });
  return true;
}

// ---- Windows that must not be paid in any more ----
/** The order is no longer waiting for money, or for another amount. Cashfree closes them itself within 2 hours. */
const findUnused = async (orderId = null) => (await asService((db) => db.query(
  `SELECT c.id, c.created_at FROM cashfree_orders c JOIN (${PAYABLE}) o ON o.id = c.order_id
   WHERE c.closed_at IS NULL AND c.created_at > now() - INTERVAL '1 day' AND ($1::int IS NULL OR c.order_id = $1)
     AND (o.status <> 'pending' OR c.amount <> o.due::numeric)
   ORDER BY c.created_at LIMIT 200`, [orderId]))).rows;

/** Closes one and copies what was paid in it. False = Cashfree cannot close it yet; the worker tries again. */
async function closePayment({ id, created_at: createdAt }) {
  const path = `/orders/${enc(id)}`;
  let cf = await find(path);
  if (cf?.order_status === 'ACTIVE') {
    cf = await call('PATCH', path, { order_status: 'TERMINATED' }).catch((err) => {
      if (!err.definite) throw err;
      return cf; // somebody is paying at this moment
    });
  }
  await syncPayments(id);
  // Unknown at Cashfree: never made, unless it is being made right now
  const closed = cf ? ['PAID', 'EXPIRED', 'TERMINATED'].includes(cf.order_status) : createdAt < new Date(Date.now() - 10 * MINUTE);
  if (closed) await asService((db) => db.query('UPDATE cashfree_orders SET closed_at = now() WHERE id = $1 AND closed_at IS NULL', [id]));
  return closed || !cf;
}
/** After a gift card or a cancellation; the worker calls it for all orders. A failure is retried by the worker. */
export async function closeUnusedPayments(orderId) {
  if (cashfreeOn) await each(await findUnused(orderId), closePayment);
}
/** Before a gift card or a cancellation: maybe it was just paid and the webhook is late. Check the owner first. */
export async function syncOrder(orderId) {
  if (!cashfreeOn) return;
  const { rows } = await asService((db) => db.query('SELECT id FROM cashfree_orders WHERE order_id = $1 AND closed_at IS NULL', [orderId]));
  await each(rows, (r) => syncPayments(r.id));
}

/** The browser came back from Cashfree. */
export async function verifyReturn(req, orderId, cfId) {
  const order = await asService((db) => findOrder(db, cfId));
  if (order?.id !== orderId || order.user_id !== req.auth.userId) throw notFound('Order');
  await syncPayments(cfId);
}

export async function handleWebhook(rawBody, timestamp, signature) {
  if (!cashfreeOn) throw new ApiError(503, 'PAYMENTS_OFF', 'Online payments are not set up');
  const expected = Buffer.isBuffer(rawBody) && createHmac('sha256', config.CASHFREE_CLIENT_SECRET).update(timestamp ?? '').update(rawBody).digest('base64');
  if (!expected || !safeEqual(expected, signature ?? '')) throw badRequest('Invalid signature');
  const { data, type } = JSON.parse(rawBody);
  if (data?.refund) {
    const r = data.refund;
    if (!(await syncRefund(r.order_id, r.refund_id))) console.warn(`Cashfree refund ${r.refund_id} was not made by this app; record it by hand`);
  } else if (data?.order?.order_id) {
    await syncPayments(data.order.order_id);
  } else {
    console.warn(`Cashfree webhook "${type}" ignored`);
  }
}

// ---- Refunds ----
const refundIdOf = (id) => `refund${id}`;

async function syncRefund(cfId, cfRefundId, known) {
  const id = /^refund(\d{1,9})$/.exec(cfRefundId ?? '')?.[1];
  if (!id || !cfId) return false;
  const r = known ?? await find(`/orders/${enc(cfId)}/refunds/${enc(cfRefundId)}`);
  if (!r) return false;
  const status = { SUCCESS: 'succeeded', CANCELLED: 'failed', FAILED: 'failed' }[r.refund_status] ?? 'pending'; // PENDING, ONHOLD
  return asService(async (db) => {
    const { rows: [row] } = await db.query(
      `SELECT r.id, r.status FROM refunds r JOIN payments p ON p.id = r.payment_id
       WHERE r.id = $1 AND p.provider = 'cashfree' AND p.provider_order_id = $2 FOR UPDATE OF r`, [id, cfId]);
    if (!row) return false;
    if (row.status === 'pending') {
      await db.query('UPDATE refunds SET provider_refund_id = $2, status = $3 WHERE id = $1', [id, String(r.cf_refund_id ?? cfRefundId), status]);
    }
    return true;
  });
}

/** Sends a stored, pending refund. Safe to repeat: the refund id is fixed, and we look for it first. */
export async function sendRefund(refund) {
  const cfId = refund.provider_order_id, refundId = refundIdOf(refund.id);
  let sending = false;
  try {
    let r = await find(`/orders/${enc(cfId)}/refunds/${refundId}`);
    if (!r) {
      sending = true;
      r = await call('POST', `/orders/${enc(cfId)}/refunds`,
        { refund_amount: Number(refund.amount), refund_id: refundId, refund_note: `Order ${cfId}` }, `${cfId}-${refundId}`);
    }
    await syncRefund(cfId, refundId, r);
  } catch (err) {
    if (!(err instanceof GatewayError)) throw err;
    if (!sending || !err.definite) {
      throw new ApiError(502, 'REFUND_UNCLEAR', 'Cashfree did not answer clearly. The refund is saved as pending: retry it later, it will not be paid twice.');
    }
    await asService((db) => db.query("UPDATE refunds SET status = 'failed' WHERE id = $1 AND status = 'pending'", [refund.id]));
    throw new ApiError(502, 'REFUND_REJECTED', `Cashfree refused the refund: ${err.message}`);
  }
}

// ---- Safety net for webhooks that never came ----
/** Asks Cashfree once more just before an unpaid order gives its stock back. */
export async function checkExpiringOrders() {
  if (!cashfreeOn) return;
  const { rows } = await asService((db) => db.query(
    `${PAYABLE} WHERE o.status = 'pending' AND o.expires_at BETWEEN now() AND now() + INTERVAL '3 minutes' LIMIT 200`));
  // Also the windows opened before a gift card changed the amount
  await each(rows, async (o) => { await syncPayments(cfOrderId(o)); await syncOrder(o.id); });
}
export async function checkPendingRefunds() {
  if (!cashfreeOn) return;
  const { rows } = await asService((db) => db.query(
    `SELECT r.id, p.provider_order_id FROM refunds r JOIN payments p ON p.id = r.payment_id
     WHERE p.provider = 'cashfree' AND r.status = 'pending' AND r.created_at < now() - INTERVAL '10 minutes' ORDER BY r.updated_at LIMIT 100`));
  await each(rows, (r) => syncRefund(r.provider_order_id, refundIdOf(r.id)));
}
async function each(rows, fn) {
  for (const r of rows) await fn(r).catch((err) => console.error('Cashfree check failed:', err.message));
}
