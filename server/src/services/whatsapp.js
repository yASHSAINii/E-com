// WhatsApp Business Cloud API: order updates to customers who agreed to them.
// The texts live at Meta as approved templates; README.md lists the ones to submit.
import { config, isProd } from '../config.js';
import { asService } from '../db.js';
import { hmacHex, safeEqual } from '../lib/crypto.js';
import { ApiError, badRequest, forbidden } from '../lib/errors.js';
import { spellings, toWhatsAppNumber } from '../lib/phone.js';

const MAX_ATTEMPTS = 6;
const configured = !!(config.WHATSAPP_PHONE_NUMBER_ID && config.WHATSAPP_ACCESS_TOKEN);

/** Finds what happened by itself, so it works however an order was changed. Only events after the customer agreed. */
export async function queueWhatsAppUpdates() {
  if (!configured && isProd) return 0;
  const { rowCount } = await asService((db) => db.query(
    `INSERT INTO whatsapp_messages (user_id, template, params, entity_type, entity_id, dedup_key)
     SELECT u.user_id, e.template, jsonb_build_array(u.first_name) || e.params, 'order', e.order_id, e.template || ':' || e.source_id
     FROM (
       SELECT 'order_confirmed' AS template, o.id AS source_id, o.id AS order_id, o.user_id, h.changed_at AS at,
              jsonb_build_array(o.order_no, o.currency || ' ' || o.total) AS params
       FROM orders o JOIN order_status_history h ON h.order_id = o.id AND h.new_status = 'confirmed'
       WHERE o.created_at > now() - INTERVAL '3 days' AND o.status <> 'cancelled'
       UNION ALL
       SELECT 'order_shipped', s.id, o.id, o.user_id, s.created_at, jsonb_build_array(o.order_no, s.courier, COALESCE(s.tracking_no, '-'))
       FROM shipments s JOIN orders o ON o.id = s.order_id WHERE s.shipped_at > now() - INTERVAL '2 days'
       UNION ALL
       SELECT 'order_delivered', o.id, o.id, o.user_id, o.delivered_at, jsonb_build_array(o.order_no)
       FROM orders o WHERE o.delivered_at > now() - INTERVAL '2 days'
       UNION ALL
       SELECT 'refund_sent', r.id, o.id, o.user_id, r.updated_at, jsonb_build_array(o.currency || ' ' || r.amount, o.order_no)
       FROM refunds r JOIN payments p ON p.id = r.payment_id JOIN orders o ON o.id = p.order_id
       WHERE r.status = 'succeeded' AND r.updated_at > now() - INTERVAL '2 days'
     ) e JOIN users u ON u.user_id = e.user_id
     WHERE u.status = 1 AND u.ph_no IS NOT NULL AND u.whatsapp_opt_in_at <= e.at
     ON CONFLICT (dedup_key) DO NOTHING`));
  return rowCount;
}

// Meta: rate limits, temporary faults, and an expired token (190), which is ours to fix. Everything else will fail again.
const RETRY = new Set([4, 190, 80007, 130429, 131000, 131016, 131056, 133004]);

