import { Router } from 'express';
import { z } from 'zod';
import { asStaff } from '../../db.js';
import { one } from '../../lib/errors.js';
import { datetime, decimal, flag, id, idParam, insertRow, money, offset, paged, paging, parse, patchOf, slug, text, updateRow } from '../../lib/validate.js';
import { requireRole } from '../../middleware/index.js';
import { acceptUpload, IMAGES, removeFiles } from '../../services/files.js';

export const productsRouter = Router();
const read = requireRole('support', 'finance', 'content'), write = requireRole('content');

const product = z.object({
  category_id: id.nullish(), name: text(255), slug, description: text(50000).nullish(), meta_title: text(255).nullish(), meta_description: text(500).nullish(),
  tax_class: text(30).optional(), hsn_code: z.string().regex(/^(\d{4}|\d{6}|\d{8})$/).nullish(), status: flag.optional(),
});
// Stock is not here on purpose: it only changes through stock movements
const variant = z.object({
  sku: text(50), name: text(100).optional(), attributes: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  cost_price: money.nullish(), weight_grams: id.nullish(), reorder_level: z.number().int().min(0).optional(), unit_price: money, sale_price: money.nullish(),
  sale_starts_at: datetime.nullish(), sale_ends_at: datetime.nullish(), status: flag.optional(),
});

productsRouter.get('/products', read, async (req, res) => {
  const q = parse(z.object({ ...paging, q: z.string().trim().max(200).optional(), category_id: id.optional(), status: z.enum(['0', '1']).optional() }), req.query);
  const { rows } = await asStaff(req, (db) => db.query(
    `SELECT p.id, p.name, p.slug, p.category_id, c.name AS category, p.status, p.hsn_code, p.updated_at, v.variants, v.stock, v.price_from,
            COUNT(*) OVER () AS total_count
     FROM products p LEFT JOIN categories c ON c.id = p.category_id
     LEFT JOIN LATERAL (SELECT COUNT(*)::int AS variants, SUM(qty_on_hand)::int AS stock, MIN(unit_price) AS price_from
                        FROM product_variants WHERE product_id = p.id AND deleted_at IS NULL) v ON TRUE
     WHERE p.deleted_at IS NULL AND ($3::text IS NULL OR p.search @@ websearch_to_tsquery('simple', $3)
             OR EXISTS (SELECT 1 FROM product_variants x WHERE x.product_id = p.id AND x.sku = $3))
       AND ($4::int IS NULL OR p.category_id = $4) AND ($5::smallint IS NULL OR p.status = $5)
     ORDER BY p.id DESC LIMIT $1 OFFSET $2`, [q.limit, offset(q), q.q || null, q.category_id, q.status]));
  res.json(paged(rows, q));
});
productsRouter.get('/products/:id', read, async (req, res) => {
  const productId = idParam(req);
  res.json(await asStaff(req, async (db) => {
    const { search, ...p } = one(await db.query('SELECT * FROM products WHERE id = $1', [productId]), 'Product');
    p.variants = (await db.query('SELECT * FROM product_variants WHERE product_id = $1 AND deleted_at IS NULL ORDER BY id', [productId])).rows;
    p.images = (await db.query('SELECT * FROM product_images WHERE product_id = $1 ORDER BY sort_order, id', [productId])).rows;
    p.related = (await db.query('SELECT related_id, kind, sort_order FROM related_products WHERE product_id = $1 ORDER BY sort_order', [productId])).rows;
    return p;
  }));
});
productsRouter.post('/products', write, async (req, res) => {
  const { variants, ...b } = parse(product.extend({ variants: z.array(variant).min(1).max(200) }), req.body);
  res.status(201).json(await asStaff(req, async (db) => {
    const { rows: [{ search, ...p }] } = await insertRow(db, 'products', b);
    p.variants = [];
    for (const v of variants) p.variants.push((await insertRow(db, 'product_variants', { ...v, product_id: p.id })).rows[0]);
    return p;
  }));
});
productsRouter.patch('/products/:id', write, async (req, res) => {
  const productId = idParam(req), b = parse(patchOf(product), req.body);
  const { search, ...p } = one(await asStaff(req, (db) => updateRow(db, 'products', 'id', productId, b)), 'Product');
  res.json(p);
});
/** Discontinued, not deleted: old orders still point at it. */
productsRouter.delete('/products/:id', write, async (req, res) => {
  const productId = idParam(req);
  one(await asStaff(req, (db) => db.query(
    'UPDATE products SET status = 0, deleted_at = now() WHERE id = $1 AND deleted_at IS NULL RETURNING id', [productId])), 'Product');
  res.status(204).end();
});

