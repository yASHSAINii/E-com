// Builds a throw-away database from db/schema.sql on every run. Needs a superuser on a TEST server:
//   TEST_ADMIN_URL=postgres://postgres:postgres@localhost:5432/postgres npm test
import { createHmac } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import pg from 'pg';

const ADMIN = process.env.TEST_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
const DB = 'ecommerce_api_test';
const url = (user) => { const u = new URL(ADMIN); u.pathname = DB; if (user) { u.username = user; u.password = 'test'; } return u.href; };

const root = new pg.Client(ADMIN);
await root.connect();
await root.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await root.query(`CREATE DATABASE ${DB}`);
export const owner = new pg.Client(url());
await owner.connect();
for (const f of ['schema.sql', '0002_cashfree_whatsapp.sql', '0003_payments_and_monitoring.sql', '0004_order_emails.sql', '0005_invoice_pdf.sql']) await owner.query(readFileSync(new URL(`../db/${f}`, import.meta.url), 'utf8'));
for (const [login, group] of [['test_customer', 'shop_customer'], ['test_staff', 'shop_staff'], ['test_service', 'shop_service']]) {
  await root.query(`DO $$ BEGIN CREATE ROLE ${login} LOGIN PASSWORD 'test' IN ROLE ${group}; EXCEPTION WHEN duplicate_object THEN NULL; END $$`);
}
await root.end();