async function deliver(to, template, params) {
  if (!configured) {
    console.log(`\n--- WhatsApp (not set up) ---\nTo: ${to}\n${template}: ${JSON.stringify(params)}\n---`);
    return null;
  }
  // Meta refuses line breaks, tabs, long runs of spaces and empty values
  const parameters = params.map((p) => ({ type: 'text', text: String(p).replace(/\s+/g, ' ').trim() || '-' }));
  let res, data;
  try {
    res = await fetch(`${config.WHATSAPP_API_URL}/${config.WHATSAPP_API_VERSION}/${config.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${config.WHATSAPP_ACCESS_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'template',
        template: { name: template, language: { code: config.WHATSAPP_LANGUAGE }, components: [{ type: 'body', parameters }] },
      }),
      signal: AbortSignal.timeout(15_000),
    });
    data = await res.json();
  } catch (err) {
    throw Object.assign(new Error(`WhatsApp did not answer: ${err.message}`), { retry: true });
  }
  if (res.ok) return data.messages?.[0]?.id ?? null;
  const e = data?.error;
  throw Object.assign(new Error(`${e?.code ?? res.status}: ${e?.error_data?.details ?? e?.message ?? 'unknown error'}`),
    { retry: res.status >= 500 || res.status === 429 || RETRY.has(e?.code) });
}

export async function sendDueWhatsApp() {
  // Claimed with the next try already planned, as in email.js
  const { rows } = await asService((db) => db.query(
    `UPDATE whatsapp_messages m
     SET attempts = m.attempts + 1, send_after = now() + make_interval(mins => (2 ^ m.attempts)::int)
     FROM users u
     WHERE u.user_id = m.user_id AND m.id IN (SELECT id FROM whatsapp_messages WHERE status = 'pending' AND send_after <= now()
                                              ORDER BY send_after LIMIT 20 FOR UPDATE SKIP LOCKED)
     RETURNING m.id, m.attempts, m.template, m.params, u.ph_no, u.whatsapp_opt_in_at IS NOT NULL AS agreed`));
  for (const m of rows) {
    let status = 'sent', messageId = null, error = null;
    try {
      const to = toWhatsAppNumber(m.ph_no);
      if (!m.agreed) throw new Error('the customer no longer wants WhatsApp messages');
      if (!to) throw new Error('no usable phone number');
      messageId = await deliver(to, m.template, m.params);
    } catch (err) {
      error = String(err.message).slice(0, 1000);
      status = err.retry && m.attempts < MAX_ATTEMPTS ? 'pending' : 'failed';
    }
    await asService((db) => db.query(
      `UPDATE whatsapp_messages SET status = $2::varchar, provider_message_id = $3, error_message = $4,
              sent_at = CASE WHEN $2::varchar = 'sent' THEN now() END, params = CASE WHEN $2::varchar = 'pending' THEN params END
       WHERE id = $1`, [m.id, status, messageId, error]));
  }
  return rows.length;
}

export const purgeWhatsApp = () => asService((db) => db.query("DELETE FROM whatsapp_messages WHERE created_at < now() - INTERVAL '1 year'"));

/** Meta calls this once, when you enter the webhook address in its dashboard. */
export function webhookHandshake(query) {
  if (query['hub.mode'] !== 'subscribe' || !config.WHATSAPP_VERIFY_TOKEN
    || !safeEqual(config.WHATSAPP_VERIFY_TOKEN, query['hub.verify_token'] ?? '')) throw forbidden();
  return String(query['hub.challenge'] ?? '');
}

const STOP = /^\s*(stop|unsubscribe|opt ?out)\s*[.!]?\s*$/i;

export async function handleWhatsAppWebhook(rawBody, signature) {
  if (!config.WHATSAPP_APP_SECRET) throw new ApiError(503, 'WHATSAPP_OFF', 'WhatsApp is not set up');
  if (!Buffer.isBuffer(rawBody) || !safeEqual(`sha256=${hmacHex(config.WHATSAPP_APP_SECRET, rawBody)}`, signature ?? '')) throw badRequest('Invalid signature');
  const values = (JSON.parse(rawBody).entry ?? []).flatMap((e) => e.changes ?? []).map((c) => c.value ?? {});
  await asService(async (db) => {
    for (const s of values.flatMap((v) => v.statuses ?? [])) {
      const e = s.errors?.[0];
      // They can arrive in any order: only ever forwards
      await db.query(
        `UPDATE whatsapp_messages SET status = $2::varchar, error_message = COALESCE($3, error_message)
         WHERE provider_message_id = $1 AND array_position(ARRAY['sent', 'delivered', 'read', 'failed'], $2::text)
             > array_position(ARRAY['sent', 'delivered', 'read', 'failed'], status::text)`,
        [s.id, s.status, e ? `${e.code}: ${e.error_data?.details ?? e.message ?? e.title}` : null]);
    }
    for (const m of values.flatMap((v) => v.messages ?? [])) {
      if (STOP.test(m.text?.body ?? m.button?.text ?? '')) {
        await db.query('UPDATE users SET whatsapp_opt_in_at = NULL WHERE ph_no = ANY ($1)', [spellings(m.from)]);
      }
    }
  });
}