/** To pick one, e.g. for a purchase order. */
productsRouter.get('/variants', read, async (req, res) => {
  const q = parse(z.object({ ...paging, q: z.string().trim().max(200).optional() }), req.query);
  const { rows } = await asStaff(req, (db) => db.query(
    `SELECT v.id, v.sku, v.name, v.product_id, p.name AS product, v.qty_on_hand, v.cost_price, COUNT(*) OVER () AS total_count
     FROM product_variants v JOIN products p ON p.id = v.product_id
     WHERE v.deleted_at IS NULL AND p.deleted_at IS NULL AND ($3::text IS NULL OR STRPOS(LOWER(v.sku || ' ' || p.name || ' ' || v.name), LOWER($3)) > 0)
     ORDER BY p.name, v.id LIMIT $1 OFFSET $2`, [q.limit, offset(q), q.q || null]));
  res.json(paged(rows, q));
});
productsRouter.post('/products/:id/variants', write, async (req, res) => {
  const productId = idParam(req), b = parse(variant, req.body);
  res.status(201).json((await asStaff(req, (db) => insertRow(db, 'product_variants', { ...b, product_id: productId }))).rows[0]);
});
productsRouter.patch('/variants/:id', write, async (req, res) => {
  const variantId = idParam(req), b = parse(patchOf(variant), req.body);
  res.json(one(await asStaff(req, (db) => updateRow(db, 'product_variants', 'id', variantId, b)), 'Variant'));
});
productsRouter.delete('/variants/:id', write, async (req, res) => {
  const variantId = idParam(req);
  one(await asStaff(req, (db) => db.query(
    'UPDATE product_variants SET status = 0, deleted_at = now() WHERE id = $1 AND deleted_at IS NULL RETURNING id', [variantId])), 'Variant');
  res.status(204).end();
});

/** multipart/form-data: file, and optionally alt_text, variant_id, sort_order. */
productsRouter.post('/products/:id/images', write, async (req, res) => {
  const productId = idParam(req);
  one(await asStaff(req, (db) => db.query('SELECT id FROM products WHERE id = $1', [productId])), 'Product');
  res.status(201).json(await acceptUpload(req, res, { folder: 'products', ownerId: productId, types: IMAGES }, async ({ key }) => {
    const b = parse(z.object({ alt_text: text(255).optional(), variant_id: id.optional(), sort_order: z.coerce.number().int().min(0).max(999).optional() }), req.body);
    return (await asStaff(req, (db) => insertRow(db, 'product_images', { ...b, product_id: productId, file_path: key }))).rows[0];
  }));
});
productsRouter.delete('/images/:id', write, async (req, res) => {
  const imageId = idParam(req);
  const image = one(await asStaff(req, (db) => db.query('DELETE FROM product_images WHERE id = $1 RETURNING file_path', [imageId])), 'Image');
  await removeFiles([image.file_path]);
  res.status(204).end();
});
productsRouter.put('/products/:id/related', write, async (req, res) => {
  const productId = idParam(req);
  const b = parse(z.object({ related: z.array(z.object({ related_id: id, kind: z.enum(['related', 'upsell', 'accessory']).optional() })).max(50) }), req.body);
  await asStaff(req, async (db) => {
    one(await db.query('SELECT id FROM products WHERE id = $1 FOR UPDATE', [productId]), 'Product');
    await db.query('DELETE FROM related_products WHERE product_id = $1', [productId]);
    for (const [i, r] of b.related.entries()) await insertRow(db, 'related_products', { ...r, product_id: productId, sort_order: i });
  });
  res.status(204).end();
});

