import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { browser, cf, codeFor, customer, handshake, inbox, owner, ses, staff, stop, uploadDir, wa, waWebhook, webhook } from './setup.js';

const ok = (r, status = 200) => { assert.equal(r.status, status, JSON.stringify(r.body)); return r.body; };
const fails = (r, status, code) => { assert.equal(r.status, status, JSON.stringify(r.body)); if (code) assert.equal(r.body.error.code, code); };

let admin, finance, support, content, asha, ravi, shirt, method, address;
after(stop);

before(async () => {
  [admin, finance, support, content] = [await staff('admin'), await staff('finance'), await staff('support'), await staff('content')];
  [asha, ravi] = [await customer('asha', { ph_no: '9876543210', whatsapp_opt_in: true }), await customer('ravi')];
  ok(await admin('PATCH', '/admin/company-settings', { legal_name: 'Test Shop', address: 'Pune', gstin: '27AAPFU0939F1ZV' }));
  for (const [region_code, tax_name, rate] of [['Maharashtra', 'CGST', '0.09'], ['Maharashtra', 'SGST', '0.09'], [null, 'IGST', '0.18']]) {
    ok(await finance('POST', '/admin/tax-rates', { country_code: 'IN', region_code, tax_name, rate, effective_from: '2020-01-01', applies_to_shipping: true }), 201);
  }
  method = ok(await finance('POST', '/admin/shipping-methods', { name: 'Standard' }), 201);
  ok(await finance('POST', '/admin/shipping-rates', { method_id: method.id, fee: '50.00' }), 201);
  const cat = ok(await content('POST', '/admin/categories', { name: 'Clothes', slug: 'clothes' }), 201);
  shirt = ok(await content('POST', '/admin/products', {
    name: 'Blue shirt', slug: 'blue-shirt', category_id: cat.id, hsn_code: '6205',
    variants: [{ sku: 'SH-M', name: 'M', attributes: { size: 'M' }, unit_price: '1180.00' }, { sku: 'SH-L', name: 'L', attributes: { size: 'L' }, unit_price: 1000, sale_price: '900' }],
  }), 201);
  for (const v of shirt.variants) ok(await finance('POST', `/admin/variants/${v.id}/stock-movements`, { delta: 10, reason: 'opening', unit_cost: '400' }), 201);
  address = ok(await asha('POST', '/me/addresses', {
    recipient_name: 'Asha', line1: '1 MG Road', city: 'Pune', state: 'maharashtra', postal_code: '411001', country_code: 'IN', is_default_shipping: true }), 201);
});

async function checkout(b = asha, { qty = 1, variant = 0, addr = address, key = randomUUID(), ...more } = {}) {
  ok(await b('PUT', `/cart/items/${shirt.variants[variant].id}`, { qty }));
  const cart = ok(await b('GET', '/cart'));
  return b('POST', '/orders', { shipping_address_id: addr.id, shipping_method_id: method.id, expected_subtotal: cart.subtotal, ...more }, { 'idempotency-key': key });
}
let payNo = 0;
const cfPay = (id, over = {}) => {
  const p = { cf_payment_id: String(++payNo), order_id: id, order_amount: cf.orders[id].order_amount, payment_amount: cf.orders[id].order_amount,
    payment_currency: 'INR', payment_status: 'SUCCESS', is_captured: true, payment_group: 'upi', ...over };
  (cf.payments[id] ??= []).push(p);
  return p;
};
const hook = (id, secret) => webhook('PAYMENT_SUCCESS_WEBHOOK', { order: { order_id: id }, payment: { payment_status: 'SUCCESS' } }, secret);
async function deliver(order) {
  ok(await support('POST', `/admin/orders/${order.id}/status`, { status: 'processing' }));
  const s = ok(await support('POST', `/admin/orders/${order.id}/shipments`, { courier: 'BlueDart', tracking_no: `T${order.id}`, shipped_at: new Date(Date.now() - 1000).toISOString() }), 201);
  return ok(await support('PATCH', `/admin/shipments/${s.shipments[0].id}`, { delivered_at: new Date().toISOString() }));
}

test('login: wrong passwords lock the account, unverified accounts cannot sign in', async () => {
  const b = browser(), email = 'lock@mail.test';
  ok(await b('POST', '/auth/register', { first_name: 'L', last_name: 'K', email, password: 'right-password' }), 201);
  fails(await b('POST', '/auth/login', { email, password: 'right-password' }), 403, 'EMAIL_NOT_VERIFIED');
  fails(await b('POST', '/auth/register', { first_name: 'L', last_name: 'K', email: 'LOCK@mail.test', password: 'right-password' }), 409, 'EMAIL_TAKEN');
  for (let i = 0; i < 5; i++) fails(await b('POST', '/auth/login', { email, password: 'wrong-password' }), 401);
  fails(await b('POST', '/auth/login', { email, password: 'right-password' }), 401, 'UNAUTHORIZED');
  fails(await b('GET', '/me'), 401);
});

test('codes: five wrong guesses kill a code', async () => {
  const b = browser(), email = 'otp@mail.test';
  ok(await b('POST', '/auth/register', { first_name: 'O', last_name: 'P', email, password: 'right-password' }), 201);
  const code = await codeFor(email), wrong = code === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) fails(await b('POST', '/auth/verify-email', { email, code: wrong }), 400);
  fails(await b('POST', '/auth/verify-email', { email, code }), 400);
});

test('password reset signs out every device; logout works at once', async () => {
  const b = await customer('reset');
  ok(await b('POST', '/auth/forgot-password', { email: b.email }), 202);
  ok(await browser()('POST', '/auth/forgot-password', { email: 'nobody@mail.test' }), 202);
  ok(await browser()('POST', '/auth/reset-password', { email: b.email, code: await codeFor(b.email), password: 'a-new-password' }));
  fails(await b('GET', '/me'), 401);
  ok(await b('POST', '/auth/login', { email: b.email, password: 'a-new-password' }));
  ok(await b('POST', '/auth/change-password', { current_password: 'a-new-password', new_password: 'another-password' }));
  ok(await b('GET', '/me'));
  const stolen = new Map(b.jar);
  ok(await b('POST', '/auth/logout'), 204);
  stolen.forEach((v, k) => b.jar.set(k, v));
  fails(await b('GET', '/me'), 401);
});

