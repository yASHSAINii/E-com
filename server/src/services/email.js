import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import { config } from '../config.js';
import { asService } from '../db.js';

const fill = (tpl, data) => tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => data[k] ?? '');
const MAX_ATTEMPTS = 6;

/** Queues a mail; the worker sends it. Same dedupKey = only once. */
export async function queueEmail(db, { template, to, userId, data, dedupKey, entityType, entityId }) {
  const { rows: [t] } = await db.query('SELECT id, subject FROM templates WHERE name = $1', [template]);
  if (!t) throw new Error(`email template "${template}" does not exist`);
  // The code itself never goes in the subject, whatever an edited template says
  const { otp, ...safe } = data;
  await db.query(
    `INSERT INTO email_logs (template_id, user_id, entity_type, entity_id, dedup_key, recipient_email, subject, payload)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [t.id, userId, entityType, entityId, dedupKey, to, fill(t.subject, safe).replace(/[\r\n]+/g, ' ').slice(0, 255), data]);
}

/** Finds paid orders by themselves, so it works however the order got confirmed. */
export const queueOrderConfirmations = () => asService(async (db) => {
  const { rows } = await db.query(
    `SELECT o.id, o.order_no, o.total, o.currency, u.user_id, u.first_name, u.email
     FROM orders o JOIN users u USING (user_id)
     WHERE o.created_at > now() - INTERVAL '3 days' AND o.status IN ('confirmed', 'processing', 'shipped', 'delivered')
       AND u.anonymised_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM email_keys k WHERE k.dedup_key = 'order_confirmation:' || o.id)`);
  for (const o of rows) {
    await queueEmail(db, {
      template: 'order_confirmation', to: o.email, userId: o.user_id, entityType: 'order', entityId: o.id,
      dedupKey: `order_confirmation:${o.id}`,
      data: { order_no: o.order_no, first_name: o.first_name, total: `${o.currency} ${o.total}` },
    });
  }
  return rows.length;
});

/** Shipped, delivered, refunded. Finds them by itself as well, and never looks back before the update that added these mails. */
export const queueOrderUpdates = () => asService(async (db) => {
  const { rows } = await db.query(
    `SELECT e.template, e.template || ':' || e.source_id AS key, e.data, e.order_id, o.order_no, u.user_id, u.first_name, u.email
     FROM (
       SELECT 'order_shipped' AS template, s.id AS source_id, s.order_id, s.shipped_at AS at,
              jsonb_build_object('courier', s.courier, 'tracking_no', COALESCE(s.tracking_no, '-')) AS data
       FROM shipments s WHERE s.delivered_at IS NULL
       UNION ALL
       SELECT 'order_delivered', id, id, delivered_at, '{}' FROM orders
       UNION ALL
       SELECT 'refund_sent', r.id, p.order_id, r.updated_at, jsonb_build_object('amount', o.currency || ' ' || r.amount, 'refund_note',
              CASE WHEN p.method = 'gift_card' THEN 'It is back on your gift card.' ELSE 'It can take a few working days to reach your account.' END)
       FROM refunds r JOIN payments p ON p.id = r.payment_id JOIN orders o ON o.id = p.order_id WHERE r.status = 'succeeded'
     ) e JOIN orders o ON o.id = e.order_id JOIN users u ON u.user_id = o.user_id
     WHERE e.at BETWEEN now() - INTERVAL '7 days' AND now() AND u.anonymised_at IS NULL
       AND e.at > (SELECT applied_at FROM schema_migrations WHERE version = '0004_order_emails')
       AND NOT EXISTS (SELECT 1 FROM email_keys k WHERE k.dedup_key = e.template || ':' || e.source_id)`);
  for (const e of rows) {
    await queueEmail(db, {
      template: e.template, to: e.email, userId: e.user_id, entityType: 'order', entityId: e.order_id, dedupKey: e.key,
      data: { ...e.data, order_no: e.order_no, first_name: e.first_name, order_link: config.SHOP_URL ? `See your order: ${config.SHOP_URL}/orders/${e.order_id}` : '' },
    });
  }
  return rows.length;
});

// Keys come from the environment or, on AWS, from the machine's IAM role
const ses = config.SES_REGION ? new SESv2Client({ region: config.SES_REGION, ...(config.SES_ENDPOINT && { endpoint: config.SES_ENDPOINT }) }) : null;
export async function deliver({ from, to, subject, text }) {
  if (!ses) return console.log(`\n--- email (SES_REGION is not set) ---\nTo: ${to}\nSubject: ${subject}\n\n${text}\n---`);
  const utf8 = (Data) => ({ Data, Charset: 'UTF-8' });
  await ses.send(new SendEmailCommand({
    FromEmailAddress: from, Destination: { ToAddresses: [to] },
    Content: { Simple: { Subject: utf8(subject), Body: { Text: utf8(text) } } },
  }));
}

/** Sends what is due. Several workers can run at once. */
export async function sendDueEmails(send = deliver) {
  // Claim first, with the next try already planned: a crash while sending means a retry, not a lost mail
  const { rows } = await asService((db) => db.query(
    `UPDATE email_logs e
     SET attempts = e.attempts + 1, send_after = now() + make_interval(mins => (2 ^ e.attempts)::int)
     FROM (SELECT id, created_at FROM email_logs WHERE status = 'pending' AND send_after <= now()
           ORDER BY send_after LIMIT 20 FOR UPDATE SKIP LOCKED) due
     WHERE e.id = due.id AND e.created_at = due.created_at
     RETURNING e.id, e.created_at::text, e.attempts, e.recipient_email, e.subject, e.payload,
               (SELECT body FROM templates t WHERE t.id = e.template_id) AS body`));
  for (const m of rows) {
    let status = 'sent', error = null;
    try {
      if (m.body == null) throw new Error('its template was deleted');
      await send({ from: config.MAIL_FROM, to: m.recipient_email, subject: m.subject, text: fill(m.body, m.payload ?? {}) });
    } catch (err) {
      error = String(err.message).slice(0, 1000);
      status = m.attempts >= MAX_ATTEMPTS ? 'failed' : 'pending';
    }
    await asService((db) => db.query(
      `UPDATE email_logs SET status = $3::varchar, error_message = $4, sent_at = CASE WHEN $3::varchar = 'sent' THEN now() END
       WHERE id = $1 AND created_at = $2`, [m.id, m.created_at, status, error]));
  }
  return rows.length;
}
