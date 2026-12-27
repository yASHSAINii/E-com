import { Router } from 'express';
import { z } from 'zod';
import { asStaff } from '../../db.js';
import { one } from '../../lib/errors.js';
import { country, currency, date, datetime, decimal, email, flag, id, idParam, insertRow, money, offset, paged, paging,
  parse, patchOf, phone, slug, text, updateRow } from '../../lib/validate.js';
import { requireRole } from '../../middleware/index.js';

/**
 * List / read / create / change / delete for tables without rules of their own.
 * The roles repeat the matrix in section 24 of the schema, which enforces them anyway.
 * No zod .default() in these schemas: a PATCH would fill it in and overwrite the stored value.
 */
export function crud({ table, schema, patch = schema, pk = 'id', pkType = id, reads = [], writes = [], order = `${pk} DESC`, filters = [], remove = false }) {
  const r = Router();
  const key = (req) => parse(z.object({ pk: pkType }), { pk: req.params.pk }).pk;
  r.get('/', requireRole(...reads), async (req, res) => {
    const q = parse(z.object({ ...paging, ...Object.fromEntries(filters.map((f) => [f, z.string().max(100).optional()])) }), req.query);
    const used = filters.filter((f) => q[f] !== undefined);
    const { rows } = await asStaff(req, (db) => db.query(
      `SELECT *, COUNT(*) OVER () AS total_count FROM ${table}
       ${used.length ? `WHERE ${used.map((f, i) => `${f}::text = $${i + 3}`).join(' AND ')}` : ''} ORDER BY ${order} LIMIT $1 OFFSET $2`,
      [q.limit, offset(q), ...used.map((f) => q[f])]));
    res.json(paged(rows, q));
  });
  r.get('/:pk', requireRole(...reads), async (req, res) => {
    const k = key(req);
    res.json(one(await asStaff(req, (db) => db.query(`SELECT * FROM ${table} WHERE ${pk} = $1`, [k]))));
  });
  r.post('/', requireRole(...writes), async (req, res) => {
    const b = parse(schema, req.body);
    res.status(201).json((await asStaff(req, (db) => insertRow(db, table, b))).rows[0]);
  });
  if (patch) {
    r.patch('/:pk', requireRole(...writes), async (req, res) => {
      const k = key(req), b = parse(patchOf(patch), req.body);
      res.json(one(await asStaff(req, (db) => updateRow(db, table, pk, k, b))));
    });
  }
  if (remove) {
    r.delete('/:pk', requireRole(...writes), async (req, res) => {
      const k = key(req);
      one(await asStaff(req, (db) => db.query(`DELETE FROM ${table} WHERE ${pk} = $1 RETURNING ${pk}`, [k])));
      res.status(204).end();
    });
  }
  return r;
}

const ALL = ['support', 'finance', 'content'];
const code = z.string().regex(/^[A-Z0-9]{1,10}$/);
const section = z.enum(['cash', 'current', 'fixed', 'long_term', 'equity', 'revenue', 'cogs', 'opex', 'other', 'tax']);
const rate = decimal.refine((r) => Number(r) <= 1, '0.18 means 18%');

export const crudRouter = Router();
const mount = (path, options) => crudRouter.use(path, crud(options));

mount('/categories', { table: 'categories', reads: ALL, writes: ['content'], order: 'name, id', filters: ['parent_id', 'status'], remove: true,
  schema: z.object({ parent_id: id.nullish(), name: text(100), slug: slug.max(120), status: flag.optional() }) });
mount('/shipping-methods', { table: 'shipping_methods', reads: ALL, writes: ['finance'],
  schema: z.object({ name: text(100), description: text(255).nullish(), status: flag.optional() }) });
mount('/shipping-rates', { table: 'shipping_rates', reads: ALL, writes: ['finance'], filters: ['method_id'], remove: true,
  schema: z.object({ method_id: id, country_code: country.nullish(), min_subtotal: money.optional(), max_weight_grams: id.nullish(), fee: money }) });
// Past rates stay: end one with effective_to and add the next
mount('/tax-rates', { table: 'tax_rates', reads: ['support', 'finance'], writes: ['finance'], filters: ['country_code', 'tax_class'], remove: true,
  schema: z.object({ country_code: country, region_code: text(100).nullish(), tax_class: text(30).optional(), tax_name: text(50), rate,
    applies_to_shipping: z.boolean().optional(), effective_from: date, effective_to: date.nullish() }) });
mount('/currency-rates', { table: 'currency_rates', reads: ['support', 'finance'], writes: ['finance'], order: 'effective_on DESC, id DESC', remove: true,
  schema: z.object({ from_currency: currency, to_currency: currency, rate: decimal, effective_on: date, source: text(50).nullish() }) });
mount('/payment-providers', { table: 'payment_providers', pk: 'code', pkType: text(30), reads: ['support', 'finance'], writes: ['finance'],
  schema: z.object({ code: z.string().regex(/^[a-z0-9_]{1,30}$/), name: text(100) }), patch: z.object({ name: text(100) }) });
mount('/templates', { table: 'templates', reads: ['support', 'content'], writes: ['content'],
  schema: z.object({ name: text(255), subject: text(255), body: text(100000) }), patch: z.object({ subject: text(255), body: text(100000) }) });

mount('/suppliers', { table: 'suppliers', reads: ['finance'], writes: ['finance'], filters: ['status'],
  schema: z.object({ name: text(255), email: email.nullish(), ph_no: phone.nullish(), tax_id: text(50).nullish(), country_code: country.nullish(), status: flag.optional() }) });