test('staff: customers stay out, roles are enforced, the authenticator app replaces mailed codes', async () => {
  fails(await asha('GET', '/admin/orders'), 401);
  fails(await browser()('POST', '/admin/auth/login', { email: asha.email, password: 'customer-password' }), 401);
  fails(await browser()('POST', '/auth/login', { email: 'support@shop.test', password: 'staff-password' }), 403, 'USE_ADMIN_LOGIN');
  fails(await content('GET', '/admin/orders'), 403);
  fails(await support('GET', '/admin/reports/monthly-pnl'), 403);
  fails(await support('POST', '/admin/refunds', { payment_id: 1, amount: '1', reason: 'x' }), 403);
  fails(await admin('PATCH', `/admin/users/${admin.userId}`, { role: 'support' }), 400);

  ok(await admin('POST', '/admin/staff', { first_name: 'New', last_name: 'Hire', email: 'hire@shop.test', role: 'support' }), 201);
  const b = browser(), email = 'hire@shop.test', password = 'hired-password';
  ok(await b('POST', '/admin/auth/accept-invite', { email, code: await codeFor(email), password }));
  let c = ok(await b('POST', '/admin/auth/login', { email, password }));
  assert.equal(c.method, 'email');
  ok(await b('POST', '/admin/auth/verify', { challenge: c.challenge, code: await codeFor(email) }));
  const { secret } = ok(await b('POST', '/admin/auth/totp'));
  const { currentStep, totpAt } = await import('../src/lib/crypto.js');
  const key = Buffer.from([...secret].map((x) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(x).toString(2).padStart(5, '0')).join('').match(/.{8}/g).map((x) => parseInt(x, 2)));
  const step = currentStep(), now = totpAt(key, step), next = totpAt(key, step + 1);
  ok(await b('POST', '/admin/auth/totp/confirm', { code: now }));
  c = ok(await b('POST', '/admin/auth/login', { email, password }));
  assert.equal(c.method, 'totp');
  fails(await browser()('POST', '/admin/auth/verify', { challenge: c.challenge, code: now }), 401); // used already
  ok(await b('POST', '/admin/auth/verify', { challenge: c.challenge, code: next }));
});

test('TOTP matches the RFC 6238 test vectors', async () => {
  const { totpAt } = await import('../src/lib/crypto.js');
  const key = Buffer.from('12345678901234567890');
  assert.equal(totpAt(key, 1), '287082');
  assert.equal(totpAt(key, Math.floor(1111111109 / 30)), '081804');
});

test('CSRF: another site cannot send requests', async () => {
  fails(await asha('PATCH', '/me', { first_name: 'Evil' }, { origin: 'http://evil.test' }), 403);
  ok(await asha('PATCH', '/me', { first_name: 'Asha' }, { origin: 'http://shop.test' }));
});

test('catalogue: filters, prices and hidden products', async () => {
  const b = browser();
  const list = async (q) => ok(await b('GET', `/products?${q}`)).items.length;
  assert.equal(await list('category=clothes&q=shirt'), 1);
  assert.equal(await list('category=shoes'), 0);
  assert.equal(await list(`attributes=${encodeURIComponent('{"size":"L"}')}&max_price=950`), 1);
  assert.equal(await list(`attributes=${encodeURIComponent('{"size":"M"}')}&max_price=950`), 0);
  const p = ok(await b('GET', '/products/blue-shirt'));
  assert.deepEqual(p.variants.map((v) => v.price), ['1180.00', '900.00']);
  assert.ok(!JSON.stringify(p).includes('cost'));
  const hidden = ok(await content('POST', '/admin/products', { name: 'Secret', slug: 'secret', status: 0, variants: [{ sku: 'SEC', unit_price: 1 }] }), 201);
  fails(await b('GET', '/products/secret'), 404);
  fails(await b('PUT', `/cart/items/${hidden.variants[0].id}`, { qty: 1 }), 404);
  fails(await b('GET', '/products?limit=abc'), 400);
});

test('a PATCH changes only what was sent', async () => {
  const p = ok(await content('PATCH', `/admin/products/${shirt.id}`, { meta_title: 'Shirt' }));
  assert.equal(p.hsn_code, '6205');
  assert.equal(p.status, 1);
  fails(await content('PATCH', `/admin/products/${shirt.id}`, {}), 400);
});

test('a guest cart moves into the account at sign-in', async () => {
  const b = browser();
  ok(await b('PUT', `/cart/items/${shirt.variants[0].id}`, { qty: 2 }));
  assert.equal(ok(await b('GET', '/cart')).subtotal, '2360.00');
  assert.equal(ok(await browser()('GET', '/cart')).items.length, 0);
  await customer('guest');
  ok(await b('POST', '/auth/login', { email: 'guest@mail.test', password: 'customer-password' }));
  assert.equal(ok(await b('GET', '/cart')).items[0].qty, 2);
  assert.ok(!b.jar.has('shop_cart'));
});

test('addresses: Indian states are checked, others cannot see them', async () => {
  assert.equal(address.state, 'Maharashtra');
  const bad = { recipient_name: 'A', line1: 'x', city: 'y', state: 'Maharastra', postal_code: '411001', country_code: 'IN' };
  fails(await asha('POST', '/me/addresses', bad), 400);
  fails(await ravi('DELETE', `/me/addresses/${address.id}`), 404);
  fails(await ravi('PUT', `/me/addresses/${address.id}`, { ...bad, state: 'Goa' }), 404);
});