// ---- Stand-ins for Cashfree, WhatsApp and SES ----
export const cf = { orders: {}, payments: {}, refunds: {}, refundMode: 'SUCCESS', terminateMode: 'ok', seen: [] };
export const wa = { sent: [], error: null };
export const ses = [];
const fake = createServer(async (req, res) => {
  let raw = '';
  for await (const c of req) raw += c;
  const body = raw ? JSON.parse(raw) : {}, [top, id, sub, subId] = new URL(req.url, 'http://x').pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const send = (status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
  if (top === 'v24.0') {
    if (wa.error) return send(wa.error.status, { error: wa.error });
    wa.sent.push({ from: id, auth: req.headers.authorization, ...body });
    return send(200, { messages: [{ id: `wamid.${wa.sent.length}` }] });
  }
  if (top === 'v2') { ses.push(body); return send(200, { MessageId: 'm1' }); }
  if (req.headers['x-client-secret'] !== 'cf_secret' || req.headers['x-api-version'] !== '2026-01-01') return send(401, { message: 'authentication Failed' });
  if (req.method === 'POST' && !id) {
    if (cf.orders[body.order_id]) return send(409, { message: 'order with same id is already present' });
    cf.orders[body.order_id] = { ...body, order_status: 'ACTIVE', payment_session_id: `session_${body.order_id}` };
    return send(200, cf.orders[body.order_id]);
  }
  if (!cf.orders[id]) return send(404, { message: 'order not found' });
  if (!sub && req.method === 'PATCH') {
    if (cf.terminateMode === 'refuse') return send(400, { message: 'a transaction is in progress' });
    cf.orders[id].order_status = body.order_status;
  }
  if (!sub) return send(200, cf.orders[id]);
  if (sub === 'payments') return send(200, cf.payments[id] ?? []);
  if (req.method === 'GET') return cf.refunds[subId] ? send(200, cf.refunds[subId]) : send(404, { message: 'refund not found' });
  if (cf.refundMode === 'reject') return send(400, { message: 'insufficient balance' });
  if (cf.refunds[body.refund_id]) return send(409, { message: 'refund already exists' });
  cf.refunds[body.refund_id] = { ...body, cf_refund_id: `cfr_${body.refund_id}`, order_id: id, refund_status: cf.refundMode === 'outage' ? 'PENDING' : cf.refundMode };
  return cf.refundMode === 'outage' ? send(500, {}) : send(200, cf.refunds[body.refund_id]);
}).listen(0);
await new Promise((r) => fake.once('listening', r));
const fakeUrl = `http://localhost:${fake.address().port}`;

export const uploadDir = mkdtempSync(join(tmpdir(), 'shop-uploads-'));
Object.assign(process.env, {
  UPLOAD_DIR: uploadDir,
  NODE_ENV: 'test', CORS_ORIGINS: 'http://shop.test',
  DATABASE_URL_CUSTOMER: url('test_customer'), DATABASE_URL_STAFF: url('test_staff'), DATABASE_URL_SERVICE: url('test_service'),
  JWT_SECRET: 'j'.repeat(40), OTP_SECRET: 'o'.repeat(40), TOTP_ENCRYPTION_KEY: 'ab'.repeat(32),
  CASHFREE_CLIENT_ID: 'cf_id', CASHFREE_CLIENT_SECRET: 'cf_secret', CASHFREE_API_URL: fakeUrl, SHOP_URL: 'http://shop.test/',
  WHATSAPP_PHONE_NUMBER_ID: '555', WHATSAPP_ACCESS_TOKEN: 'wa_token', WHATSAPP_APP_SECRET: 'wa_secret', WHATSAPP_VERIFY_TOKEN: 'verify-me',
  WHATSAPP_API_VERSION: 'v24.0', WHATSAPP_API_URL: fakeUrl,
  SES_REGION: 'ap-south-1', SES_ENDPOINT: fakeUrl, AWS_ACCESS_KEY_ID: 'x', AWS_SECRET_ACCESS_KEY: 'y',
});
const { app } = await import('../src/app.js');
const { closePools } = await import('../src/db.js');
const { sendDueEmails } = await import('../src/services/email.js');
const server = app.listen(0);
await new Promise((r) => server.once('listening', r));
const base = `http://localhost:${server.address().port}/api/v1`;

export const stop = async () => {
  server.closeAllConnections(); server.close(); fake.closeAllConnections(); fake.close();
  await closePools(); await owner.end();
  rmSync(uploadDir, { recursive: true });
};

/** A browser: keeps its cookies. call(method, path, body) -> { status, body } */
export function browser() {
  const jar = new Map();
  const call = async (method, path, body, headers = {}) => {
    const res = await fetch(base + path, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { 'content-type': 'application/json', cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...headers },
    });
    for (const c of res.headers.getSetCookie()) {
      const [k, v] = c.split(';')[0].split('=');
      if (v) jar.set(k, v); else jar.delete(k);
    }
    const t = await res.text();
    return { status: res.status, body: t ? JSON.parse(t) : null };
  };
  const cookies = () => ({ cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') });
  call.upload = async (path, bytes, name, fields = {}) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    if (bytes) form.set('file', new Blob([bytes], { type: 'image/jpeg' }), name);
    const res = await fetch(base + path, { method: 'POST', body: form, headers: cookies() });
    return { status: res.status, body: await res.json() };
  };
  call.file = async (path) => {
    const res = await fetch(base + path, { headers: cookies() });
    return { status: res.status, headers: res.headers, bytes: Buffer.from(await res.arrayBuffer()) };
  };
  call.jar = jar;
  return call;
}

/** Sends the queue like the worker does; returns the mails. */
export const inbox = async () => { const mails = []; await sendDueEmails(async (m) => mails.push(m)); return mails; };
export const codeFor = async (to) => (await inbox()).filter((m) => m.to === to).at(-1)?.text.match(/\d{6}/)[0];

const hmac = (secret, data, enc) => createHmac('sha256', secret).update(data).digest(enc);
const post = async (path, raw, headers) => (await fetch(`${base}/webhooks/${path}`, { method: 'POST', body: raw, headers })).status;
export function webhook(type, data, secret = 'cf_secret') {
  const raw = JSON.stringify({ type, data }), ts = String(Date.now());
  return post('cashfree', raw, { 'x-webhook-timestamp': ts, 'x-webhook-signature': hmac(secret, ts + raw, 'base64') });
}
export function waWebhook(value, secret = 'wa_secret') {
  const raw = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'messages', value }] }] });
  return post('whatsapp', raw, { 'x-hub-signature-256': `sha256=${hmac(secret, raw, 'hex')}` });
}
export const handshake = async (token) => {
  const r = await fetch(`${base}/webhooks/whatsapp?hub.mode=subscribe&hub.challenge=12345&hub.verify_token=${token}`);
  return [r.status, await r.text()];
};

export async function staff(role) {
  const mail = `${role}@shop.test`;
  const { hashPassword } = await import('../src/lib/crypto.js');
  const { rows: [u] } = await owner.query(
    `INSERT INTO users (first_name, last_name, email, role, email_verified) VALUES ($1, 'Staff', $2, $1, TRUE) RETURNING user_id`, [role, mail]);
  await owner.query('INSERT INTO auth (user_id, password_hash) VALUES ($1, $2)', [u.user_id, await hashPassword('staff-password')]);
  const b = browser();
  const { body } = await b('POST', '/admin/auth/login', { email: mail, password: 'staff-password' });
  await b('POST', '/admin/auth/verify', { challenge: body.challenge, code: await codeFor(mail) });
  b.userId = u.user_id;
  return b;
}
export async function customer(name, more) {
  const mail = `${name}@mail.test`, b = browser();
  await b('POST', '/auth/register', { first_name: name, last_name: "O'Test", email: mail, password: 'customer-password', ...more });
  await b('POST', '/auth/verify-email', { email: mail, code: await codeFor(mail) });
  b.email = mail;
  return b;
}
