import { Router } from 'express';
import { z } from 'zod';
import { asCustomer } from '../db.js';
import { one } from '../lib/errors.js';
import { REGIONS } from '../lib/regions.js';
import { idParam, money, offset, paged, paging, parse } from '../lib/validate.js';

export const catalogRouter = Router();

catalogRouter.get('/categories', async (req, res) => {
  const { rows } = await asCustomer(req, (db) => db.query('SELECT id, parent_id, name, slug FROM v_visible_categories ORDER BY name'));
  res.json({ items: rows });
});

const SORTS = {
  newest: 'p.created_at DESC, p.id DESC', price_asc: 'v.price_from, p.id', price_desc: 'v.price_from DESC, p.id', name: 'p.name, p.id',
};
const bool = z.enum(['true', 'false']).transform((v) => v === 'true');
const listQuery = z.object({
  ...paging, q: z.string().trim().max(200).optional(), category: z.string().max(120).optional(),
  min_price: money.optional(), max_price: money.optional(), in_stock: bool.optional(), on_sale: bool.optional(),
  /** e.g. attributes={"size":"M"} */
  attributes: z.string().max(500).transform((s, ctx) => {
    try { return z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).parse(JSON.parse(s)); }
    catch { ctx.addIssue({ code: 'custom', message: 'must be a JSON object' }); return z.NEVER; }
  }).optional(),
  sort: z.enum(Object.keys(SORTS)).default('newest'),
});

catalogRouter.get('/products', async (req, res) => {
  const q = parse(listQuery, req.query);
  const args = [];
  const arg = (v) => `$${args.push(v)}`;
  const where = [], variant = [];
  if (q.q) where.push(`p.search @@ websearch_to_tsquery('simple', ${arg(q.q)})`);
  if (q.category) {
    where.push(`p.category_id IN (WITH RECURSIVE tree AS (
      SELECT id FROM v_visible_categories WHERE slug = ${arg(q.category)}
      UNION SELECT c.id FROM v_visible_categories c JOIN tree ON c.parent_id = tree.id) SELECT id FROM tree)`);
  }
  // All of these must hold for one and the same variant
  if (q.min_price) variant.push(`vp.price >= ${arg(q.min_price)}`);
  if (q.max_price) variant.push(`vp.price <= ${arg(q.max_price)}`);
  if (q.attributes) variant.push(`pv.attributes @> ${arg(JSON.stringify(q.attributes))}`);
  if (q.in_stock) variant.push('pv.qty_on_hand > 0');
  if (q.on_sale) variant.push('vp.on_sale');
  const { rows } = await asCustomer(req, (db) => db.query(
    `WITH page AS (
       SELECT p.id, p.name, p.slug, p.category_id, v.*, COUNT(*) OVER () AS total_count, ROW_NUMBER() OVER (ORDER BY ${SORTS[q.sort]}) AS pos
       FROM products p CROSS JOIN LATERAL (
         SELECT MIN(vp.price) AS price_from, MAX(vp.price) AS price_to, MIN(vp.list_price) AS list_price_from,
                BOOL_OR(vp.on_sale) AS on_sale, BOOL_OR(pv.qty_on_hand > 0) AS in_stock
         FROM v_variant_prices vp JOIN product_variants pv ON pv.id = vp.variant_id
         WHERE ${['vp.product_id = p.id', ...variant].join(' AND ')}
       ) v
       WHERE ${['v.price_from IS NOT NULL', ...where].join(' AND ')}
       ORDER BY pos LIMIT ${arg(q.limit)} OFFSET ${arg(offset(q))}
     )
     SELECT page.*, r.rating, COALESCE(r.review_count, 0)::int AS review_count,
            (SELECT file_path FROM product_images i WHERE i.product_id = page.id ORDER BY sort_order, id LIMIT 1) AS image
     FROM page LEFT JOIN v_product_rating r ON r.product_id = page.id ORDER BY pos`, args));
  res.json(paged(rows.map(({ pos, ...r }) => r), q));
});

catalogRouter.get('/products/:slug', async (req, res) => {
  const product = await asCustomer(req, async (db) => {
    const p = one(await db.query(
      `SELECT p.id, p.name, p.slug, p.description, p.category_id, p.meta_title, p.meta_description,
              r.rating, r.review_count::int AS review_count
       FROM products p LEFT JOIN v_product_rating r ON r.product_id = p.id WHERE p.slug = $1`, [req.params.slug]), 'Product');
    p.variants = (await db.query(
      `SELECT v.id, v.sku, v.name, v.attributes, v.weight_grams, v.qty_on_hand AS available, vp.list_price, vp.price, vp.on_sale,
              CASE WHEN vp.on_sale THEN v.sale_ends_at END AS sale_ends_at
       FROM product_variants v JOIN v_variant_prices vp ON vp.variant_id = v.id WHERE v.product_id = $1 ORDER BY v.id`, [p.id])).rows;
    p.images = (await db.query(
      'SELECT id, variant_id, file_path, alt_text FROM product_images WHERE product_id = $1 ORDER BY sort_order, id', [p.id])).rows;
    p.related = (await db.query(
      `SELECT p.id, p.name, p.slug, rp.kind, (SELECT MIN(price) FROM v_variant_prices vp WHERE vp.product_id = p.id) AS price_from
       FROM related_products rp JOIN products p ON p.id = rp.related_id WHERE rp.product_id = $1 ORDER BY rp.sort_order`, [p.id])).rows;
    return p;
  });
  res.json(product);
});

catalogRouter.get('/products/:id/reviews', async (req, res) => {
  const id = idParam(req), q = parse(z.object(paging), req.query);
  const { rows } = await asCustomer(req, (db) => db.query(
    `SELECT *, COUNT(*) OVER () AS total_count FROM v_public_reviews WHERE product_id = $1
     ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3`, [id, q.limit, offset(q)]));
  res.json(paged(rows, q));
});

/** For the state drop-down: addresses must use exactly these names. */
catalogRouter.get('/regions/:country', (req, res) => res.json({ items: REGIONS[req.params.country.toUpperCase()] ?? [] }));