test('checkout, payment, delivery, invoice, return and refund', async () => {
  const key = randomUUID();
  const order = ok(await checkout(asha, { key }), 201);
  assert.equal(order.total, '1230.00');
  assert.equal(order.tax, '187.62'); // 18% contained in 1180 (180.00) and in 50 (7.62)
  const again = ok(await asha('POST', '/orders', { shipping_address_id: address.id, shipping_method_id: method.id, expected_subtotal: '1180.00' }, { 'idempotency-key': key }), 201);
  assert.equal(again.id, order.id);
  fails(await ravi('GET', `/orders/${order.id}`), 404);
  fails(await ravi('POST', `/orders/${order.id}/cashfree`), 404);
  fails(await ravi('POST', `/orders/${order.id}/cancel`), 404);

  // Two clicks at once get the same Cashfree order
  const [a, c] = (await Promise.all([1, 2].map(() => asha('POST', `/orders/${order.id}/cashfree`)))).map((r) => ok(r));
  assert.equal(a.payment_session_id, c.payment_session_id);
  const id = a.cashfree_order_id, sent = cf.orders[id];
  assert.match(id, /^[A-Za-z0-9_-]{3,45}$/);
  assert.equal(sent.order_amount, 1230);
  assert.equal(sent.customer_details.customer_phone, '9876543210');
  assert.equal(sent.customer_details.customer_name, 'Asha O Test');
  assert.equal(sent.order_meta.return_url, `http://shop.test/orders/${order.id}?cashfree_order_id={order_id}`);
  cfPay(id, { payment_status: 'FAILED', payment_group: 'credit_card', payment_message: 'declined' });
  assert.equal(await hook(id), 200);        // the webhook claims success, Cashfree itself says FAILED
  assert.equal(ok(await asha('GET', `/orders/${order.id}`)).status, 'pending');
  cfPay(id, { payment_amount: 1240 });      // with a service fee on top
  assert.equal(await hook(id, 'wrong'), 400);
  assert.equal(ok(await asha('GET', `/orders/${order.id}`)).status, 'pending');
  assert.equal(await hook(id), 200);
  assert.equal(await hook(id), 200);        // repeated
  assert.equal(await hook('ORD-2020-0000000009-00000000-100'), 200); // not ours
  let o = ok(await asha('GET', `/orders/${order.id}`));
  assert.equal(o.status, 'confirmed');
  assert.deepEqual(o.payments.map((x) => x.status), ['failed', 'captured']);
  fails(await asha('POST', `/orders/${order.id}/cancel`), 409, 'NOT_CANCELLABLE');

  const { queueOrderConfirmations } = await import('../src/services/email.js');
  await queueOrderConfirmations();
  assert.equal(await queueOrderConfirmations(), 0);
  assert.ok((await inbox()).some((m) => m.to === asha.email && m.subject.includes(order.order_no) && m.text.includes('INR 1230.00')));

  assert.equal((await deliver(order)).status, 'delivered');
  const missing = async () => ok(await support('GET', '/admin/orders?invoice=missing')).items.map((x) => x.id);
  assert.ok((await missing()).includes(order.id));
  fails(await support('GET', `/admin/orders/${order.id}/invoice.pdf`), 404);
  // No number is given out before the shop knows which ones were used elsewhere
  fails(await support('POST', `/admin/orders/${order.id}/invoice`), 422, 'BUSINESS_RULE');
  fails(await admin('PATCH', '/admin/company-settings', { last_invoice_no: '111' }), 400);
  const { rows: [{ year }] } = await owner.query('SELECT EXTRACT(YEAR FROM biz_date(now()))::int AS year');
  ok(await admin('PATCH', '/admin/company-settings', { last_invoice_no: `PHR/${year}/111`, trade_name: 'Test Drones', bank_name: 'Test Bank', bank_account_no: '000123456', bank_ifsc: 'TEST0123456' }));
  const inv = ok(await support('POST', `/admin/orders/${order.id}/invoice`), 201);
  assert.equal(inv.invoice_no, `PHR/${year}/000112`);
  assert.deepEqual(inv.seller_details, { trade_name: 'Test Drones', bank_name: 'Test Bank', bank_account_no: '000123456', bank_ifsc: 'TEST0123456' });
  assert.ok(!(await missing()).includes(order.id));
  const pdf = await support.file(`/admin/orders/${order.id}/invoice.pdf`);
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.ok(pdf.headers.get('content-disposition').includes(`PHR-${year}-000112.pdf`));
  assert.equal(pdf.bytes.subarray(0, 5).toString(), '%PDF-');
  assert.equal((await content.file(`/admin/orders/${order.id}/invoice.pdf`)).status, 403);
  assert.equal((await asha.file(`/admin/orders/${order.id}/invoice.pdf`)).status, 401);
  assert.equal(ok(await asha('GET', `/orders/${order.id}/invoice`)).lines.length, 2);

  fails(await ravi('POST', `/orders/${order.id}/returns`, { reason: 'other', items: [{ order_item_id: o.items[0].id, qty: 1 }] }), 404);
  const ret = ok(await asha('POST', `/orders/${order.id}/returns`, { reason: 'changed_mind', items: [{ order_item_id: o.items[0].id, qty: 1 }] }), 201);
  assert.equal(ret.return_fee, '50.00');
  ok(await support('PATCH', `/admin/returns/${ret.id}`, { status: 'approved' }));
  const r = ok(await support('PATCH', `/admin/returns/${ret.id}`, { status: 'received' }));
  ok(await support('PATCH', `/admin/return-items/${r.items[0].id}`, { disposition: 'restock' }));
  const done = ok(await support('PATCH', `/admin/returns/${ret.id}`, { status: 'completed' }));
  assert.equal(done.refund_due, '1130.00');
  o = ok(await finance('GET', `/admin/orders/${order.id}`));
  const payment_id = o.payments.find((x) => x.status === 'captured').id;
  fails(await finance('POST', '/admin/refunds', { payment_id, amount: '1180.00', reason: 'too much' }), 422, 'BUSINESS_RULE');

  // Refused by Cashfree: failed. Unclear: stays pending, and the retry does not pay twice.
  const refund = { payment_id, return_id: ret.id, amount: done.refund_due, reason: 'return' };
  cf.refundMode = 'reject';
  fails(await finance('POST', '/admin/refunds', refund), 502, 'REFUND_REJECTED');
  cf.refundMode = 'outage';
  fails(await finance('POST', '/admin/refunds', refund), 502, 'REFUND_UNCLEAR');
  cf.refundMode = 'SUCCESS';
  Object.values(cf.refunds)[0].refund_status = 'SUCCESS';
  const pending = ok(await finance('GET', `/admin/orders/${order.id}`)).refunds.find((x) => x.status === 'pending');
  assert.equal(ok(await finance('POST', `/admin/refunds/${pending.id}/retry`)).status, 'succeeded');
  assert.equal(Object.keys(cf.refunds).length, 1);
  assert.equal(ok(await asha('GET', `/orders/${order.id}`)).payment_status, 'partially_refunded');
  assert.equal(ok(await finance('GET', '/admin/reports/returns-to-refund')).items.length, 0);
});

test('invoice numbers go on by one, also when the last used number is behind', async () => {
  const buyer = await customer('buyer', { ph_no: '9876500000' });
  const issue = async () => {
    const order = ok(await checkout(buyer, { addr: home }), 201);
    const { cashfree_order_id: id } = ok(await buyer('POST', `/orders/${order.id}/cashfree`));
    cfPay(id);
    assert.equal(await hook(id), 200);
    return ok(await support('POST', `/admin/orders/${order.id}/invoice`), 201);
  };
  const home = ok(await buyer('POST', '/me/addresses', { recipient_name: 'Buyer', line1: '1 Road', city: 'Panaji', state: 'Goa', postal_code: '403001', country_code: 'IN' }), 201);
  const first = await issue(), year = first.invoice_no.split('/')[1];
  assert.equal(first.invoice_no, `PHR/${year}/000113`);
  assert.deepEqual([...new Set(first.tax_breakdown.map((t) => t.name))], ['IGST']);
  ok(await admin('PATCH', '/admin/company-settings', { last_invoice_no: `PHR/${year}/5` }));
  assert.equal((await issue()).invoice_no, `PHR/${year}/000114`);
  ok(await admin('PATCH', '/admin/company-settings', { last_invoice_no: `PHR/${year}/200` }));
  assert.equal((await issue()).invoice_no, `PHR/${year}/000201`);
});