mount('/supplier-payments', { table: 'supplier_payments', reads: ['finance'], writes: ['finance'], filters: ['supplier_id', 'po_id'], patch: null,
  schema: z.object({ supplier_id: id, po_id: id.nullish(), amount: money, bank_amount: money.nullish(), paid_on: date, reference: text(100).nullish() }) });
mount('/expense-categories', { table: 'expense_categories', reads: ['finance'], writes: ['finance'],
  schema: z.object({ name: text(100), account_code: code, section: z.enum(['cogs', 'opex', 'fixed', 'other', 'tax']) }), patch: null });
// Amounts are in the books at once. Made a mistake? Set voided_at and enter it again.
mount('/expenses', { table: 'expenses', reads: ['finance'], writes: ['finance'], filters: ['category_id'], order: 'incurred_on DESC, id DESC',
  schema: z.object({ category_id: id, amount: money, recoverable_tax: money.optional(), currency, description: text(2000).nullish(), vendor: text(255).nullish(),
    invoice_ref: text(100).nullish(), channel: text(100).nullish(), incurred_on: date, paid_on: date.nullish(), paid_from: z.enum(['bank', 'cash']).optional() }),
  patch: z.object({ description: text(2000).nullable(), vendor: text(255).nullable(), invoice_ref: text(100).nullable(), channel: text(100).nullable(),
    paid_on: date, paid_from: z.enum(['bank', 'cash']), voided_at: datetime }) });
mount('/tax-remittances', { table: 'tax_remittances', reads: ['finance'], writes: ['finance'], patch: null,
  schema: z.object({ country_code: country, region_code: text(100).nullish(), period_start: date, period_end: date, amount: money, paid_on: date, reference: text(100).nullish() }) });
mount('/accounts', { table: 'accounts', pk: 'code', pkType: code, reads: ['finance'], writes: ['finance'], order: 'code', patch: z.object({ name: text(100) }),
  schema: z.object({ code, name: text(100), type: z.enum(['asset', 'liability', 'equity', 'income', 'expense']), section,
    cash_flow: z.enum(['operating', 'investing', 'financing']).optional() }) });
mount('/accounting-periods', { table: 'accounting_periods', reads: ['finance'], writes: ['finance'], order: 'period_start DESC',
  schema: z.object({ period_start: date, period_end: date }), patch: z.object({ status: z.enum(['open', 'closed', 'locked']) }) });

// One row, so not a list
const settings = z.object({ timezone: text(50), legal_name: text(255), address: text(1000), gstin: z.string().length(15), delivery_sac: z.string().regex(/^\d{4,6}$/).nullable(),
  trade_name: text(100).nullable(), phone: text(20).nullable(), email: email.nullable(), bank_name: text(100).nullable(), bank_branch: text(100).nullable(),
  bank_account_no: z.string().regex(/^\d{6,20}$/, 'digits only').nullable(), bank_ifsc: z.string().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'such as ABCD0123456').nullable(),
  last_invoice_no: z.string().regex(/^PHR\/20\d{2}\/\d{1,6}$/, 'such as PHR/2026/111') });
crudRouter.get('/company-settings', requireRole(...ALL), async (req, res) => {
  res.json(one(await asStaff(req, (db) => db.query('SELECT * FROM company_settings'))));
});
crudRouter.patch('/company-settings', requireRole(), async (req, res) => {
  const b = parse(patchOf(settings), req.body);
  res.json(one(await asStaff(req, (db) => updateRow(db, 'company_settings', 'id', true, b))));
});

// ---- Discount codes, with what they are limited to ----
const discount = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{1,50}$/), description: text(255).nullish(), kind: z.enum(['percent', 'fixed', 'free_shipping']),
  value: money.nullish(), currency: currency.nullish(), max_discount: money.nullish(), min_subtotal: money.nullish(), max_uses: id.nullish(),
  max_uses_per_user: id.nullish(), first_order_only: z.boolean().optional(), exclude_sale_items: z.boolean().optional(),
  starts_at: datetime.optional(), ends_at: datetime.nullish(), status: flag.optional(),
});
const targets = z.array(z.union([z.object({ product_id: id }).strict(), z.object({ category_id: id }).strict()])).max(500);
const addTargets = async (db, codeId, list) => {
  for (const t of list) await insertRow(db, 'discount_code_targets', { discount_code_id: codeId, ...t });
};
crudRouter.post('/discount-codes', requireRole('content'), async (req, res) => {
  const { targets: list = [], ...b } = parse(discount.extend({ targets: targets.optional() }), req.body);
  res.status(201).json(await asStaff(req, async (db) => {
    const { rows: [c] } = await insertRow(db, 'discount_codes', b);
    await addTargets(db, c.id, list);
    return { ...c, targets: list };
  }));
});
crudRouter.get('/discount-codes/:id/targets', requireRole(...ALL), async (req, res) => {
  const codeId = idParam(req);
  res.json({ items: (await asStaff(req, (db) => db.query('SELECT product_id, category_id FROM discount_code_targets WHERE discount_code_id = $1', [codeId]))).rows });
});
/** Replaces the list. An empty one makes the code valid for everything. */
crudRouter.put('/discount-codes/:id/targets', requireRole('content'), async (req, res) => {
  const codeId = idParam(req), b = parse(z.object({ targets }), req.body);
  await asStaff(req, async (db) => {
    one(await db.query('SELECT id FROM discount_codes WHERE id = $1 FOR UPDATE', [codeId]), 'Discount code');
    await db.query('DELETE FROM discount_code_targets WHERE discount_code_id = $1', [codeId]);
    await addTargets(db, codeId, b.targets);
  });
  res.status(204).end();
});
mount('/discount-codes', { table: 'discount_codes', reads: ALL, writes: ['content'], filters: ['status', 'code'], schema: discount });
