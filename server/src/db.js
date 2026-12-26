import pg from 'pg';
import { config } from './config.js';

// DATE stays 'YYYY-MM-DD': as a JS Date it could shift by a day. NUMERIC is already a
// string in pg, which is what we want for money: never turn it into a float to calculate.
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);

const makePool = (connectionString) => {
  const pool = new pg.Pool({ connectionString, max: 10, connectionTimeoutMillis: 5000 });
  pool.on('error', (err) => console.error('idle database connection failed:', err.message));
  return pool;
};

// One pool per database role; see section 0 of db/schema.sql.
export const pools = {
  customer: makePool(config.DATABASE_URL_CUSTOMER),
  staff: makePool(config.DATABASE_URL_STAFF),
  service: makePool(config.DATABASE_URL_SERVICE),
};

async function transaction(pool, settings, fn) {
  const client = await pool.connect();
  let broken;
  try {
    await client.query('BEGIN');
    // Transaction-local (true), so nothing leaks to the next user of this connection
    await client.query(
      `SELECT set_config('app.session_id', $1, true), set_config('app.cart_id', $2, true),
              set_config('app.user_id', $3, true), set_config('app.client_ip', $4, true),
              set_config('app.client_user_agent', $5, true)`,
      [settings.sessionId ?? '', settings.cartId ?? '', String(settings.userId ?? ''),
       settings.ip ?? '', settings.userAgent ?? ''],
    );
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackErr) {
      broken = rollbackErr;
    }
    throw err;
  } finally {
    client.release(broken);
  }
}

const fromRequest = (req) => ({ ip: req.ip, userAgent: req.get('user-agent')?.slice(0, 500) });

/** Storefront: row level security shows only the catalogue and the signed-in customer's rows. */
export const asCustomer = (req, fn) =>
  transaction(pools.customer, { ...fromRequest(req), sessionId: req.auth?.sessionId, cartId: req.cartId }, fn);

/** Admin panel: row level security decides by the role of the signed-in staff member. */
export const asStaff = (req, fn) =>
  transaction(pools.staff, { ...fromRequest(req), sessionId: req.auth?.sessionId }, fn);

/**
 * Sees every row: login, webhooks and jobs only. Whoever calls this must check ownership.
 * userId = who is acting (for the audit log and defaults), or undefined for the system.
 */
export const asService = (fn, { req, userId } = {}) =>
  transaction(pools.service, { ...(req ? fromRequest(req) : {}), userId }, fn);

/** Refuses to start with logins that would silently skip row level security. */
export async function checkLogins() {
  const groups = { customer: 'shop_customer', staff: 'shop_staff', service: 'shop_service' };
  for (const [name, group] of Object.entries(groups)) {
    const { rows: [r] } = await pools[name].query(
      `SELECT current_user AS login, r.rolsuper OR r.rolbypassrls AS bypass,
              pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = 'orders'::regclass), 'MEMBER') AS owner,
              ARRAY(SELECT g FROM unnest(ARRAY['shop_customer', 'shop_staff', 'shop_service']) g
                    WHERE pg_has_role(current_user, g, 'USAGE')) AS groups
       FROM pg_roles r WHERE r.rolname = current_user`);
    if (r.bypass || r.owner || r.groups.length !== 1 || r.groups[0] !== group) {
      throw new Error(`DATABASE_URL_${name.toUpperCase()} logs in as "${r.login}", which must be a plain login ` +
        `in ${group} only (not a superuser or the schema owner). See db/create-logins.sql.`);
    }
  }
  const { rowCount } = await pools.service.query("SELECT 1 FROM schema_migrations WHERE version = '0003_payments_and_monitoring'");
  if (!rowCount) throw new Error('the database needs an update: make a backup, then run database/update-existing-database.sql as the schema owner (see GUIDE.md, section 14)');
}

export const closePools = () => Promise.all(Object.values(pools).map((p) => p.end()));