test('invoice PDF: GST columns add up to what was charged, amounts in words', async () => {
  const { inWords, splitTax } = await import('../src/services/invoice-pdf.js');
  const lines = Array.from({ length: 3 }, () => ({ tax_rate: 18, tax: 0.03 })).concat({ tax_rate: 5, tax: 1.01 });
  const breakdown = [{ name: 'CGST', rate: 9, amount: 0.05, tax_class: 'a' }, { name: 'SGST', rate: 9, amount: 0.04, tax_class: 'a' },
    { name: 'CGST', rate: 2.5, amount: 0.51, tax_class: 'b' }, { name: 'SGST', rate: 2.5, amount: 0.5, tax_class: 'b' }];
  const r = splitTax(lines, breakdown), total = (n) => r.lines.reduce((a, l) => a + l.split[n].amount, 0);
  assert.deepEqual([r.names, total('CGST'), total('SGST')], [['CGST', 'SGST'], 56, 54]);
  for (const l of r.lines) assert.equal(l.split.CGST.amount + l.split.SGST.amount, Math.round(l.tax * 100));
  assert.equal(inWords(240000), 'Rupees two thousand four hundred only');
  assert.equal(inWords(12345678905), 'Rupees twelve crore thirty-four lakh fifty-six thousand seven hundred eighty-nine and five paise only');
  assert.equal(inWords(0), 'Rupees zero only');
});

test('checkout refuses changed prices, missing stock and other people\'s addresses', async () => {
  fails(await checkout(ravi, { addr: address }), 404);
  fails(await checkout(asha, { expected_subtotal: '1.00' }), 409, 'PRICE_CHANGED');
  fails(await checkout(asha, { qty: 500 }), 409, 'OUT_OF_STOCK');
  ok(await asha('DELETE', `/cart/items/${shirt.variants[0].id}`));
});

test('unpaid orders can be cancelled and give their stock back; so do expired ones', async () => {
  const stock = async () => (await owner.query('SELECT qty_on_hand FROM product_variants WHERE id = $1', [shirt.variants[1].id])).rows[0].qty_on_hand;
  const start = await stock();
  const order = ok(await checkout(asha, { variant: 1, qty: 3 }), 201);
  assert.equal(await stock(), start - 3);
  assert.equal(ok(await asha('POST', `/orders/${order.id}/cancel`)).status, 'cancelled');
  assert.equal(await stock(), start);
  fails(await asha('POST', `/orders/${order.id}/cashfree`), 409, 'ORDER_NOT_PAYABLE');
  const late = ok(await checkout(asha, { variant: 1 }), 201);
  await owner.query("UPDATE orders SET expires_at = now() - INTERVAL '1 minute' WHERE id = $1", [late.id]);
  const { pools } = await import('../src/db.js');
  await pools.service.query('CALL cancel_expired_orders(500)');
  assert.equal(ok(await asha('GET', `/orders/${late.id}`)).status, 'cancelled');
  await pools.service.query('SELECT purge_old_data()');
  await pools.service.query('SELECT refresh_reports()');
});

test('the browser return, and lost webhooks', async () => {
  const order = ok(await checkout(asha, { variant: 1 }), 201);
  const { cashfree_order_id } = ok(await asha('POST', `/orders/${order.id}/cashfree`));
  const verify = (b, body = { cashfree_order_id }) => b('POST', `/orders/${order.id}/cashfree/verify`, body);
  assert.equal(ok(await verify(asha)).status, 'pending');   // came back without paying
  cfPay(cashfree_order_id);
  fails(await verify(ravi), 404);
  fails(await verify(asha, { cashfree_order_id: 'ORD-2020-0000000009-00000000-100' }), 404);
  assert.equal(ok(await verify(asha)).status, 'confirmed');

  // No webhook and no browser: caught just before the order would expire
  const { checkExpiringOrders, checkPendingRefunds } = await import('../src/services/cashfree.js');
  const lost = ok(await checkout(asha, { variant: 1 }), 201);
  cfPay(ok(await asha('POST', `/orders/${lost.id}/cashfree`)).cashfree_order_id);
  await owner.query("UPDATE orders SET expires_at = now() + INTERVAL '1 minute' WHERE id = $1", [lost.id]);
  await checkExpiringOrders();
  const paid = ok(await asha('GET', `/orders/${lost.id}`));
  assert.equal(paid.status, 'confirmed');

  // A refund that takes its time
  ok(await support('POST', `/admin/orders/${lost.id}/status`, { status: 'cancelled' }));
  cf.refundMode = 'PENDING';
  const r = ok(await finance('POST', '/admin/refunds', { payment_id: paid.payments[0].id, amount: paid.total, reason: 'cancelled' }), 201);
  assert.equal(r.status, 'pending');
  cf.refundMode = 'SUCCESS';
  cf.refunds[`refund${r.id}`].refund_status = 'SUCCESS';
  await owner.query("UPDATE refunds SET created_at = now() - INTERVAL '1 hour' WHERE id = $1", [r.id]);
  await checkPendingRefunds();
  assert.equal(ok(await asha('GET', `/orders/${lost.id}`)).payment_status, 'refunded');
});

test('starting to pay late gives more time; no phone number, no payment', async () => {
  const order = ok(await checkout(asha, { variant: 1 }), 201);
  await owner.query("UPDATE orders SET expires_at = now() + INTERVAL '2 minutes' WHERE id = $1", [order.id]);
  const { cashfree_order_id: id } = ok(await asha('POST', `/orders/${order.id}/cashfree`));
  const left = (t) => (new Date(t) - Date.now()) / 60000;
  assert.ok(left(cf.orders[id].order_expiry_time) > 19);
  assert.ok(left(ok(await asha('GET', `/orders/${order.id}`)).expires_at) > 24);
  ok(await asha('POST', `/orders/${order.id}/cancel`));
  const addr = ok(await ravi('POST', '/me/addresses', { recipient_name: 'R', line1: 'x', city: 'Panaji', state: 'Goa', postal_code: '403001', country_code: 'IN' }), 201);
  const o = ok(await checkout(ravi, { variant: 1, addr }), 201);
  fails(await ravi('POST', `/orders/${o.id}/cashfree`), 400, 'PHONE_NEEDED');
  ok(await ravi('POST', `/orders/${o.id}/cancel`));
});

