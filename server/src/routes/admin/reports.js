import { Router } from 'express';
import { z } from 'zod';
import { asStaff } from '../../db.js';
import { forbidden, notFound } from '../../lib/errors.js';
import { date, datetime, id, money, offset, paging, parse, text } from '../../lib/validate.js';
import { newGiftCode } from '../../lib/crypto.js';
import { requireRole } from '../../middleware/index.js';

export const reportsRouter = Router();
const FIN = ['finance'], CARE = ['support', 'finance'], ALL = ['support', 'finance', 'content'];

// name in the URL -> [view, roles besides admin]
const VIEWS = {
  'refunds-owed': ['v_refunds_owed', CARE], 'returns-to-refund': ['v_returns_to_refund', CARE], 'sla-breaches': ['v_sla_breaches', ['support']],
  'fulfillment-time': ['v_fulfillment_time', CARE], 'reorder-alerts': ['v_reorder_alerts', ALL], inventory: ['v_inventory_export', ALL],
  'discount-effectiveness': ['v_discount_effectiveness', ['finance', 'content']],
  'monthly-pnl': ['v_monthly_pnl', FIN], 'accounts-payable': ['v_accounts_payable', FIN], 'books-check': ['v_books_check', FIN],
  'revenue-daily': ['v_revenue_daily', FIN], 'revenue-by-product': ['v_revenue_by_product', FIN], 'revenue-by-category': ['v_revenue_by_category', FIN],
  'revenue-by-channel': ['v_revenue_by_channel', FIN], 'order-profit': ['v_order_profit', FIN], 'shipping-margin': ['v_shipping_margin', FIN],
  'inventory-value': ['v_inventory_value', FIN], 'inventory-turnover': ['v_inventory_turnover', FIN], 'dead-stock': ['v_dead_stock', FIN],
  'customer-value': ['v_customer_value', FIN], 'repeat-rate': ['v_repeat_rate', FIN], 'cohort-retention': ['v_cohort_retention', FIN],
  'acquisition-cost': ['v_acquisition_cost', FIN], 'conversion-funnel': ['v_conversion_funnel', FIN], 'abandoned-carts': ['v_abandoned_carts', FIN],
  'monthly-rates': ['v_monthly_rates', FIN],
};
const PERIOD = { 'income-statement': 'income_statement', 'cash-flow': 'cash_flow', 'tax-report': 'tax_report' };
const AS_OF = { 'balance-sheet': 'balance_sheet', 'trial-balance': 'trial_balance' };

reportsRouter.get('/reports', (req, res) => res.json({
  lists: Object.keys(VIEWS).filter((k) => req.auth.role === 'admin' || VIEWS[k][1].includes(req.auth.role)),
  statements_from_to: Object.keys(PERIOD), statements_as_of: Object.keys(AS_OF),
}));
for (const [name, fn] of Object.entries(PERIOD)) {
  reportsRouter.get(`/reports/${name}`, requireRole('finance'), async (req, res) => {
    const q = parse(z.object({ from: date, to: date }), req.query);
    res.json({ items: (await asStaff(req, (db) => db.query(`SELECT * FROM ${fn}($1, $2)`, [q.from, q.to]))).rows });
  });
}
for (const [name, fn] of Object.entries(AS_OF)) {
  reportsRouter.get(`/reports/${name}`, requireRole('finance'), async (req, res) => {
    const q = parse(z.object({ as_of: date }), req.query);
    res.json({ items: (await asStaff(req, (db) => db.query(`SELECT * FROM ${fn}($1)`, [q.as_of]))).rows });
  });
}
reportsRouter.get('/reports/:name', async (req, res) => {
  if (!Object.hasOwn(VIEWS, req.params.name)) throw notFound('Report');
  const [view, roles] = VIEWS[req.params.name];
  if (req.auth.role !== 'admin' && !roles.includes(req.auth.role)) throw forbidden();
  const q = parse(z.object({ ...paging, limit: z.coerce.number().int().min(1).max(1000).default(100), dir: z.enum(['asc', 'desc']).default('asc') }), req.query);
  const { rows } = await asStaff(req, (db) => db.query(`SELECT * FROM ${view} ORDER BY 1 ${q.dir} NULLS LAST LIMIT $1 OFFSET $2`, [q.limit, offset(q)]));
  res.json({ items: rows, page: q.page, limit: q.limit });
});

const amountLine = z.object({ account: text(10), debit: money.optional(), credit: money.optional() }).refine((l) => !l.debit !== !l.credit, 'either debit or credit');
reportsRouter.post('/journal-entries', requireRole('finance'), async (req, res) => {
  const b = parse(z.object({ date, description: text(500), lines: z.array(amountLine).min(2).max(100) }), req.body);
  const { rows: [r] } = await asStaff(req, (db) => db.query('SELECT post_manual_entry($1, $2, $3) AS id', [b.date, b.description, JSON.stringify(b.lines)]));
  res.status(201).json(r);
});

/** The code is shown once, here: the database keeps only its hash. */
reportsRouter.post('/gift-cards', requireRole('finance'), async (req, res) => {
  const b = parse(z.object({ amount: money, source: z.enum(['sold', 'promotion', 'store_credit']), issued_to: id.optional(), expires_at: datetime.optional() }), req.body);
  const code = newGiftCode();
  const { rows: [r] } = await asStaff(req, (db) => db.query('SELECT issue_gift_card($1, $2, $3, $4, $5) AS id', [code, b.amount, b.source, b.issued_to, b.expires_at]));
  res.status(201).json({ ...r, code });
});
reportsRouter.get('/gift-cards', requireRole(...CARE), async (req, res) => {
  const q = parse(z.object(paging), req.query);
  const { rows } = await asStaff(req, (db) => db.query(
    'SELECT id, last4, source, balance, issued_to, expires_at, status, created_at FROM gift_cards ORDER BY id DESC LIMIT $1 OFFSET $2', [q.limit, offset(q)]));
  res.json({ items: rows, page: q.page, limit: q.limit });
});
reportsRouter.get('/audit-log', requireRole(), async (req, res) => {
  const q = parse(z.object({ ...paging, table_name: text(50).optional(), record_id: text(50).optional() }), req.query);
  const { rows } = await asStaff(req, (db) => db.query(
    `SELECT * FROM audit_log WHERE ($3::text IS NULL OR table_name = $3) AND ($4::text IS NULL OR record_id = $4)
     ORDER BY created_at DESC, id DESC LIMIT $1 OFFSET $2`, [q.limit, offset(q), q.table_name, q.record_id]));
  res.json({ items: rows, page: q.page, limit: q.limit });
});
