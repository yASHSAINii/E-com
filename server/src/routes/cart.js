import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { isProd } from '../config.js';
import { asCustomer } from '../db.js';
import { limit } from '../middleware/index.js';
import { notFound, one } from '../lib/errors.js';
import { country, id, idParam, parse } from '../lib/validate.js';

const COOKIE = 'shop_cart';
const cookie = { httpOnly: true, secure: isProd, sameSite: 'lax', path: '/' };
const uuid = z.uuid();

/** Guests prove their cart with this cookie; row level security reads it as app.cart_id. */
export const loadCart = (req, res, next) => {
  const r = uuid.safeParse(req.cookies[COOKIE]);
  if (r.success) req.cartId = r.data;
  next();
};

/** The cart id, or null. A guest cart is merged into the customer's own one after sign-in. */
export async function findCart(db, req, res) {
  if (!req.auth) return (await db.query('SELECT id FROM carts WHERE id = $1 AND user_id IS NULL', [req.cartId])).rows[0]?.id ?? null;
  const own = (await db.query('SELECT id FROM carts WHERE user_id = $1', [req.auth.userId])).rows[0]?.id ?? null;
  if (!req.cartId) return own;
  const { rows: [guest] } = await db.query('SELECT id FROM carts WHERE id = $1 AND user_id IS NULL FOR UPDATE', [req.cartId]);
  res.clearCookie(COOKIE, cookie);
  if (!guest) return own;
  const target = own ?? (await createCart(db, req, res));
  await db.query(
    `INSERT INTO cart_items (cart_id, variant_id, qty) SELECT $1, variant_id, qty FROM cart_items WHERE cart_id = $2
     ON CONFLICT (cart_id, variant_id) DO UPDATE SET qty = LEAST(cart_items.qty + EXCLUDED.qty, 999)`, [target, guest.id]);
  await db.query('DELETE FROM carts WHERE id = $1', [guest.id]);
  return target;
}

async function createCart(db, req, res) {
  if (req.auth) {
    // DO UPDATE, not DO NOTHING: two first clicks at once must both get the id
    return (await db.query(
      `INSERT INTO carts (user_id) VALUES ($1) ON CONFLICT (user_id) DO UPDATE SET updated_at = now() RETURNING id`, [req.auth.userId])).rows[0].id;
  }
  const cartId = randomUUID();
  await db.query("SELECT set_config('app.cart_id', $1, true)", [cartId]); // before the insert: the policy checks it
  await db.query('INSERT INTO carts (id) VALUES ($1)', [cartId]);
  res.cookie(COOKIE, cartId, { ...cookie, maxAge: 30 * 86400_000 });
  return cartId;
}

export async function readCart(db, cartId) {
  const { rows: items } = await db.query(
    `SELECT i.variant_id, i.qty, v.sku, v.name AS variant_name, p.name AS product_name, p.slug, vp.list_price, vp.price,
            (i.qty * vp.price)::numeric(12,2) AS line_total, vp.price IS NOT NULL AS for_sale,
            COALESCE(v.qty_on_hand >= i.qty, FALSE) AS enough_stock,
            (SELECT file_path FROM product_images im WHERE im.product_id = p.id
             ORDER BY im.variant_id = i.variant_id DESC NULLS LAST, sort_order, im.id LIMIT 1) AS image
     FROM cart_items i LEFT JOIN v_variant_prices vp ON vp.variant_id = i.variant_id
     LEFT JOIN product_variants v ON v.id = i.variant_id LEFT JOIN products p ON p.id = v.product_id
     WHERE i.cart_id = $1 ORDER BY i.added_at, i.variant_id`, [cartId]);
  const { rows: [sum] } = await db.query(
    `SELECT base_currency() AS currency, COALESCE(SUM(i.qty * vp.price), 0)::numeric(12,2) AS subtotal,
            COALESCE(SUM(i.qty::bigint * COALESCE(v.weight_grams, 0)), 0)::bigint AS weight_grams
     FROM cart_items i JOIN v_variant_prices vp ON vp.variant_id = i.variant_id JOIN product_variants v ON v.id = i.variant_id
     WHERE i.cart_id = $1`, [cartId]);
  return { ...sum, items, can_checkout: items.length > 0 && items.every((i) => i.for_sale && i.enough_stock) };
}

export const cartRouter = Router();

cartRouter.get('/', async (req, res) => {
  res.json(await asCustomer(req, async (db) => readCart(db, await findCart(db, req, res))));
});

cartRouter.put('/items/:variantId', async (req, res) => {
  const variantId = idParam(req, 'variantId');
  const { qty } = parse(z.object({ qty: z.number().int().min(1).max(999) }), req.body);
  res.json(await asCustomer(req, async (db) => {
    one(await db.query('SELECT 1 FROM v_variant_prices WHERE variant_id = $1', [variantId]), 'Product');
    const cartId = (await findCart(db, req, res)) ?? (await createCart(db, req, res));
    await db.query(
      `INSERT INTO cart_items (cart_id, variant_id, qty) VALUES ($1, $2, $3)
       ON CONFLICT (cart_id, variant_id) DO UPDATE SET qty = EXCLUDED.qty`, [cartId, variantId, qty]);
    return readCart(db, cartId);
  }));
});

cartRouter.delete('/items/:variantId', async (req, res) => {
  const variantId = idParam(req, 'variantId');
  res.json(await asCustomer(req, async (db) => {
    const cartId = await findCart(db, req, res);
    await db.query('DELETE FROM cart_items WHERE cart_id = $1 AND variant_id = $2', [cartId, variantId]);
    return readCart(db, cartId);
  }));
});

const quotes = (db, countryCode, cart) => db.query('SELECT method_id, name, fee FROM quote_shipping($1, $2, $3, $4) ORDER BY fee',
  [countryCode, cart.subtotal, cart.weight_grams, cart.currency]);

cartRouter.get('/shipping', async (req, res) => {
  const q = parse(z.object({ country: country }), req.query);
  const { rows } = await asCustomer(req, async (db) => quotes(db, q.country, await readCart(db, await findCart(db, req, res))));
  res.json({ items: rows });
});

/** Limited, because it can be used to guess codes. */
cartRouter.post('/discount', limit(20, 15), async (req, res) => {
  const b = parse(z.object({ code: z.string().trim().min(1).max(50), country, shipping_method_id: id }), req.body);
  res.json(await asCustomer(req, async (db) => {
    const cartId = await findCart(db, req, res);
    if (!cartId) throw notFound('Cart');
    const cart = await readCart(db, cartId);
    const quote = (await quotes(db, b.country, cart)).rows.find((r) => r.method_id === b.shipping_method_id);
    if (!quote) throw notFound('Shipping method');
    const { rows: [r] } = await db.query(
      `SELECT d AS discount, ($4::numeric + $5::numeric - d)::numeric(12,2) AS total
       FROM preview_discount_code($1, $2, NULL, $3, $4) d`, [cartId, b.code, cart.currency, quote.fee, cart.subtotal]);
    return { currency: cart.currency, subtotal: cart.subtotal, shipping_fee: quote.fee, ...r };
  }));
});