test('WhatsApp: only with consent, once each, with retries and STOP', async () => {
  const w = await import('../src/services/whatsapp.js');
  assert.ok(await w.queueWhatsAppUpdates() >= 4);
  assert.equal(await w.queueWhatsAppUpdates(), 0);
  wa.error = { status: 400, code: 131056, message: 'pair rate limit' };       // temporary
  await w.sendDueWhatsApp();
  assert.equal((await owner.query("SELECT COUNT(*)::int AS n FROM whatsapp_messages WHERE status = 'pending' AND attempts = 1")).rows[0].n > 0, true);
  wa.error = null;
  await owner.query('UPDATE whatsapp_messages SET send_after = now()');
  await w.sendDueWhatsApp();
  const names = wa.sent.map((m) => m.template.name);
  for (const t of ['order_confirmed', 'order_shipped', 'order_delivered', 'refund_sent']) assert.ok(names.includes(t), t);
  const m = wa.sent.find((x) => x.template.name === 'order_shipped');
  assert.equal(m.to, '919876543210');
  assert.equal(m.from, '555');
  assert.equal(m.auth, 'Bearer wa_token');
  assert.deepEqual(m.template.components[0].parameters.map((p) => p.type), ['text', 'text', 'text', 'text']);
  assert.ok(wa.sent.every((x) => x.to === '919876543210')); // ravi never agreed

  const status = async () => (await owner.query("SELECT status, params FROM whatsapp_messages WHERE provider_message_id = 'wamid.1'")).rows[0];
  assert.deepEqual(await status(), { status: 'sent', params: null });
  assert.equal(await waWebhook({ statuses: [{ id: 'wamid.1', status: 'read' }] }), 200);
  assert.equal(await waWebhook({ statuses: [{ id: 'wamid.1', status: 'delivered' }] }), 200); // late
  assert.equal((await status()).status, 'read');
  assert.equal(await waWebhook({ statuses: [{ id: 'wamid.2', status: 'failed', errors: [{ code: 131026, title: 'undeliverable' }] }] }), 200);
  assert.equal(ok(await support('GET', '/admin/whatsapp-messages?status=failed')).items[0].error_message, '131026: undeliverable');

  assert.equal(await waWebhook({ messages: [{ from: '919876543210', text: { body: 'STOP' } }] }, 'wrong'), 400);
  assert.equal(ok(await asha('GET', '/me')).whatsapp_opt_in, true);
  assert.equal(await waWebhook({ messages: [{ from: '919876543210', text: { body: ' Stop ' } }] }), 200);
  assert.equal(ok(await asha('GET', '/me')).whatsapp_opt_in, false);
  assert.equal(ok(await asha('PATCH', '/me', { whatsapp_opt_in: true })).whatsapp_opt_in, true);
  fails(await ravi('PATCH', '/me', { whatsapp_opt_in: true }), 400);
  assert.deepEqual(await handshake('verify-me'), [200, '12345']);
  assert.equal((await handshake('guess'))[0], 403);
});

test('mails go out through SES', async () => {
  const { sendDueEmails } = await import('../src/services/email.js');
  ok(await browser()('POST', '/auth/forgot-password', { email: asha.email }), 202);
  await sendDueEmails();
  const m = ses.find((x) => x.Destination.ToAddresses[0] === asha.email);
  assert.match(m.Content.Simple.Body.Text.Data, /\d{6}/);
  assert.ok(!/\d{6}/.test(m.Content.Simple.Subject.Data));
});

test('discount codes and gift cards, together covering an order', async () => {
  ok(await content('POST', '/admin/discount-codes', { code: 'half', kind: 'percent', value: '50', targets: [{ product_id: shirt.id }] }), 201);
  const card = ok(await finance('POST', '/admin/gift-cards', { amount: '1000', source: 'sold' }), 201);
  ok(await asha('PUT', `/cart/items/${shirt.variants[0].id}`, { qty: 1 }));
  const preview = ok(await asha('POST', '/cart/discount', { code: 'half', country: 'IN', shipping_method_id: method.id }));
  assert.equal(preview.total, '640.00');
  const order = ok(await checkout(asha, { discount_code: 'half' }), 201);
  assert.equal(order.total, '640.00');
  const paid = ok(await asha('POST', `/orders/${order.id}/gift-card`, { code: card.code }));
  assert.equal(paid.amount_used, '640.00');
  assert.equal(paid.order.status, 'confirmed');
  fails(await checkout(asha, { discount_code: 'half' }), 422, 'BUSINESS_RULE');
  // Refund to the gift card
  ok(await support('POST', `/admin/orders/${order.id}/status`, { status: 'cancelled' }));
  const r = ok(await finance('POST', '/admin/refunds', { payment_id: paid.order.payments[0].id, amount: '640.00', reason: 'cancelled' }), 201);
  assert.equal(r.status, 'succeeded');
  assert.equal(ok(await finance('GET', '/admin/gift-cards')).items[0].balance, '1000.00');
});

test('an old payment window cannot be used after a gift card changed the amount', async () => {
  const order = ok(await checkout(asha), 201);
  const old = ok(await asha('POST', `/orders/${order.id}/cashfree`)).cashfree_order_id;
  assert.equal(cf.orders[old].order_amount, 1230);
  const card = ok(await finance('POST', '/admin/gift-cards', { amount: '1000', source: 'sold' }), 201);
  fails(await ravi('POST', `/orders/${order.id}/gift-card`, { code: card.code }), 404);
  fails(await asha('POST', `/orders/${order.id}/gift-card`, { code: 'WRONG' }), 422);
  assert.equal(cf.orders[old].order_status, 'ACTIVE'); // a wrong code changes nothing
  ok(await asha('POST', `/orders/${order.id}/gift-card`, { code: card.code }));
  assert.equal(cf.orders[old].order_status, 'TERMINATED');
  const now = ok(await asha('POST', `/orders/${order.id}/cashfree`)).cashfree_order_id;
  assert.equal(cf.orders[now].order_amount, 230);
  fails(await asha('POST', `/orders/${order.id}/cancel`), 409, 'NOT_CANCELLABLE'); // partly paid
  cfPay(now);
  assert.equal(ok(await asha('POST', `/orders/${order.id}/cashfree/verify`, { cashfree_order_id: now })).status, 'confirmed');
});