// ---- Stock ----
productsRouter.get('/variants/:id/stock-movements', read, async (req, res) => {
  const variantId = idParam(req), q = parse(z.object(paging), req.query);
  const { rows } = await asStaff(req, (db) => db.query(
    `SELECT id, delta, reason, unit_cost, total_cost, order_id, purchase_order_item_id, user_id, created_at, COUNT(*) OVER () AS total_count
     FROM stock_movements WHERE variant_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3`, [variantId, q.limit, offset(q)]));
  res.json(paged(rows, q));
});
/** First stock, corrections and damage. Goods from a supplier come in through purchase orders. */
productsRouter.post('/variants/:id/stock-movements', requireRole('finance'), async (req, res) => {
  const variantId = idParam(req);
  const b = parse(z.object({
    delta: z.number().int().refine((n) => n !== 0, 'cannot be 0'), reason: z.enum(['opening', 'adjustment', 'damage']), unit_cost: decimal.optional(),
  }), req.body);
  res.status(201).json(await asStaff(req, async (db) => {
    await db.query('INSERT INTO stock_movements (variant_id, delta, reason, unit_cost) VALUES ($1, $2, $3, $4)', [variantId, b.delta, b.reason, b.unit_cost]);
    return one(await db.query('SELECT id, sku, qty_on_hand, inventory_value, cost_price FROM product_variants WHERE id = $1', [variantId]), 'Variant');
  }));
});

// ---- Purchase orders ----
const finance = requireRole('finance');
const poItem = z.object({ variant_id: id, qty: z.number().int().min(1).max(1000000), unit_cost: money });
const readPo = async (db, poId) => ({
  ...one(await db.query('SELECT po.*, s.name AS supplier FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id WHERE po.id = $1', [poId]), 'Purchase order'),
  items: (await db.query(
    'SELECT i.*, v.sku FROM purchase_order_items i JOIN product_variants v ON v.id = i.variant_id WHERE i.po_id = $1 ORDER BY i.id', [poId])).rows,
});
productsRouter.get('/purchase-orders', finance, async (req, res) => {
  const q = parse(z.object({ ...paging, status: z.string().max(20).optional() }), req.query);
  const { rows } = await asStaff(req, (db) => db.query(
    `SELECT po.*, s.name AS supplier, COUNT(*) OVER () AS total_count FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id
     WHERE $3::text IS NULL OR po.status = $3 ORDER BY po.id DESC LIMIT $1 OFFSET $2`, [q.limit, offset(q), q.status]));
  res.json(paged(rows, q));
});
productsRouter.get('/purchase-orders/:id', finance, async (req, res) => {
  const poId = idParam(req);
  res.json(await asStaff(req, (db) => readPo(db, poId)));
});
productsRouter.post('/purchase-orders', finance, async (req, res) => {
  const { items, ...b } = parse(z.object({
    supplier_id: id, currency: z.string().regex(/^[A-Z]{3}$/), recoverable_tax: money.optional(), expected_on: z.iso.date().optional(), items: z.array(poItem).min(1).max(500),
  }), req.body);
  res.status(201).json(await asStaff(req, async (db) => {
    const { rows: [po] } = await insertRow(db, 'purchase_orders', b);
    for (const i of items) await insertRow(db, 'purchase_order_items', { ...i, po_id: po.id });
    return readPo(db, po.id);
  }));
});
/** 'received' by hand = the rest will never come. */
productsRouter.post('/purchase-orders/:id/status', finance, async (req, res) => {
  const poId = idParam(req), b = parse(z.object({ status: z.enum(['ordered', 'cancelled', 'received']) }), req.body);
  res.json(await asStaff(req, async (db) => {
    one(await updateRow(db, 'purchase_orders', 'id', poId, b), 'Purchase order');
    return readPo(db, poId);
  }));
});
productsRouter.post('/purchase-orders/:id/receive', finance, async (req, res) => {
  const poId = idParam(req), b = parse(z.object({ items: z.array(z.object({ item_id: id, qty: z.number().int().min(1) })).min(1).max(500) }), req.body);
  res.json(await asStaff(req, async (db) => {
    for (const i of b.items) {
      one(await db.query('SELECT id FROM purchase_order_items WHERE id = $1 AND po_id = $2', [i.item_id, poId]), 'Purchase order item');
      await db.query('SELECT receive_purchase($1, $2)', [i.item_id, i.qty]);
    }
    return readPo(db, poId);
  }));
});