test('money paid in an old window is found without a webhook, and shown as owed back', async () => {
  const { checkExpiringOrders, closeUnusedPayments } = await import('../src/services/cashfree.js');
  const order = ok(await checkout(asha), 201);
  const old = ok(await asha('POST', `/orders/${order.id}/cashfree`)).cashfree_order_id;
  const card = ok(await finance('POST', '/admin/gift-cards', { amount: '1000', source: 'sold' }), 201);
  cf.terminateMode = 'refuse'; // the customer is paying in the old window right now
  ok(await asha('POST', `/orders/${order.id}/gift-card`, { code: card.code }));
  fails(await asha('POST', `/orders/${order.id}/cashfree`), 409, 'PAYMENT_IN_PROGRESS');
  cfPay(old);
  cf.orders[old].order_status = 'PAID';
  await owner.query("UPDATE orders SET expires_at = now() + INTERVAL '1 minute' WHERE id = $1", [order.id]);
  await checkExpiringOrders();
  assert.equal(ok(await asha('GET', `/orders/${order.id}`)).status, 'confirmed');
  const owed = async () => ok(await finance('GET', '/admin/reports/refunds-owed')).items.find((x) => x.order_id === order.id)?.amount_owed;
  assert.equal(await owed(), '1000.00');
  const payment = ok(await finance('GET', `/admin/orders/${order.id}`)).payments.find((x) => x.provider === 'cashfree');
  ok(await finance('POST', '/admin/refunds', { payment_id: payment.id, amount: '1000.00', reason: 'paid twice', override_reason: 'overpaid' }), 201);
  assert.equal(await owed(), undefined);
  cf.terminateMode = 'ok';
  await closeUnusedPayments();
  assert.equal((await owner.query('SELECT COUNT(*)::int AS n FROM cashfree_orders WHERE order_id = $1 AND closed_at IS NULL', [order.id])).rows[0].n, 0);
});

test('cancelling: a finished payment wins, otherwise its window is closed', async () => {
  const { closeUnusedPayments } = await import('../src/services/cashfree.js');
  const open = async () => { const o = ok(await checkout(asha), 201); return [o, ok(await asha('POST', `/orders/${o.id}/cashfree`)).cashfree_order_id]; };
  const [paid, paidId] = await open();
  cfPay(paidId);
  fails(await asha('POST', `/orders/${paid.id}/cancel`), 409, 'NOT_CANCELLABLE');
  assert.equal(ok(await asha('GET', `/orders/${paid.id}`)).status, 'confirmed');
  const [mine, mineId] = await open();
  ok(await asha('POST', `/orders/${mine.id}/cancel`));
  assert.equal(cf.orders[mineId].order_status, 'TERMINATED');
  const [theirs, theirsId] = await open();
  const [, waiting] = await open();
  ok(await support('POST', `/admin/orders/${theirs.id}/status`, { status: 'cancelled' }));
  await closeUnusedPayments();
  assert.equal(cf.orders[theirsId].order_status, 'TERMINATED');
  assert.equal(cf.orders[waiting].order_status, 'ACTIVE'); // still being paid
});

test('monitoring: worker, errors and mails can be seen by the right people', async () => {
  const { recordRun } = await import('../src/services/jobs.js');
  assert.equal(ok(await admin('GET', '/admin/system')).worker_running, false);
  await recordRun('emails', 5000);
  await recordRun('purge', 86400_000, new Error('disk full'));
  const s = ok(await admin('GET', '/admin/system'));
  assert.equal(s.worker_running, true);
  assert.deepEqual(s.jobs.map((j) => [j.name, j.failing, j.last_error]), [['purge', true, 'disk full'], ['emails', false, null]]);
  await recordRun('purge', 86400_000);
  assert.ok(ok(await admin('GET', '/admin/system')).jobs.every((j) => !j.failing));
  await owner.query("UPDATE job_runs SET last_run_at = now() - INTERVAL '10 minutes'");
  const c = ok(await content('GET', '/admin/system'));
  assert.deepEqual(c, { worker_running: false });
  fails(await asha('GET', '/admin/system'), 401);

  await owner.query("INSERT INTO error_logs (message, stack_trace, endpoint) SELECT 'boom', 'at x', '/t' FROM generate_series(1, 3)");
  const errors = ok(await admin('GET', '/admin/error-logs?resolved=false'));
  assert.equal(errors.total, 3);
  fails(await support('GET', '/admin/error-logs'), 403);
  ok(await admin('POST', `/admin/error-logs/${errors.items[0].id}/resolve`), 204); // all with this message
  assert.equal(ok(await admin('GET', '/admin/error-logs?resolved=false')).total, 0);
  await owner.query("DELETE FROM error_logs WHERE message = 'boom'");

  const mails = ok(await support('GET', '/admin/email-logs?status=sent'));
  assert.ok(mails.total > 0 && !('payload' in mails.items[0]));
  fails(await finance('GET', '/admin/email-logs'), 403);
});

test('signed-in devices: see them, sign one or all others out', async () => {
  const b = await customer('devices'), second = browser(), third = browser();
  for (const x of [second, third]) ok(await x('POST', '/auth/login', { email: b.email, password: 'customer-password' }, { 'user-agent': 'Phone' }));
  const list = ok(await b('GET', '/auth/sessions')).items;
  assert.equal(list.length, 3);
  assert.equal(list.filter((x) => x.current).length, 1);
  assert.ok(list[0].current && !JSON.stringify(list).includes('jti'));
  fails(await ravi('DELETE', `/auth/sessions/${list[1].id}`), 404);
  ok(await b('DELETE', `/auth/sessions/${list[1].id}`), 204);
  assert.deepEqual((await Promise.all([b, second, third].map((x) => x('GET', '/me')))).map((r) => r.status).sort(), [200, 200, 401]);
  ok(await b('POST', '/auth/sessions/sign-out-others'), 204);
  ok(await b('GET', '/me'));
  assert.equal(ok(await b('GET', '/auth/sessions')).items.length, 1);
  assert.equal(ok(await admin('GET', '/admin/auth/sessions')).items.length, 1);
  fails(await browser()('GET', '/auth/sessions'), 401);
});

test('emails when an order is shipped, delivered and refunded, once each', async () => {
  const { queueOrderUpdates } = await import('../src/services/email.js');
  const about = async (no) => { await queueOrderUpdates(); return (await inbox()).filter((m) => m.subject.includes(no)); };
  const order = ok(await checkout(asha, { variant: 1 }), 201), no = order.order_no;
  await about(no); // earlier tests
  const id = ok(await asha('POST', `/orders/${order.id}/cashfree`)).cashfree_order_id;
  cfPay(id);
  assert.equal(await hook(id), 200);
  ok(await support('POST', `/admin/orders/${order.id}/status`, { status: 'processing' }));
  const parcel = ok(await support('POST', `/admin/orders/${order.id}/shipments`, { courier: 'BlueDart', tracking_no: 'MAIL-1' }), 201).shipments[0];
  assert.deepEqual(await about(no), []); // still being packed
  ok(await support('PATCH', `/admin/shipments/${parcel.id}`, { shipped_at: new Date(Date.now() - 1000).toISOString() }));
  const [shipped, ...more] = await about(no);
  assert.equal(more.length, 0);
  assert.equal(shipped.to, asha.email);
  for (const s of ['on its way', 'BlueDart', 'MAIL-1', `http://shop.test/orders/${order.id}`]) assert.ok(shipped.text.includes(s), s);
  assert.deepEqual(await about(no), []); // only once
  ok(await support('PATCH', `/admin/shipments/${parcel.id}`, { delivered_at: new Date().toISOString() }));
  assert.deepEqual((await about(no)).map((m) => m.subject), [`Your order ${no} was delivered`]);
  const payment = ok(await finance('GET', `/admin/orders/${order.id}`)).payments[0];
  cf.refundMode = 'SUCCESS';
  ok(await finance('POST', '/admin/refunds', { payment_id: payment.id, amount: '100.00', reason: 'scratch' }), 201);
  const [refund] = await about(no);
  assert.ok(refund.text.includes('INR 100.00') && refund.text.includes('working days'));
  assert.ok(![shipped, refund].some((m) => m.text.includes('{{')));
  // What happened before the update is not mailed
  await owner.query("DELETE FROM email_keys WHERE dedup_key LIKE 'order_delivered:%'");
  await owner.query("UPDATE schema_migrations SET applied_at = now() WHERE version = '0004_order_emails'");
  assert.deepEqual(await about(no), []);
});

test('purchase order: receive goods', async () => {
  const s = ok(await finance('POST', '/admin/suppliers', { name: 'Mill' }), 201);
  const po = ok(await finance('POST', '/admin/purchase-orders', { supplier_id: s.id, currency: 'INR', items: [{ variant_id: shirt.variants[0].id, qty: 5, unit_cost: '300' }] }), 201);
  ok(await finance('POST', `/admin/purchase-orders/${po.id}/status`, { status: 'ordered' }));
  assert.equal(ok(await finance('POST', `/admin/purchase-orders/${po.id}/receive`, { items: [{ item_id: po.items[0].id, qty: 2 }] })).status, 'partially_received');
  fails(await finance('POST', `/admin/purchase-orders/${po.id}/receive`, { items: [{ item_id: po.items[0].id, qty: 9 }] }), 400);
});

test('reviews, wishlist, tickets and notifications', async () => {
  const review = ok(await asha('POST', '/me/reviews', { product_id: shirt.id, rating: 5, body: 'Lovely' }), 201);
  assert.ok(review.order_id); // a verified purchase
  fails(await asha('POST', '/me/reviews', { product_id: shirt.id, rating: 4, body: 'Again' }), 409, 'ALREADY_REVIEWED');
  assert.equal(ok(await browser()('GET', `/products/${shirt.id}/reviews`)).total, 0);
  ok(await content('PATCH', `/admin/reviews/${review.id}`, { status: 'approved', reply_body: 'Thanks!' }));
  assert.equal(ok(await browser()('GET', `/products/${shirt.id}/reviews`)).items[0].verified_purchase, true);
  ok(await asha('PUT', `/me/wishlist/${shirt.id}`), 204);
  assert.equal(ok(await asha('GET', '/me/wishlist')).items.length, 1);

  const t = ok(await asha('POST', '/me/tickets', { subject: 'Help', body: 'Where is it?' }), 201);
  fails(await ravi('GET', `/me/tickets/${t.id}`), 404);
  fails(await ravi('POST', `/me/tickets/${t.id}/replies`, { body: 'hi' }), 404);
  ok(await support('PATCH', `/admin/tickets/${t.id}`, { assigned_to: support.userId, status: 'in_progress' }));
  ok(await support('POST', `/admin/tickets/${t.id}/replies`, { body: 'On its way' }), 201);
  assert.equal(ok(await asha('GET', `/me/tickets/${t.id}`)).replies[0].author, 'support');
  await new Promise((r) => setTimeout(r, 200));
  const n = ok(await asha('GET', '/me/notifications')).items[0];
  assert.equal(n.type, 'ticket_reply');
  fails(await ravi('POST', `/me/notifications/${n.id}/read`), 404);
  ok(await asha('POST', `/me/notifications/${n.id}/read`), 204);
});

test('uploads: pictures are cleaned, reviews are moderated, ticket files are private', async () => {
  const { default: sharp } = await import('sharp');
  const photo = await sharp({ create: { width: 2400, height: 1200, channels: 3, background: 'red' } })
    .withExif({ IFD0: { Copyright: 'secret-metadata' }, IFD3: { GPSLatitude: '18/1 31/1 0/1' } }).jpeg().toBuffer();
  assert.ok(photo.includes('secret-metadata'));
  const guest = browser(), onDisk = (key) => existsSync(join(uploadDir, key));

  // Product pictures
  const images = `/admin/products/${shirt.id}/images`;
  fails(await support.upload(images, photo, 'a.jpg'), 403);
  fails(await content.upload('/admin/products/999999/images', photo, 'a.jpg'), 404);
  fails(await content.upload(images, null), 400);
  fails(await content.upload(images, '<script>alert(1)</script>', 'a.jpg'), 415, 'FILE_TYPE');
  fails(await content.upload(images, photo.subarray(0, 200), 'a.jpg'), 400);
  fails(await content.upload(images, Buffer.alloc(11 * 1024 * 1024), 'a.jpg'), 413, 'FILE_TOO_LARGE');
  fails(await content.upload(images, photo, 'a.jpg', { variant_id: '999999' }), 409);
  assert.deepEqual(readdirSync(join(uploadDir, 'products', String(shirt.id))), []); // nothing left behind
  const img = ok(await content.upload(images, photo, 'a.jpg', { alt_text: 'Front', sort_order: '1' }), 201);
  assert.equal(ok(await guest('GET', '/products')).items.find((p) => p.id === shirt.id).image, img.file_path);
  const got = await guest.file(`/files/${img.file_path}`);
  assert.equal(got.status, 200);
  assert.equal(got.headers.get('content-type'), 'image/jpeg');
  assert.equal(got.headers.get('cross-origin-resource-policy'), 'cross-origin');
  const meta = await sharp(got.bytes).metadata();
  assert.deepEqual([meta.width, meta.height, meta.exif], [2000, 1000, undefined]);
  for (const evil of ['/files/products/1/..%2f..%2f..%2fpackage.json', `/files/tickets/1/${randomUUID()}.pdf`, `/files/products/1/${randomUUID()}.jpg`]) {
    assert.equal((await guest.file(evil)).status, 404);
  }
  ok(await content('DELETE', `/admin/images/${img.id}`), 204);
  assert.ok(!onDisk(img.file_path));

  // Review media: ravi's review waits for a moderator
  const review = ok(await ravi('POST', '/me/reviews', { product_id: shirt.id, rating: 4, body: 'Good' }), 201);
  fails(await asha.upload(`/me/reviews/${review.id}/media`, photo, 'a.jpg'), 404);
  fails(await ravi.upload(`/me/reviews/${review.id}/media`, '%PDF-1.7 something', 'a.pdf'), 415);
  const media = ok(await ravi.upload(`/me/reviews/${review.id}/media`, photo, 'a.jpg'), 201);
  assert.equal((await guest.file(`/files/${media.file_path}`)).status, 404);
  assert.equal((await asha.file(`/files/${media.file_path}`)).status, 404);
  assert.equal((await ravi.file(`/files/${media.file_path}`)).status, 200);
  assert.equal((await content.file(`/admin/reviews/${review.id}/media/${media.id}`)).status, 200);
  ok(await content('PATCH', `/admin/reviews/${review.id}`, { status: 'approved' }));
  assert.equal((await guest.file(`/files/${media.file_path}`)).status, 200);
  fails(await ravi.upload(`/me/reviews/${review.id}/media`, photo, 'b.jpg'), 409, 'ALREADY_MODERATED');
  ok(await ravi('DELETE', `/me/reviews/${review.id}`), 204);
  assert.ok(!onDisk(media.file_path));

  // Ticket files
  const t = ok(await asha('POST', '/me/tickets', { subject: 'Torn', body: 'See file' }), 201);
  const pdf = Buffer.from('%PDF-1.7 my bank details');
  fails(await ravi.upload(`/me/tickets/${t.id}/media`, pdf, 'x.pdf'), 404);
  const f = ok(await asha.upload(`/me/tickets/${t.id}/media`, pdf, 'बिल.pdf'), 201);
  assert.equal(f.original_filename, 'बिल.pdf');
  const mine = await asha.file(`/me/tickets/${t.id}/media/${f.id}`);
  assert.deepEqual(mine.bytes, pdf);
  assert.match(mine.headers.get('content-disposition'), /^attachment/);
  assert.equal((await ravi.file(`/me/tickets/${t.id}/media/${f.id}`)).status, 404);
  assert.equal((await content.file(`/admin/tickets/${t.id}/media/${f.id}`)).status, 403);
  assert.deepEqual((await support.file(`/admin/tickets/${t.id}/media/${f.id}`)).bytes, pdf);
  const { replies: [reply] } = ok(await support('POST', `/admin/tickets/${t.id}/replies`, { body: 'Here is a label' }), 201);
  fails(await asha.upload(`/me/tickets/${t.id}/media`, pdf, 'x.pdf', { reply_id: String(reply.id) }), 404); // not her reply
  ok(await support.upload(`/admin/tickets/${t.id}/media`, pdf, 'label.pdf', { reply_id: String(reply.id) }), 201);
  assert.equal(ok(await asha('GET', `/me/tickets/${t.id}`)).media.length, 2);
  assert.deepEqual(readdirSync(join(uploadDir, 'tmp')), []);
});

test('every admin list and report answers, and the books balance', async () => {
  const lists = ['whatsapp-messages', 'users', 'reviews', 'tickets', 'products', 'purchase-orders', 'orders', 'returns', 'categories', 'shipping-methods', 'shipping-rates', 'tax-rates',
    'currency-rates', 'payment-providers', 'templates', 'suppliers', 'supplier-payments', 'expense-categories', 'expenses', 'tax-remittances', 'accounts',
    'accounting-periods', 'discount-codes', 'gift-cards', 'audit-log', 'notifications', 'company-settings', `variants/${shirt.variants[0].id}/stock-movements`];
  for (const l of lists) ok(await admin('GET', `/admin/${l}`));
  const r = ok(await admin('GET', '/admin/reports'));
  for (const l of r.lists) ok(await admin('GET', `/admin/reports/${l}?dir=desc`));
  assert.equal(ok(await finance('GET', `/admin/variants?q=${shirt.variants[0].sku.toLowerCase()}`)).items[0].product_id, shirt.id);
  fails(await asha('GET', '/admin/variants'), 401);
  for (const l of r.statements_from_to) ok(await admin('GET', `/admin/reports/${l}?from=2020-01-01&to=2099-12-31`));
  for (const l of r.statements_as_of) ok(await admin('GET', `/admin/reports/${l}?as_of=2099-12-31`));
  const tb = ok(await admin('GET', '/admin/reports/trial-balance?as_of=2099-12-31')).items;
  const sum = (k) => tb.reduce((n, x) => n + Math.round(Number(x[k]) * 100), 0);
  assert.ok(sum('debit') > 0);
  assert.equal(sum('debit'), sum('credit'));
  console.log('books-check:', JSON.stringify(ok(await admin('GET', '/admin/reports/books-check')).items));
  const cats = ok(await finance('GET', '/admin/expense-categories')).items;
  const e = ok(await finance('POST', '/admin/expenses', { category_id: cats[0].id, amount: '100', currency: 'INR', incurred_on: '2026-01-05' }), 201);
  assert.equal(e.incurred_on, '2026-01-05');
  ok(await finance('PATCH', `/admin/expenses/${e.id}`, { paid_on: '2026-01-06' }));
  ok(await finance('POST', '/admin/journal-entries', { date: '2026-01-01', description: 'Capital', lines: [{ account: '1000', debit: '500' }, { account: '3000', credit: '500' }] }), 201);
});

test('no unexpected errors were logged', async () => {
  const { rows } = await owner.query('SELECT message, endpoint FROM error_logs');
  assert.deepEqual(rows, []);
});
