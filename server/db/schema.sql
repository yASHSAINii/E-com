-- E-commerce schema, PostgreSQL 13+
-- For a NEW, empty database. This is not a migration for an existing one.
--
-- App conventions:
--   * Three connection pools, one login each (section 0): storefront = shop_customer,
--     admin panel = shop_staff, login/webhooks/jobs = shop_service.
--   * Per transaction, say who is acting (always as a bound parameter):
--       storefront, admin: SELECT set_config('app.session_id', $1, true);   the sessions.jti
--       service:           SELECT set_config('app.user_id', '42', true);
--     and for the audit log:  SELECT set_config('app.client_ip', '203.0.113.7', true);
--                             SELECT set_config('app.client_user_agent', $1, true);
--   * Admin roles: admin (all), support, finance, content. Their sessions need a second
--     factor: check it first, then insert the session with mfa_verified_at.
--   * Look users up with:                  WHERE LOWER(email) = LOWER($1)
--   * Checkout: SELECT place_order(...). It does everything in one transaction and is
--     safe to repeat with the same key. In the cart, show preview_discount_code() and
--     quote_shipping(). Without place_order (service pool only): insert the order with its
--     subtotal and an idempotency_key, its lines sorted by variant_id, then
--     apply_discount_code(), then apply_order_tax(), all in ONE transaction.
--   * Prices, sale prices, discounts and delivery fees INCLUDE GST/VAT. Nothing is added at
--     checkout: total = subtotal + shipping_fee - discount, and orders.tax says how much of
--     that is tax. Supplier costs are without the tax you can reclaim.
--   * GST invoices: fill in company_settings (legal_name, address, gstin) first, invoices are
--     refused without them. Give every product its hsn_code. Both are copied when used, so an
--     invoice never changes later. A business customer's own GSTIN goes into
--     billing_address as "gstin"; leave the key out for everybody else.
--     Products still without a code:  SELECT id, name FROM products WHERE status = 1 AND hsn_code IS NULL;
--   * Catalogue prices, costs and shipping fees are in company_settings.base_currency. An
--     order in another currency is converted at the rate frozen in orders.fx_rate.
--     Keep a currency_rates row between base_currency and every currency you sell or buy
--     in, either way round. Rates are not chained: selling in USD with base INR needs
--     USD->INR or INR->USD; USD->EUR plus EUR->INR is not enough.
--   * orders.shipping_address and billing_address are JSONB copies with the keys
--     recipient_name, line1, line2, city, state, postal_code, country_code, ph_no
--     (billing_address also gstin). country_code is enforced (two capitals, ISO 3166-1). Check the rest in the app: the
--     invoice prints what is there. state is needed where tax_rates has rows for a state.
--   * Payments: insert/update rows in payments only after verifying the provider's
--     webhook or API. Never set orders.payment_status yourself; it follows the money.
--     An order becomes 'confirmed' by itself once fully paid. All orders are paid online,
--     before they ship.
--     Add gateway_fee, settled_at and settled_amount from the provider's payout report.
--     payments.provider must be listed in payment_providers: add yours before going live.
--   * Returns and refunds: normally complete the return first, so that nothing is refunded
--     before it was inspected. The books do not depend on it: either order gives the same result.
--     Link the refunds of a return in return_refunds.
--   * After delivery the goods are refunded with their GST; the delivery charge and the GST
--     on it are kept. refund_for_return() gives the amount. A higher one (chargeback, court,
--     goodwill) needs refunds.override_reason. Undelivered: no limit.
--   * Sending goods back is charged too: returns.return_fee, by default the delivery fee of
--     the order, is taken off the refund. Every return pays it once, never more than its goods
--     are worth. Free when the mistake was ours: reason damaged, defective, wrong_item or
--     not_as_described. The customer picks the reason, so check it on inspection: correcting
--     returns.reason works the fee out again. Staff can also set the fee by hand (0 = waive).
--     Both only count until the return is completed or a refund is linked to it.
--   * The GST given back comes off what you owe the state (refund_tax_lines, tax_report()).
--     For a return: insert the refund as 'pending', link it in return_refunds, and only then
--     set it to 'succeeded'. The GST is then taken from the items that came back. Without the
--     link it is spread over all goods, which is wrong if they have different GST rates.
--   * Show the customer what v_order_summary says, not the browser redirect.
--     In the storefront pool it only returns the signed-in customer's orders.
--   * Shipping: write only to shipments. Setting shipped_at / delivered_at moves
--     orders.status along. Insert every parcel's row before marking the first one
--     delivered: the order is 'delivered' once all its known parcels are, and
--     a delivered order accepts no more parcels.
--   * Out of stock: checkout fails on constraint product_variants_qty_on_hand_check;
--     show that as "not enough stock".
--   * OTPs: issue with SELECT issue_otp(user_id, 'password_reset', hash);  never INSERT
--     directly. Verify against the row with NOT used AND valid_until > now(). Add 1 to
--     attempts only for a WRONG guess: the 5th one kills the code. Rate-limit issuing
--     in the app, since a new code brings 5 new guesses.
--   * Storefront lists: show a product only if products.status = 1 and its category_id
--     is NULL or in v_visible_categories. Checkout enforces the same rule.
--   * Emails: give a dedup_key, e.g. 'order_confirmation:123'. A second email with the
--     same key is silently dropped.
--   * Notifications: ALWAYS give a dedup_key too, and INSERT ... ON CONFLICT DO NOTHING.
--     The same (recipient_id, dedup_key) is then skipped; without ON CONFLICT it is an
--     error. Without a key every insert succeeds and duplicates pile up.
--   * Schedule: CALL cancel_expired_orders();  every minute; (500) = at most 500 per run
--               SELECT purge_old_data();       daily; also creates the next partitions
--               SELECT refresh_reports();      nightly
--
-- Operations (not solved by a schema):
--   * Personal data (users, addresses, orders.*_address) is encrypted at rest by the
--     infrastructure (disk or RDS encryption), not by this schema. Switch it on, use TLS.
--   * Backups with point-in-time recovery from day one; test a restore.
--   * PgBouncer: transaction pooling is fine, statement pooling breaks set_config().
--   * Run the reports of sections 19-20 on a read replica once they compete with checkout.
--   * Put later changes in numbered migrations (Flyway, sqitch ...) and record them in
--     schema_migrations. Metrics and alerts belong in an outside monitoring stack.
--
-- Trigger map (-> = causes). Read this before touching any trigger:
--   shipments  -> guard_shipment (locks the order) -> sync_order_shipment -> UPDATE orders
--   payments   -> guard_payment -> post_payment, sync_order_payment -> UPDATE orders
--   refunds    -> guard_refund  -> post_refund (refund_tax_lines, return_fee_tax_lines), sync_order_payment -> UPDATE orders
--   orders     -> guard_order -> record_order_status
--                 when delivered or returned: -> post_order (the sale, its cost)
--                 when cancelled:         -> restore_cancelled_stock -> stock_movements
--                 when shipped/delivered/returned: -> check_order_shipped (at COMMIT)
--                 new or amounts changed: -> check_order_subtotal  (at COMMIT)
--                 unpaid, other state:    -> retax_order -> apply_order_tax
--   order_items -> fill_order_item -> record_sale_stock -> stock_movements
--                                  -> check_order_subtotal (at COMMIT)
--   stock_movements -> guard_return (returns only) -> set_movement_cost
--                   -> apply_stock_movement -> product_variants -> guard_qty_on_hand
--                   -> post_stock_movement, record_po_receipt (purchase orders only)
--   returns, return_items -> guard_rma, guard_return_item -> record_return_stock
--                   -> stock_movements; when completed -> close_returned_order -> orders
--   return_refunds -> guard_return_refund
--   queries (status) -> record_query_status -> query_status_history
--   expenses, supplier_payments, tax_remittances, gift_card_transactions -> post_*
--   post_* -> post_journal -> journal_entries, journal_lines -> check_journal_balance (at COMMIT)
--   sensitive tables -> audit_row -> audit_log
--   users (role/status) -> on_user_access_change -> sessions, queries
-- Easy to break; each has a comment where it lives:
--   * guard_order():       the payment_status check stays above 'not_required'
--   * guard_shipment():    FOR NO KEY UPDATE, not FOR SHARE (deadlock)
--   * guard_qty_on_hand(): relies on trigger depth
--   * calc_discount():     stays VOLATILE
--   * trigger names:       same-time triggers fire in alphabetical order
--   * functions:           made SECURITY DEFINER in section 24; new ones need it too

BEGIN;

-- =====================================================
-- 0. Database roles and extension
--    Group roles without a login. Create one login per connection pool, e.g.
--      CREATE ROLE web_customer LOGIN PASSWORD '...' IN ROLE shop_customer;   storefront
--      CREATE ROLE web_admin    LOGIN PASSWORD '...' IN ROLE shop_staff;      admin panel
--      CREATE ROLE web_service  LOGIN PASSWORD '...' IN ROLE shop_service;    login/signup, webhooks, jobs
--    Never use the schema owner in the app: owners skip row level security.
--    Never grant two of these groups to one login, and leave INHERIT on (default).
-- =====================================================
DO $$
DECLARE r TEXT;
BEGIN
    FOREACH r IN ARRAY ARRAY['shop_customer', 'shop_staff', 'shop_service'] LOOP
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
            EXECUTE format('CREATE ROLE %I NOLOGIN', r);
        END IF;
    END LOOP;
END $$;

CREATE EXTENSION IF NOT EXISTS btree_gist;               -- for the no-overlap rule on tax_rates

-- =====================================================
-- 1. Shared helpers
-- =====================================================
CREATE FUNCTION update_updated_at_column() RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- For append-only tables
CREATE FUNCTION block_changes() RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION '% is append-only: % not allowed', TG_TABLE_NAME, TG_OP;
END;
$$ LANGUAGE plpgsql;

-- True for logins of the storefront and admin pools
CREATE FUNCTION is_restricted_login() RETURNS BOOLEAN AS $$
    SELECT NOT (SELECT rolsuper FROM pg_roles WHERE rolname = session_user)
       AND (pg_has_role(session_user, 'shop_customer', 'USAGE')
            OR pg_has_role(session_user, 'shop_staff', 'USAGE'));
$$ LANGUAGE sql STABLE;

-- The acting user, or NULL when there is none.
-- Storefront and admin pools: proven by a live session id, which cannot be guessed,
-- so injected SQL cannot simply claim to be user 1. A plain app.user_id is ignored.
-- Service pool and schema owner: app.user_id is trusted.
CREATE FUNCTION current_app_user() RETURNS INTEGER AS $$
DECLARE
    v_user INTEGER;
BEGIN
    IF is_restricted_login() THEN
        SELECT s.user_id INTO v_user
        FROM sessions s JOIN users u ON u.user_id = s.user_id
        WHERE s.jti = NULLIF(current_setting('app.session_id', true), '')::UUID
          AND s.revoked_at IS NULL AND s.expires_at > CURRENT_TIMESTAMP AND u.status = 1;
        RETURN v_user;
    END IF;
    RETURN NULLIF(current_setting('app.user_id', true), '')::INTEGER;
END;
$$ LANGUAGE plpgsql STABLE;

CREATE FUNCTION has_role(VARIADIC p_roles TEXT[]) RETURNS BOOLEAN AS $$
BEGIN
    RETURN EXISTS (SELECT 1 FROM users
                   WHERE user_id = current_app_user() AND status = 1 AND role = ANY (p_roles));
END;
$$ LANGUAGE plpgsql STABLE;

-- May this connection see everybody's data of this kind? Views run with their owner's
-- rights and so skip row level security; they call this instead.
CREATE FUNCTION can_view(VARIADIC p_roles TEXT[]) RETURNS BOOLEAN AS $$
BEGIN
    RETURN NOT is_restricted_login()
        OR (pg_has_role(session_user, 'shop_staff', 'USAGE') AND has_role(VARIADIC p_roles));
END;
$$ LANGUAGE plpgsql STABLE;

CREATE FUNCTION require_role(VARIADIC p_roles TEXT[]) RETURNS VOID AS $$
BEGIN
    IF NOT can_view(VARIADIC p_roles) THEN
        RAISE EXCEPTION 'this needs one of the roles: %', array_to_string(p_roles, ', ')
            USING ERRCODE = 'insufficient_privilege';
    END IF;
END;
$$ LANGUAGE plpgsql STABLE;

-- 15 characters, the last one a check digit, so most typing errors are caught
CREATE FUNCTION valid_gstin(p TEXT) RETURNS BOOLEAN AS $$
    SELECT p ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]{3}$'
       AND (SELECT (36 - SUM(x.v / 36 + x.v % 36) % 36) % 36
            FROM (SELECT (strpos('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ', substr(p, i, 1)) - 1) * (2 - i % 2) AS v
                  FROM generate_series(1, 14) i) x)
           = strpos('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ', substr(p, 15, 1)) - 1;
$$ LANGUAGE sql IMMUTABLE;

-- One row. Catalogue prices, costs, shipping fees and the books are all in base_currency.
CREATE TABLE company_settings (
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    base_currency CHAR(3) NOT NULL CHECK (base_currency ~ '^[A-Z]{3}$'),
    timezone TEXT NOT NULL,                              -- decides which day a sale belongs to
    legal_name VARCHAR(255) CHECK (TRIM(legal_name) <> ''),      -- these three are printed on
    address TEXT CHECK (TRIM(address) <> ''),                    -- every invoice, which needs them
    gstin VARCHAR(15) CHECK (valid_gstin(gstin)),
    delivery_sac VARCHAR(6) CHECK (delivery_sac ~ '^[0-9]{4,6}$')    -- code for the delivery charge; ask your accountant
);

CREATE FUNCTION guard_company_settings() RETURNS TRIGGER AS $$
BEGIN
    PERFORM CURRENT_TIMESTAMP AT TIME ZONE NEW.timezone; -- fails on an unknown name
    IF TG_OP = 'UPDATE' AND NEW.base_currency <> OLD.base_currency THEN
        IF EXISTS (SELECT 1 FROM product_variants) OR EXISTS (SELECT 1 FROM journal_entries) THEN
            RAISE EXCEPTION 'base_currency cannot change once there are products or journal entries';
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_guard_company_settings
    BEFORE INSERT OR UPDATE ON company_settings
    FOR EACH ROW EXECUTE FUNCTION guard_company_settings();

CREATE TRIGGER trigger_company_settings_no_delete
    BEFORE DELETE ON company_settings
    FOR EACH ROW EXECUTE FUNCTION block_changes();

-- !! Set these two for your company before adding products !!
INSERT INTO company_settings (base_currency, timezone) VALUES ('INR', 'Asia/Kolkata');
-- !! And these before the first invoice !!
-- UPDATE company_settings SET legal_name = '...', address = '...', gstin = '...';

CREATE FUNCTION base_currency() RETURNS TEXT AS $$
    SELECT base_currency::TEXT FROM company_settings;
$$ LANGUAGE sql STABLE;

CREATE FUNCTION biz_date(p_at TIMESTAMPTZ) RETURNS DATE AS $$
    SELECT (p_at AT TIME ZONE (SELECT timezone FROM company_settings))::DATE;
$$ LANGUAGE sql STABLE;

-- 1 from_currency = rate to_currency
CREATE TABLE currency_rates (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    from_currency CHAR(3) NOT NULL CHECK (from_currency ~ '^[A-Z]{3}$'),
    to_currency CHAR(3) NOT NULL CHECK (to_currency ~ '^[A-Z]{3}$'),
    rate NUMERIC(20,10) NOT NULL CHECK (rate > 0),
    effective_on DATE NOT NULL,
    source VARCHAR(50),                                  -- 'ecb', 'manual' ...
    CHECK (from_currency <> to_currency),
    UNIQUE (from_currency, to_currency, effective_on)
);

-- Latest rate on or before the date, into the base currency. Uses a direct or an inverse
-- pair with the base currency, never a chain through a third one.
CREATE FUNCTION get_fx_rate(p_currency TEXT, p_on DATE) RETURNS NUMERIC AS $$
DECLARE
    v_base TEXT := base_currency();
    v_rate NUMERIC;
BEGIN
    IF p_currency = v_base THEN
        RETURN 1;
    END IF;
    SELECT CASE WHEN from_currency = p_currency THEN rate ELSE ROUND(1 / rate, 10) END INTO v_rate
    FROM currency_rates
    WHERE effective_on <= p_on
      AND (from_currency, to_currency) IN ((p_currency, v_base), (v_base, p_currency))
    ORDER BY effective_on DESC, from_currency = p_currency DESC LIMIT 1;
    IF v_rate IS NULL THEN
        RAISE EXCEPTION 'no exchange rate from % to % on %', p_currency, v_base, p_on;
    END IF;
    RETURN v_rate;
END;
$$ LANGUAGE plpgsql STABLE;

CREATE SEQUENCE order_no_seq;
CREATE SEQUENCE ticket_no_seq;
CREATE SEQUENCE po_no_seq;
CREATE SEQUENCE rma_no_seq;

CREATE TABLE schema_migrations (
    version VARCHAR(50) PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO schema_migrations (version) VALUES ('0001_baseline');

-- =====================================================
-- 2. Users and login
-- =====================================================
CREATE TABLE users (
    user_id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    first_name VARCHAR(50) NOT NULL,
    last_name VARCHAR(50) NOT NULL,
    email VARCHAR(255) NOT NULL,
    ph_no VARCHAR(20) UNIQUE,
    role VARCHAR(20) NOT NULL DEFAULT 'customer'
        CHECK (role IN ('customer', 'admin', 'support', 'finance', 'content')),
    status SMALLINT NOT NULL DEFAULT 1 CHECK (status IN (0, 1)), -- 0=inactive, 1=active
    email_verified BOOLEAN NOT NULL DEFAULT FALSE,
    anonymised_at TIMESTAMPTZ,                                   -- set by anonymise_user(): the soft delete
    legal_hold BOOLEAN NOT NULL DEFAULT FALSE,                   -- blocks anonymise_user()
    first_utm_source VARCHAR(100),                               -- what first brought them here
    first_utm_medium VARCHAR(100),
    first_utm_campaign VARCHAR(100),
    first_referrer VARCHAR(500),
    first_landing_page VARCHAR(500),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX uq_users_email_lower ON users(LOWER(email));

CREATE TRIGGER trigger_update_users_updated_at
    BEFORE UPDATE ON users
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TABLE auth (
    user_id INTEGER PRIMARY KEY REFERENCES users(user_id) ON DELETE CASCADE,
    password_hash TEXT NOT NULL,                 -- argon2id or bcrypt
    password_changed_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    failed_attempt SMALLINT NOT NULL DEFAULT 0,
    locked_until TIMESTAMPTZ,
    last_login TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE otp_codes (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    purpose VARCHAR(30) NOT NULL 
        CHECK (purpose IN ('first_login', 'password_reset', 'email_verify', 'admin_login_2fa')),
    otp_hash VARCHAR(255) NOT NULL,              -- HMAC with a server secret, not a plain hash
    attempts SMALLINT NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
    valid_until TIMESTAMPTZ NOT NULL,
    used BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- One live code per purpose; issue_otp() retires the old one
CREATE UNIQUE INDEX uq_otp_codes_live ON otp_codes(user_id, purpose) WHERE NOT used;
CREATE INDEX idx_otp_codes_valid_until ON otp_codes(valid_until);

-- Retires any live code for this purpose and stores the new one. Returns its id.
CREATE FUNCTION issue_otp(
    p_user_id INTEGER, p_purpose TEXT, p_otp_hash TEXT,
    p_valid_for INTERVAL DEFAULT INTERVAL '10 minutes'
) RETURNS BIGINT AS $$
DECLARE
    v_id BIGINT;
BEGIN
    IF p_valid_for <= INTERVAL '0' THEN
        RAISE EXCEPTION 'valid_for must be positive';
    END IF;
    -- One at a time per user, so a double click cannot hit uq_otp_codes_live
    PERFORM 1 FROM users WHERE user_id = p_user_id FOR NO KEY UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'user % does not exist', p_user_id;
    END IF;
    UPDATE otp_codes SET used = TRUE
    WHERE user_id = p_user_id AND purpose = p_purpose AND NOT used;
    INSERT INTO otp_codes (user_id, purpose, otp_hash, valid_until)
    VALUES (p_user_id, p_purpose, p_otp_hash, CURRENT_TIMESTAMP + p_valid_for)
    RETURNING id INTO v_id;
    RETURN v_id;
END;
$$ LANGUAGE plpgsql;

-- The 5th wrong guess kills the code
CREATE FUNCTION retire_exhausted_otp() RETURNS TRIGGER AS $$
BEGIN
    NEW.used := TRUE;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_retire_exhausted_otp
    BEFORE INSERT OR UPDATE ON otp_codes
    FOR EACH ROW WHEN (NEW.attempts >= 5)
    EXECUTE FUNCTION retire_exhausted_otp();

-- Authenticator app, the better second factor. Encrypt the secret in the app.
CREATE TABLE user_totp (
    user_id INTEGER PRIMARY KEY REFERENCES users(user_id) ON DELETE CASCADE,
    secret_encrypted BYTEA NOT NULL,
    last_used_step BIGINT,                       -- refuse a code that was already used
    confirmed_at TIMESTAMPTZ,                    -- NULL = set-up not finished
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE sessions (
    jti UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    ip_address INET,
    user_agent TEXT,
    mfa_verified_at TIMESTAMPTZ,                 -- required for every role but customer
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ
);

CREATE INDEX idx_sessions_user_id ON sessions(user_id);
CREATE INDEX idx_sessions_expires_at ON sessions(expires_at);

CREATE FUNCTION guard_session() RETURNS TRIGGER AS $$
DECLARE
    v_role TEXT;
    v_status SMALLINT;
BEGIN
    SELECT role, status INTO v_role, v_status FROM users WHERE user_id = NEW.user_id;
    IF TG_OP = 'INSERT' AND v_status <> 1 THEN
        RAISE EXCEPTION 'this account is inactive';
    ELSIF v_role <> 'customer' AND NEW.mfa_verified_at IS NULL THEN
        RAISE EXCEPTION 'staff sessions need a second factor';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_guard_session
    BEFORE INSERT OR UPDATE OF user_id, mfa_verified_at ON sessions
    FOR EACH ROW EXECUTE FUNCTION guard_session();

-- A new password logs out every device
CREATE FUNCTION on_password_change() RETURNS TRIGGER AS $$
BEGIN
    NEW.password_changed_at = CURRENT_TIMESTAMP;
    UPDATE sessions SET revoked_at = CURRENT_TIMESTAMP
    WHERE user_id = NEW.user_id AND revoked_at IS NULL;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_password_change
    BEFORE UPDATE ON auth
    FOR EACH ROW WHEN (NEW.password_hash IS DISTINCT FROM OLD.password_hash)
    EXECUTE FUNCTION on_password_change();

-- Changing role or status logs the user out too, so a demoted or deactivated
-- admin loses access at once. Login itself must still check status = 1.
-- Someone who can no longer handle tickets also drops their unfinished tickets;
-- resolved and closed ones keep the name of whoever handled them.
CREATE FUNCTION on_user_access_change() RETURNS TRIGGER AS $$
BEGIN
    UPDATE sessions SET revoked_at = CURRENT_TIMESTAMP
    WHERE user_id = NEW.user_id AND revoked_at IS NULL;
    IF NEW.role NOT IN ('admin', 'support') OR NEW.status <> 1 THEN
        UPDATE queries SET assigned_to = NULL
        WHERE assigned_to = NEW.user_id AND status IN ('open', 'in_progress');
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_user_access_change
    AFTER UPDATE OF role, status ON users
    FOR EACH ROW WHEN (NEW.role IS DISTINCT FROM OLD.role OR NEW.status IS DISTINCT FROM OLD.status)
    EXECUTE FUNCTION on_user_access_change();

CREATE TABLE addresses (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    recipient_name VARCHAR(100) NOT NULL,
    ph_no VARCHAR(20),
    line1 VARCHAR(255) NOT NULL,
    line2 VARCHAR(255),
    city VARCHAR(100) NOT NULL,
    state VARCHAR(100),
    postal_code VARCHAR(20),
    country_code CHAR(2) NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
    is_default_shipping BOOLEAN NOT NULL DEFAULT FALSE,
    is_default_billing BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_addresses_user_id ON addresses(user_id);
CREATE UNIQUE INDEX uq_addresses_default_shipping ON addresses(user_id) WHERE is_default_shipping;
CREATE UNIQUE INDEX uq_addresses_default_billing ON addresses(user_id) WHERE is_default_billing;

CREATE TRIGGER trigger_update_addresses_updated_at
    BEFORE UPDATE ON addresses
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- =====================================================
-- 3. Catalogue
--    product = what you show; variant = what you sell and stock.
--    A product without sizes/colours simply has one variant.
-- =====================================================
CREATE TABLE categories (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    parent_id INTEGER REFERENCES categories(id) ON DELETE RESTRICT,
    name VARCHAR(100) NOT NULL,
    slug VARCHAR(120) UNIQUE NOT NULL,
    status SMALLINT NOT NULL DEFAULT 1 CHECK (status IN (0, 1)), -- 0=hidden, 1=active
    CHECK (parent_id <> id)
);

CREATE INDEX idx_categories_parent_id ON categories(parent_id);

-- Hiding a category hides everything below it. Categories in a parent loop (A under B
-- under A) hang under no root, so they and their products are hidden.
CREATE VIEW v_visible_categories AS
WITH RECURSIVE visible AS (
    SELECT id, parent_id, name, slug FROM categories WHERE parent_id IS NULL AND status = 1
    UNION                                                -- not ALL: can never run in circles
    SELECT c.id, c.parent_id, c.name, c.slug
    FROM categories c JOIN visible ON c.parent_id = visible.id
    WHERE c.status = 1
)
SELECT id, parent_id, name, slug FROM visible;

CREATE TABLE products (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    category_id INTEGER REFERENCES categories(id) ON DELETE RESTRICT,
    name VARCHAR(255) NOT NULL,
    slug VARCHAR(280) NOT NULL,
    description TEXT,
    meta_title VARCHAR(255),
    meta_description VARCHAR(500),
    tax_class VARCHAR(30) NOT NULL DEFAULT 'standard',           -- see tax_rates
    hsn_code VARCHAR(8) CHECK (hsn_code ~ '^([0-9]{4}|[0-9]{6}|[0-9]{8})$'),   -- printed on invoices
    status SMALLINT NOT NULL DEFAULT 1 CHECK (status IN (0, 1)), -- 0=hidden, 1=active
    deleted_at TIMESTAMPTZ,                                      -- discontinued: hide it in admin lists too
    search TSVECTOR GENERATED ALWAYS AS (                        -- WHERE search @@ websearch_to_tsquery('simple', $1)
        to_tsvector('simple'::regconfig, name || ' ' || COALESCE(description, ''))) STORED,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT products_deleted_hidden CHECK (deleted_at IS NULL OR status = 0)
);

CREATE UNIQUE INDEX uq_products_slug ON products(slug) WHERE deleted_at IS NULL;
CREATE INDEX idx_products_category_id ON products(category_id);
CREATE INDEX idx_products_search ON products USING gin (search);

CREATE TRIGGER trigger_update_products_updated_at
    BEFORE UPDATE ON products
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TABLE product_variants (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
    sku VARCHAR(50) UNIQUE NOT NULL,
    name VARCHAR(100) NOT NULL DEFAULT 'Default',        -- e.g. 'Red / M'
    attributes JSONB NOT NULL DEFAULT '{}',              -- e.g. {"colour":"red","size":"M"}
    qty_on_hand INTEGER NOT NULL DEFAULT 0 CHECK (qty_on_hand >= 0),
    inventory_value NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (inventory_value >= 0),  -- cost of qty_on_hand; ledger only
    cost_price NUMERIC(14,4) CHECK (cost_price >= 0),            -- last purchase cost, or your estimate
    weight_grams INTEGER CHECK (weight_grams > 0),
    reorder_level INTEGER NOT NULL DEFAULT 0 CHECK (reorder_level >= 0),
    unit_price NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0),   -- normal price, tax included
    sale_price NUMERIC(12,2) CHECK (sale_price >= 0),            -- NULL = no sale
    sale_starts_at TIMESTAMPTZ,                                  -- NULL = already started
    sale_ends_at TIMESTAMPTZ,                                    -- NULL = no end
    status SMALLINT NOT NULL DEFAULT 1 CHECK (status IN (0, 1)),
    deleted_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT variants_deleted_hidden CHECK (deleted_at IS NULL OR status = 0),
    UNIQUE (product_id, name),
    UNIQUE (product_id, id),                             -- target for product_images
    CONSTRAINT variants_sale_below_price CHECK (sale_price < unit_price),
    CONSTRAINT variants_sale_dates CHECK (sale_ends_at > sale_starts_at)
);

CREATE INDEX idx_variants_attributes ON product_variants USING gin (attributes);   -- attributes @> '{"size":"M"}'

-- What the customer pays right now, in base currency
CREATE FUNCTION current_price(v product_variants) RETURNS NUMERIC AS $$
    SELECT CASE
        WHEN v.sale_price IS NOT NULL
         AND (v.sale_starts_at IS NULL OR v.sale_starts_at <= CURRENT_TIMESTAMP)
         AND (v.sale_ends_at IS NULL OR v.sale_ends_at > CURRENT_TIMESTAMP)
        THEN v.sale_price ELSE v.unit_price END;
$$ LANGUAGE sql STABLE;

-- For the storefront: "was 10.00, now 8.00"
CREATE VIEW v_variant_prices AS
SELECT v.id AS variant_id, v.product_id, v.sku,
       v.unit_price AS list_price,
       current_price(v) AS price,
       current_price(v) < v.unit_price AS on_sale
FROM product_variants v
JOIN products p ON p.id = v.product_id
WHERE v.status = 1 AND p.status = 1
  AND (p.category_id IS NULL OR p.category_id IN (SELECT id FROM v_visible_categories));

CREATE TRIGGER trigger_update_variants_updated_at
    BEFORE UPDATE ON product_variants
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TABLE product_images (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    variant_id INTEGER,                                  -- NULL = applies to every variant
    file_path TEXT NOT NULL,
    alt_text VARCHAR(255),
    sort_order SMALLINT NOT NULL DEFAULT 0,
    -- The variant must belong to this product. Skipped when variant_id is NULL;
    -- product_id's own foreign key still applies then.
    FOREIGN KEY (product_id, variant_id) REFERENCES product_variants(product_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_product_images_product_id ON product_images(product_id, sort_order);

CREATE TABLE related_products (
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    related_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    kind VARCHAR(20) NOT NULL DEFAULT 'related' CHECK (kind IN ('related', 'upsell', 'accessory')),
    sort_order SMALLINT NOT NULL DEFAULT 0,
    PRIMARY KEY (product_id, related_id),
    CHECK (product_id <> related_id)
);

CREATE TABLE wishlists (
    user_id INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    added_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, product_id)
);

CREATE INDEX idx_related_products_related_id ON related_products(related_id);
CREATE INDEX idx_wishlists_product_id ON wishlists(product_id);

-- =====================================================
-- 4. Carts (never touch stock)
-- =====================================================
CREATE TABLE carts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),       -- keep in a cookie for guests
    user_id INTEGER UNIQUE REFERENCES users(user_id) ON DELETE CASCADE,  -- NULL = guest
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TRIGGER trigger_update_carts_updated_at
    BEFORE UPDATE ON carts
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TABLE cart_items (
    cart_id UUID NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
    variant_id INTEGER NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
    qty INTEGER NOT NULL CHECK (qty > 0),
    added_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (cart_id, variant_id)
);

CREATE INDEX idx_cart_items_variant_id ON cart_items(variant_id);

-- =====================================================
-- 5. Shipping and tax rules
-- =====================================================
CREATE TABLE shipping_methods (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name VARCHAR(100) UNIQUE NOT NULL,                   -- 'Standard', 'Express', 'Pick up'
    description VARCHAR(255),
    status SMALLINT NOT NULL DEFAULT 1 CHECK (status IN (0, 1))
);

-- "5.00, free over 50.00" = two rows: (fee 5) and (fee 0, min_subtotal 50).
-- Rows for a country beat rows for everywhere; then the cheapest matching row wins.
CREATE TABLE shipping_rates (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    method_id INTEGER NOT NULL REFERENCES shipping_methods(id) ON DELETE CASCADE,
    country_code CHAR(2) CHECK (country_code ~ '^[A-Z]{2}$'),    -- NULL = everywhere
    min_subtotal NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (min_subtotal >= 0),
    max_weight_grams INTEGER CHECK (max_weight_grams > 0),       -- NULL = any weight
    fee NUMERIC(12,2) NOT NULL CHECK (fee >= 0)                  -- base currency, tax included
);

CREATE INDEX idx_shipping_rates_method_id ON shipping_rates(method_id);

-- Methods and fees to offer at checkout, in the order's currency
CREATE FUNCTION quote_shipping(p_country TEXT, p_subtotal NUMERIC, p_weight_grams BIGINT, p_currency TEXT)
RETURNS TABLE (method_id INTEGER, name VARCHAR, fee NUMERIC) AS $$
DECLARE
    v_fx NUMERIC := get_fx_rate(p_currency, biz_date(CURRENT_TIMESTAMP));
BEGIN
    RETURN QUERY
    SELECT DISTINCT ON (m.id) m.id, m.name, ROUND(r.fee / v_fx, 2)
    FROM shipping_methods m JOIN shipping_rates r ON r.method_id = m.id
    WHERE m.status = 1
      AND (r.country_code IS NULL OR r.country_code = p_country)
      AND r.min_subtotal <= p_subtotal * v_fx
      AND (r.max_weight_grams IS NULL OR r.max_weight_grams >= p_weight_grams)
    ORDER BY m.id, r.country_code NULLS LAST, r.fee;
END;
$$ LANGUAGE plpgsql STABLE;

-- If a region has rows of its own for a tax class, they REPLACE the country's rows.
-- Several taxes can apply together, e.g. CGST + SGST for the home state and IGST for
-- the rest of the country. Prices include them: 18% of a price of 118.00 is 18.00.
-- The delivery charge is only taxed if a 'standard' row says applies_to_shipping.
CREATE TABLE tax_rates (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    country_code CHAR(2) NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
    region_code VARCHAR(100),                            -- as in the address's "state"; NULL = whole country
    tax_class VARCHAR(30) NOT NULL DEFAULT 'standard',   -- matches products.tax_class
    tax_name VARCHAR(50) NOT NULL,                       -- 'VAT', 'CGST' ...
    rate NUMERIC(6,4) NOT NULL CHECK (rate BETWEEN 0 AND 1),     -- 0.2000 = 20%
    applies_to_shipping BOOLEAN NOT NULL DEFAULT FALSE,  -- only read on 'standard' rows
    effective_from DATE NOT NULL,
    effective_to DATE,                                   -- first day it no longer applies
    CHECK (effective_to > effective_from),
    CONSTRAINT tax_rates_no_overlap EXCLUDE USING gist (
        country_code WITH =, (UPPER(COALESCE(region_code, ''))) WITH =, tax_class WITH =,
        tax_name WITH =, daterange(effective_from, effective_to) WITH &&
    )
);

-- =====================================================
-- 6. Orders
-- =====================================================
CREATE TABLE orders (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_no VARCHAR(30) UNIQUE NOT NULL
        DEFAULT ('ORD-' || to_char(biz_date(CURRENT_TIMESTAMP), 'YYYY') || '-' || LPAD(nextval('order_no_seq')::TEXT, 10, '0')),
    user_id INTEGER NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
    idempotency_key UUID NOT NULL,                               -- made by the client once per checkout
    status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled', 'returned')),
    payment_status VARCHAR(20) NOT NULL DEFAULT 'unpaid'         -- maintained by triggers only
        CHECK (payment_status IN ('unpaid', 'partially_paid', 'paid', 'partially_refunded', 'refunded', 'not_required')),
    currency CHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),   -- no default on purpose
    fx_rate NUMERIC(20,10) NOT NULL DEFAULT 1,                   -- into base currency; set by trigger, then frozen
    subtotal NUMERIC(12,2) NOT NULL CHECK (subtotal >= 0),       -- must equal the lines at commit
    tax NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (tax >= 0),       -- contained in total, not added to it
    shipping_fee NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (shipping_fee >= 0),
    discount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (discount >= 0),
    total NUMERIC(12,2) GENERATED ALWAYS AS (subtotal + shipping_fee - discount) STORED,
    shipping_address JSONB NOT NULL,                             -- copies, not references
    billing_address JSONB NOT NULL,                              -- keys as in addresses, see the header
    shipping_method_id INTEGER REFERENCES shipping_methods(id) ON DELETE RESTRICT,
    ip_address INET,                                             -- fraud signals
    user_agent TEXT,
    risk_score SMALLINT CHECK (risk_score BETWEEN 0 AND 100),
    risk_status VARCHAR(20) NOT NULL DEFAULT 'clear'             -- 'review' and 'rejected' stop shipping
        CHECK (risk_status IN ('clear', 'review', 'approved', 'rejected')),
    reviewed_by INTEGER REFERENCES users(user_id) ON DELETE RESTRICT,
    reviewed_at TIMESTAMPTZ,
    utm_source VARCHAR(100),                                     -- what brought this order
    utm_medium VARCHAR(100),
    utm_campaign VARCHAR(100),
    delivered_at TIMESTAMPTZ,                                    -- set by trigger; revenue counts from here
    archived_at TIMESTAMPTZ,                                     -- soft delete: hidden from admin lists only
    expires_at TIMESTAMPTZ NOT NULL DEFAULT (CURRENT_TIMESTAMP + INTERVAL '30 minutes'),  -- if still pending
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT orders_idempotent UNIQUE (user_id, idempotency_key),
    CONSTRAINT orders_total_check CHECK (total >= 0),
    CONSTRAINT orders_tax_included CHECK (tax <= subtotal + shipping_fee - discount),
    -- COALESCE: a CHECK that comes out NULL passes. Lower case would match no tax rate.
    CONSTRAINT orders_shipping_country CHECK (COALESCE(shipping_address->>'country_code', '') ~ '^[A-Z]{2}$'),
    CONSTRAINT orders_billing_country CHECK (COALESCE(billing_address->>'country_code', '') ~ '^[A-Z]{2}$'),
    CONSTRAINT orders_billing_gstin CHECK (valid_gstin(billing_address->>'gstin'))      -- NULL = private customer
);

CREATE INDEX idx_orders_user_id ON orders(user_id, created_at DESC);
CREATE INDEX idx_orders_status ON orders(status);
CREATE INDEX idx_orders_payment_status ON orders(payment_status);
CREATE INDEX idx_orders_created_at ON orders(created_at);
CREATE INDEX idx_orders_delivered_at ON orders(delivered_at);
CREATE INDEX idx_orders_risk ON orders(created_at) WHERE risk_status = 'review';
CREATE INDEX idx_orders_pending_expiry ON orders(expires_at)
    WHERE status = 'pending';

CREATE TRIGGER trigger_update_orders_updated_at
    BEFORE UPDATE ON orders
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- What the recorded money says. Only captured payments and succeeded refunds count.
CREATE FUNCTION calc_payment_status(p_order_id INTEGER, p_total NUMERIC) RETURNS TEXT AS $$
DECLARE
    v_captured NUMERIC;
    v_refunded NUMERIC;
BEGIN
    SELECT COALESCE(SUM(amount), 0) INTO v_captured
    FROM payments WHERE order_id = p_order_id AND status = 'captured';
    SELECT COALESCE(SUM(r.amount), 0) INTO v_refunded
    FROM refunds r JOIN payments p ON p.id = r.payment_id
    WHERE p.order_id = p_order_id AND r.status = 'succeeded';
    RETURN CASE
        WHEN v_captured = 0 THEN 'unpaid'
        WHEN v_refunded >= v_captured THEN 'refunded'
        -- Net of refunds, and before 'partially_refunded': a customer who was refunded
        -- a part payment and then paid in full has paid
        WHEN v_captured - v_refunded >= p_total THEN 'paid'
        WHEN v_refunded > 0 THEN 'partially_refunded'
        ELSE 'partially_paid'
    END;
END;
$$ LANGUAGE plpgsql;

-- status = where the order is; payment_status = where the money is.
--   pending -> confirmed (needs full payment) -> processing -> shipped -> delivered
-- Unshipped orders are 'cancelled' (stock returns); shipped ones are 'returned'.
CREATE FUNCTION guard_order() RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.status <> 'pending' OR NEW.payment_status <> 'unpaid' THEN
            RAISE EXCEPTION 'new orders must start as pending and unpaid';
        END IF;
        NEW.fx_rate := get_fx_rate(NEW.currency, biz_date(CURRENT_TIMESTAMP));
        NEW.delivered_at := NULL;
        RETURN NEW;
    END IF;

    IF NEW.fx_rate <> OLD.fx_rate OR NEW.idempotency_key <> OLD.idempotency_key THEN
        RAISE EXCEPTION 'order %: fx_rate and idempotency_key cannot change', OLD.order_no;
    END IF;
    NEW.delivered_at := OLD.delivered_at;
    IF NEW.status = 'delivered' AND OLD.status <> 'delivered' THEN
        NEW.delivered_at := COALESCE((SELECT MAX(delivered_at) FROM shipments WHERE order_id = OLD.id), CURRENT_TIMESTAMP);
    END IF;
    IF NEW.risk_status IS DISTINCT FROM OLD.risk_status THEN
        IF OLD.status IN ('delivered', 'returned') THEN
            RAISE EXCEPTION 'order % is %, its fraud check is closed', OLD.order_no, OLD.status;
        END IF;
        NEW.reviewed_by := COALESCE(current_app_user(), NEW.reviewed_by);
        NEW.reviewed_at := CURRENT_TIMESTAMP;
    END IF;

    -- ORDER MATTERS: this check must stay above the 'not_required' assignment below.
    -- It judges what the caller sent; calc_payment_status() never returns
    -- 'not_required', so running it afterwards would reject every free order.
    IF NEW.payment_status <> OLD.payment_status
       AND NEW.payment_status <> calc_payment_status(OLD.id, (NEW.subtotal + NEW.shipping_fee - NEW.discount)) THEN
        RAISE EXCEPTION 'order % cannot be marked %: recorded payments do not support it',
            OLD.order_no, NEW.payment_status;
    END IF;

    IF NEW.status <> OLD.status AND (OLD.status, NEW.status) NOT IN (
        ('pending', 'confirmed'),
        ('pending', 'cancelled'),
        ('confirmed', 'processing'),
        ('confirmed', 'cancelled'),
        ('processing', 'shipped'),
        ('processing', 'cancelled'),
        ('shipped', 'delivered'),
        ('shipped', 'returned'),
        ('delivered', 'returned')
    ) THEN
        RAISE EXCEPTION 'order % cannot go from % to %', OLD.order_no, OLD.status, NEW.status;
    END IF;

    IF OLD.status = 'pending' AND NEW.status = 'confirmed' THEN
        IF (NEW.subtotal + NEW.shipping_fee - NEW.discount) = 0 THEN
            NEW.payment_status := 'not_required';        -- e.g. a 100% discount code
        ELSIF NEW.payment_status <> 'paid' THEN
            RAISE EXCEPTION 'order % is %: orders need full payment before confirmation',
                OLD.order_no, NEW.payment_status;
        END IF;
    END IF;

    IF (OLD.status <> 'pending' OR OLD.payment_status <> 'unpaid') AND
       (NEW.user_id, NEW.currency, NEW.subtotal, NEW.tax, NEW.shipping_fee, NEW.discount)
       IS DISTINCT FROM
       (OLD.user_id, OLD.currency, OLD.subtotal, OLD.tax, OLD.shipping_fee, OLD.discount) THEN
        RAISE EXCEPTION 'order % is % and %, its amounts are frozen', OLD.order_no, OLD.status, OLD.payment_status;
    END IF;

    -- The tax was worked out for this place; the rest of the address may be corrected
    IF (OLD.status <> 'pending' OR OLD.payment_status <> 'unpaid') AND
       (NEW.shipping_address->>'country_code', UPPER(TRIM(NEW.shipping_address->>'state')))
       IS DISTINCT FROM (OLD.shipping_address->>'country_code', UPPER(TRIM(OLD.shipping_address->>'state'))) THEN
        RAISE EXCEPTION 'order %: country and state decide the tax and are frozen; cancel and order again', OLD.order_no;
    END IF;

    IF (NEW.user_id, NEW.currency, NEW.subtotal, NEW.shipping_fee)
       IS DISTINCT FROM (OLD.user_id, OLD.currency, OLD.subtotal, OLD.shipping_fee)
       AND EXISTS (SELECT 1 FROM discount_redemptions WHERE order_id = OLD.id) THEN
        RAISE EXCEPTION 'order % already has a discount code; only tax may still change', OLD.order_no;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_guard_order
    BEFORE INSERT OR UPDATE ON orders
    FOR EACH ROW EXECUTE FUNCTION guard_order();

-- Lines are append-only and only while pending. To change an order, cancel and re-create it.
CREATE TABLE order_items (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
    variant_id INTEGER NOT NULL REFERENCES product_variants(id) ON DELETE RESTRICT,
    sku VARCHAR(50) NOT NULL,                            -- copied at sale time
    product_name VARCHAR(400) NOT NULL,                  -- copied at sale time
    tax_class VARCHAR(30) NOT NULL,                      -- copied at sale time
    hsn_code VARCHAR(8),                                 -- copied at sale time
    qty INTEGER NOT NULL CHECK (qty > 0),
    list_price NUMERIC(12,2) NOT NULL,                   -- normal price at sale time
    unit_price NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0),   -- price charged
    line_total NUMERIC(12,2) GENERATED ALWAYS AS (qty * unit_price) STORED,
    UNIQUE (order_id, variant_id)
);

CREATE INDEX idx_order_items_variant_id ON order_items(variant_id);

CREATE TRIGGER trigger_order_items_append_only
    BEFORE UPDATE OR DELETE ON order_items
    FOR EACH ROW EXECUTE FUNCTION block_changes();

-- Copy name and prices from the catalogue, ignoring whatever the app sent, and
-- convert them to the order's currency.
-- If the price changed since the customer saw it, the subtotal check fails
-- and the app should show the new price.
CREATE FUNCTION fill_order_item() RETURNS TRIGGER AS $$
DECLARE
    v_fx NUMERIC;
BEGIN
    SELECT fx_rate INTO v_fx FROM orders WHERE id = NEW.order_id;
    SELECT v.sku, p.name || CASE WHEN v.name = 'Default' THEN '' ELSE ' - ' || v.name END,
           p.tax_class, p.hsn_code, ROUND(v.unit_price / v_fx, 2), ROUND(current_price(v) / v_fx, 2)
    INTO NEW.sku, NEW.product_name, NEW.tax_class, NEW.hsn_code, NEW.list_price, NEW.unit_price
    FROM product_variants v JOIN products p ON p.id = v.product_id
    WHERE v.id = NEW.variant_id AND v.status = 1 AND p.status = 1
      AND (p.category_id IS NULL OR p.category_id IN (SELECT id FROM v_visible_categories));
    IF NOT FOUND THEN
        RAISE EXCEPTION 'variant % is not for sale', NEW.variant_id;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_fill_order_item
    BEFORE INSERT ON order_items
    FOR EACH ROW EXECUTE FUNCTION fill_order_item();

-- Checked at COMMIT: the order has lines, its subtotal matches them, its discount
-- matches the redeemed code and its tax the tax lines (0 without any)
CREATE FUNCTION check_order_subtotal() RETURNS TRIGGER AS $$
DECLARE
    v_order_id INTEGER;
    v_subtotal NUMERIC;
    v_lines NUMERIC;
    v_discount NUMERIC;
    v_redeemed NUMERIC;
    v_tax NUMERIC;
    v_tax_lines NUMERIC;
BEGIN
    IF TG_TABLE_NAME = 'orders' THEN
        v_order_id := NEW.id;
    ELSIF TG_OP = 'DELETE' THEN                          -- only order_tax_lines can be deleted
        v_order_id := OLD.order_id;
    ELSE
        v_order_id := NEW.order_id;
    END IF;
    SELECT subtotal, discount, tax INTO v_subtotal, v_discount, v_tax FROM orders WHERE id = v_order_id;
    SELECT SUM(line_total) INTO v_lines FROM order_items WHERE order_id = v_order_id;
    IF v_lines IS NULL THEN
        RAISE EXCEPTION 'order id % has no lines', v_order_id;
    ELSIF v_lines <> v_subtotal THEN
        RAISE EXCEPTION 'order id %: subtotal % does not match its lines %', v_order_id, v_subtotal, v_lines;
    END IF;
    SELECT COALESCE(SUM(amount), 0) INTO v_redeemed FROM discount_redemptions WHERE order_id = v_order_id;
    IF v_discount <> v_redeemed THEN
        RAISE EXCEPTION 'order id %: discount % does not match its discount code %', v_order_id, v_discount, v_redeemed;
    END IF;
    SELECT COALESCE(SUM(tax_amount), 0) INTO v_tax_lines FROM order_tax_lines WHERE order_id = v_order_id;
    IF v_tax <> v_tax_lines THEN
        RAISE EXCEPTION 'order id %: tax % does not match its tax lines %', v_order_id, v_tax, v_tax_lines;
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER trigger_check_subtotal_orders
    AFTER INSERT OR UPDATE OF subtotal, discount, tax ON orders
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION check_order_subtotal();

CREATE CONSTRAINT TRIGGER trigger_check_subtotal_items
    AFTER INSERT ON order_items
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION check_order_subtotal();

-- Which tax makes up orders.tax. Must add up to it at COMMIT. Written by
-- apply_order_tax(), or by the app if it uses an outside tax service.
CREATE TABLE order_tax_lines (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
    country_code CHAR(2) NOT NULL,
    region_code VARCHAR(100),
    tax_class VARCHAR(30),                               -- which goods; NULL = the delivery charge
    tax_name VARCHAR(50) NOT NULL,
    rate NUMERIC(6,4) NOT NULL,
    taxable_amount NUMERIC(12,2) NOT NULL CHECK (taxable_amount >= 0),
    tax_amount NUMERIC(12,2) NOT NULL CHECK (tax_amount >= 0)
);

CREATE INDEX idx_order_tax_lines_order_id ON order_tax_lines(order_id);

CREATE FUNCTION guard_order_tax_line() RETURNS TRIGGER AS $$
DECLARE
    v_order orders%ROWTYPE;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'tax lines are replaced, not edited';
    END IF;
    SELECT * INTO v_order FROM orders
    WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.order_id ELSE NEW.order_id END FOR NO KEY UPDATE;
    IF v_order.status <> 'pending' OR v_order.payment_status <> 'unpaid' THEN
        RAISE EXCEPTION 'order % is % and %, its tax is frozen', v_order.order_no, v_order.status, v_order.payment_status;
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_guard_order_tax_line
    BEFORE INSERT OR UPDATE OR DELETE ON order_tax_lines
    FOR EACH ROW EXECUTE FUNCTION guard_order_tax_line();

CREATE CONSTRAINT TRIGGER trigger_check_tax_lines
    AFTER INSERT OR DELETE ON order_tax_lines
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION check_order_subtotal();

-- Works out how much of the price is tax, from tax_rates and the shipping address. Run it after the discount.
-- A country without any rates is not taxed (exports). In one with rates, every tax class needs
-- one, and the state if some rates are for a state. It must be spelt as in region_code: let the
-- customer pick it from a list, since an unknown spelling counts as another state.
-- Simplification: the discount is spread over all goods in proportion to price, even when
-- discount_code_targets limits the code to some of them. The taxable base of the targeted
-- items is then too high and that of the others too low. The total tax is only off when
-- the two are taxed at different rates, e.g. 20% off electronics in a cart with a book.
-- Ask your accountant before combining such codes with several rates, above all under VAT.
CREATE FUNCTION apply_order_tax(p_order_id INTEGER) RETURNS NUMERIC AS $$
DECLARE
    v_order orders%ROWTYPE;
    v_country TEXT;
    v_region TEXT;
    v_today DATE := biz_date(CURRENT_TIMESTAMP);
    v_class TEXT;
    v_goods NUMERIC;
    v_shipping NUMERIC;
    v_tax NUMERIC;
BEGIN
    SELECT * INTO v_order FROM orders WHERE id = p_order_id FOR NO KEY UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'order id % does not exist', p_order_id;
    END IF;
    v_country := v_order.shipping_address->>'country_code';
    v_region := UPPER(TRIM(v_order.shipping_address->>'state'));
    IF v_country IS NULL THEN
        RAISE EXCEPTION 'shipping_address needs a country_code';
    END IF;
    -- Better no order than one with the wrong tax, which nobody would notice
    IF COALESCE(v_region, '') = '' AND EXISTS (
        SELECT 1 FROM tax_rates WHERE country_code = v_country AND region_code IS NOT NULL
          AND effective_from <= v_today AND (effective_to IS NULL OR effective_to > v_today)) THEN
        RAISE EXCEPTION 'shipping_address needs a state: the tax in % depends on it', v_country;
    END IF;
    SELECT i.tax_class INTO v_class FROM order_items i
    WHERE i.order_id = p_order_id
      AND EXISTS (SELECT 1 FROM tax_rates WHERE country_code = v_country
                    AND effective_from <= v_today AND (effective_to IS NULL OR effective_to > v_today))
      AND NOT EXISTS (SELECT 1 FROM tax_rates WHERE country_code = v_country AND tax_class = i.tax_class
                    AND (region_code IS NULL OR UPPER(region_code) = v_region)
                    AND effective_from <= v_today AND (effective_to IS NULL OR effective_to > v_today)) LIMIT 1;
    IF FOUND THEN
        RAISE EXCEPTION 'no tax rate for class "%" in %; if it is not taxed, add a rate of 0', v_class, v_country;
    END IF;

    v_goods := goods_paid(p_order_id);
    v_shipping := v_order.total - v_goods;

    DELETE FROM order_tax_lines WHERE order_id = p_order_id;
    WITH parts AS (                                      -- what was paid, tax included
        -- By running total, in the same order as fill_invoice(), so nothing is lost in rounding
        SELECT tax_class, FALSE AS shipping,
               COALESCE(ROUND(upto * v_goods / NULLIF(v_order.subtotal, 0), 2)
                        - ROUND((upto - amount) * v_goods / NULLIF(v_order.subtotal, 0), 2), 0) AS gross
        FROM (SELECT tax_class, SUM(line_total) AS amount, SUM(SUM(line_total)) OVER (ORDER BY tax_class) AS upto
              FROM order_items WHERE order_id = p_order_id GROUP BY tax_class) c
        UNION ALL
        SELECT 'standard', TRUE, v_shipping
    ), live AS (
        SELECT * FROM tax_rates
        WHERE country_code = v_country AND effective_from <= v_today
          AND (effective_to IS NULL OR effective_to > v_today)
          AND (region_code IS NULL OR UPPER(region_code) = v_region)
    ), taxed AS (
        SELECT t.*, g.gross, g.shipping,
               ROUND(g.gross * t.rate / (1 + SUM(t.rate) OVER (PARTITION BY g.tax_class, g.shipping)), 2) AS amount
        FROM live t JOIN parts g ON g.tax_class = t.tax_class AND (NOT g.shipping OR t.applies_to_shipping)
        WHERE g.gross > 0 AND (t.region_code IS NOT NULL
           OR NOT EXISTS (SELECT 1 FROM live x WHERE x.region_code IS NOT NULL AND x.tax_class = t.tax_class))
    )
    -- The taxable amount is what is left, so that it and its taxes add up to the price exactly
    INSERT INTO order_tax_lines (order_id, country_code, region_code, tax_class, tax_name, rate, taxable_amount, tax_amount)
    SELECT p_order_id, country_code, region_code, CASE WHEN NOT shipping THEN tax_class END, tax_name, rate,
           gross - SUM(amount) OVER (PARTITION BY tax_class, shipping), amount
    FROM taxed ORDER BY shipping, tax_class, tax_name;

    SELECT COALESCE(SUM(tax_amount), 0) INTO v_tax FROM order_tax_lines WHERE order_id = p_order_id;
    UPDATE orders SET tax = v_tax WHERE id = p_order_id;
    RETURN v_tax;
END;
$$ LANGUAGE plpgsql;

-- Another state or country before payment: work the tax out again. Later the place is frozen.
CREATE FUNCTION retax_order() RETURNS TRIGGER AS $$
BEGIN
    PERFORM apply_order_tax(NEW.id);
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_retax_order
    AFTER UPDATE OF shipping_address ON orders
    FOR EACH ROW WHEN (NEW.status = 'pending' AND NEW.payment_status = 'unpaid'
        AND (NEW.shipping_address->>'country_code', UPPER(TRIM(NEW.shipping_address->>'state')))
            IS DISTINCT FROM (OLD.shipping_address->>'country_code', UPPER(TRIM(OLD.shipping_address->>'state'))))
    EXECUTE FUNCTION retax_order();

CREATE TABLE order_status_history (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
    old_status VARCHAR(20),
    new_status VARCHAR(20) NOT NULL,
    changed_by INTEGER REFERENCES users(user_id) ON DELETE RESTRICT,  -- NULL = system
    changed_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_order_status_history_order_id ON order_status_history(order_id);

CREATE TRIGGER trigger_order_status_history_append_only
    BEFORE UPDATE OR DELETE ON order_status_history
    FOR EACH ROW EXECUTE FUNCTION block_changes();

-- The same for payment_status
CREATE TABLE payment_status_history (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
    old_status VARCHAR(20) NOT NULL,
    new_status VARCHAR(20) NOT NULL,
    changed_by INTEGER REFERENCES users(user_id) ON DELETE RESTRICT,  -- NULL = system
    changed_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_payment_status_history_order_id ON payment_status_history(order_id);

CREATE TRIGGER trigger_payment_status_history_append_only
    BEFORE UPDATE OR DELETE ON payment_status_history
    FOR EACH ROW EXECUTE FUNCTION block_changes();

CREATE FUNCTION record_order_status() RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        INSERT INTO order_status_history (order_id, new_status, changed_by)
        VALUES (NEW.id, NEW.status, current_app_user());
    ELSIF NEW.status <> OLD.status THEN
        INSERT INTO order_status_history (order_id, old_status, new_status, changed_by)
        VALUES (NEW.id, OLD.status, NEW.status, current_app_user());
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.payment_status <> OLD.payment_status THEN
        INSERT INTO payment_status_history (order_id, old_status, new_status, changed_by)
        VALUES (NEW.id, OLD.payment_status, NEW.payment_status, current_app_user());
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_record_order_status
    AFTER INSERT OR UPDATE ON orders
    FOR EACH ROW EXECUTE FUNCTION record_order_status();

-- =====================================================
-- 7. Suppliers and purchase orders
-- =====================================================
CREATE TABLE suppliers (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    email VARCHAR(255),
    ph_no VARCHAR(20),
    tax_id VARCHAR(50),
    country_code CHAR(2) CHECK (country_code ~ '^[A-Z]{2}$'),
    status SMALLINT NOT NULL DEFAULT 1 CHECK (status IN (0, 1)),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- draft -> ordered -> partially_received -> received (both set by receiving goods).
-- Set 'received' by hand to close an order whose remainder will never come.
CREATE TABLE purchase_orders (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    po_no VARCHAR(30) UNIQUE NOT NULL DEFAULT ('PO-' || LPAD(nextval('po_no_seq')::TEXT, 8, '0')),
    supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
    status VARCHAR(20) NOT NULL DEFAULT 'draft'
        CHECK (status IN ('draft', 'ordered', 'partially_received', 'received', 'cancelled')),
    currency CHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    fx_rate NUMERIC(20,10) NOT NULL DEFAULT 1,           -- into base currency; fixed when ordered
    recoverable_tax NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (recoverable_tax >= 0),  -- VAT/GST you can reclaim
    expected_on DATE,
    ordered_at TIMESTAMPTZ,
    received_at TIMESTAMPTZ,
    created_by INTEGER DEFAULT current_app_user() REFERENCES users(user_id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_purchase_orders_supplier_id ON purchase_orders(supplier_id);

CREATE TABLE purchase_order_items (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    po_id INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE RESTRICT,
    variant_id INTEGER NOT NULL REFERENCES product_variants(id) ON DELETE RESTRICT,
    qty INTEGER NOT NULL CHECK (qty > 0),
    unit_cost NUMERIC(12,2) NOT NULL CHECK (unit_cost >= 0),     -- in the PO's currency, without recoverable tax
    received_qty INTEGER NOT NULL DEFAULT 0,                     -- set by stock_movements only
    CONSTRAINT po_items_not_over_received CHECK (received_qty BETWEEN 0 AND qty),
    UNIQUE (po_id, variant_id)
);

CREATE INDEX idx_purchase_order_items_variant_id ON purchase_order_items(variant_id);

CREATE FUNCTION guard_purchase_order() RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.status <> 'draft' THEN
            RAISE EXCEPTION 'new purchase orders must start as draft';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW.status <> OLD.status AND (OLD.status, NEW.status) NOT IN (
        ('draft', 'ordered'), ('draft', 'cancelled'), ('ordered', 'cancelled'),
        ('ordered', 'partially_received'), ('ordered', 'received'), ('partially_received', 'received')
    ) THEN
        RAISE EXCEPTION 'purchase order % cannot go from % to %', OLD.po_no, OLD.status, NEW.status;
    END IF;
    IF OLD.status <> 'draft' AND (NEW.supplier_id, NEW.currency, NEW.fx_rate, NEW.recoverable_tax)
       IS DISTINCT FROM (OLD.supplier_id, OLD.currency, OLD.fx_rate, OLD.recoverable_tax) THEN
        RAISE EXCEPTION 'purchase order % is no longer a draft', OLD.po_no;
    END IF;
    IF OLD.status = 'draft' AND NEW.status = 'ordered' THEN
        IF NOT EXISTS (SELECT 1 FROM purchase_order_items WHERE po_id = OLD.id) THEN
            RAISE EXCEPTION 'purchase order % has no items', OLD.po_no;
        END IF;
        NEW.ordered_at := CURRENT_TIMESTAMP;
        NEW.fx_rate := get_fx_rate(NEW.currency, biz_date(CURRENT_TIMESTAMP));
    ELSIF NEW.status = 'received' AND OLD.status <> 'received' THEN
        IF OLD.status = 'ordered' AND NOT EXISTS (
            SELECT 1 FROM purchase_order_items WHERE po_id = OLD.id AND received_qty > 0) THEN
            RAISE EXCEPTION 'nothing was received on purchase order %; cancel it instead', OLD.po_no;
        END IF;
        NEW.received_at := CURRENT_TIMESTAMP;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_guard_purchase_order
    BEFORE INSERT OR UPDATE ON purchase_orders
    FOR EACH ROW EXECUTE FUNCTION guard_purchase_order();

CREATE TRIGGER trigger_purchase_orders_no_delete
    BEFORE DELETE ON purchase_orders
    FOR EACH ROW EXECUTE FUNCTION block_changes();

CREATE FUNCTION guard_purchase_order_item() RETURNS TRIGGER AS $$
DECLARE
    v_status TEXT;
BEGIN
    IF TG_OP = 'UPDATE' AND NEW.received_qty <> OLD.received_qty THEN
        -- Same depth rule as guard_qty_on_hand()
        IF pg_trigger_depth() < 2 THEN
            RAISE EXCEPTION 'receive goods with receive_purchase()';
        END IF;
        RETURN NEW;
    END IF;
    SELECT status INTO v_status FROM purchase_orders
    WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.po_id ELSE NEW.po_id END FOR NO KEY UPDATE;
    IF v_status <> 'draft' OR (TG_OP = 'UPDATE' AND NEW.po_id <> OLD.po_id) THEN
        RAISE EXCEPTION 'items can only change while the purchase order is a draft';
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    IF TG_OP = 'INSERT' AND NEW.received_qty <> 0 THEN
        RAISE EXCEPTION 'receive goods with receive_purchase()';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_guard_purchase_order_item
    BEFORE INSERT OR UPDATE OR DELETE ON purchase_order_items
    FOR EACH ROW EXECUTE FUNCTION guard_purchase_order_item();

-- =====================================================
-- 8. Stock ledger: the only way to change qty_on_hand and its value
--    First stock of a new shop: reason 'opening' with unit_cost. Later: receive_purchase().
-- =====================================================
CREATE TABLE stock_movements (
    id BIGINT GENERATED ALWAYS AS IDENTITY,
    variant_id INTEGER NOT NULL REFERENCES product_variants(id) ON DELETE RESTRICT,
    order_id INTEGER REFERENCES orders(id) ON DELETE RESTRICT,
    user_id INTEGER DEFAULT current_app_user() REFERENCES users(user_id) ON DELETE RESTRICT,
    delta INTEGER NOT NULL CHECK (delta <> 0),           -- + stock in, - stock out
    reason VARCHAR(20) NOT NULL
        CHECK (reason IN ('purchase', 'sale', 'cancellation', 'return', 'damage', 'adjustment', 'opening')),
    unit_cost NUMERIC(14,4) CHECK (unit_cost >= 0),      -- base currency; see set_movement_cost()
    total_cost NUMERIC(14,2) NOT NULL,                   -- same sign as delta; set by trigger
    purchase_order_item_id INTEGER REFERENCES purchase_order_items(id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id, created_at),
    CONSTRAINT stock_movements_sign_check CHECK (
        reason = 'adjustment'
        OR (reason IN ('purchase', 'cancellation', 'return', 'opening') AND delta > 0)
        OR (reason IN ('sale', 'damage') AND delta < 0)
    )
) PARTITION BY RANGE (created_at);                     -- monthly, see create_monthly_partitions()

CREATE INDEX idx_stock_movements_variant_id ON stock_movements(variant_id, created_at);
CREATE INDEX idx_stock_movements_order_id ON stock_movements(order_id);

CREATE TRIGGER trigger_stock_movements_append_only
    BEFORE UPDATE OR DELETE ON stock_movements
    FOR EACH ROW EXECUTE FUNCTION block_changes();

-- A return needs a shipped order and cannot exceed what that order sold
CREATE FUNCTION guard_return() RETURNS TRIGGER AS $$
DECLARE
    v_status TEXT;
    v_outstanding INTEGER;
BEGIN
    IF NEW.order_id IS NULL THEN
        RAISE EXCEPTION 'a return needs its order_id';
    END IF;
    SELECT status INTO v_status FROM orders WHERE id = NEW.order_id FOR NO KEY UPDATE;
    IF v_status NOT IN ('shipped', 'delivered', 'returned') THEN
        RAISE EXCEPTION 'cannot return items from a % order', v_status;
    END IF;
    SELECT COALESCE(-SUM(delta), 0) INTO v_outstanding
    FROM stock_movements
    WHERE order_id = NEW.order_id AND variant_id = NEW.variant_id AND reason IN ('sale', 'return');
    IF NEW.delta > v_outstanding THEN
        RAISE EXCEPTION 'cannot return more than the % still sold on this order', v_outstanding;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_guard_return
    BEFORE INSERT ON stock_movements
    FOR EACH ROW WHEN (NEW.reason = 'return')
    EXECUTE FUNCTION guard_return();

-- Values every movement at moving weighted-average cost, in base currency.
--   purchase:       the PO's cost, or the unit_cost given, or the variant's cost_price
--   opening, + adjustment: the unit_cost given, or the current average, or cost_price
--   stock out:      the current average (the last unit takes whatever value is left)
--   cancellation, return: exactly what the order's units went out at
CREATE FUNCTION set_movement_cost() RETURNS TRIGGER AS $$
DECLARE
    v product_variants%ROWTYPE;
    i RECORD;
    v_qty BIGINT;
    v_value NUMERIC;
BEGIN
    IF NEW.purchase_order_item_id IS NOT NULL THEN
        SELECT t.variant_id, t.unit_cost * po.fx_rate AS cost, po.status, po.po_no INTO i
        FROM purchase_order_items t JOIN purchase_orders po ON po.id = t.po_id
        WHERE t.id = NEW.purchase_order_item_id FOR NO KEY UPDATE;
        IF NEW.reason <> 'purchase' OR i.variant_id <> NEW.variant_id THEN
            RAISE EXCEPTION 'movement does not match purchase order %', i.po_no;
        ELSIF i.status NOT IN ('ordered', 'partially_received') THEN
            RAISE EXCEPTION 'purchase order % is %, cannot receive goods', i.po_no, i.status;
        END IF;
        NEW.unit_cost := i.cost;
    END IF;

    SELECT * INTO v FROM product_variants WHERE id = NEW.variant_id FOR NO KEY UPDATE;
    IF NEW.reason IN ('cancellation', 'return') THEN
        SELECT -SUM(delta), -SUM(total_cost) INTO v_qty, v_value
        FROM stock_movements
        WHERE order_id = NEW.order_id AND variant_id = NEW.variant_id
          AND reason IN ('sale', 'cancellation', 'return');
        IF COALESCE(v_qty, 0) < NEW.delta THEN
            RAISE EXCEPTION 'cannot put back more than the order took';
        END IF;
        NEW.total_cost := ROUND(v_value * NEW.delta / v_qty, 2);
    ELSIF NEW.delta > 0 THEN
        IF NEW.reason <> 'purchase' AND NEW.unit_cost IS NULL AND v.qty_on_hand > 0 THEN
            NEW.unit_cost := v.inventory_value / v.qty_on_hand;
        END IF;
        NEW.unit_cost := COALESCE(NEW.unit_cost, v.cost_price);
        IF NEW.unit_cost IS NULL THEN
            RAISE EXCEPTION 'variant % has no cost: give unit_cost or set cost_price', v.sku;
        END IF;
        NEW.total_cost := ROUND(NEW.delta * NEW.unit_cost, 2);
    ELSIF -NEW.delta >= v.qty_on_hand THEN               -- more than there is fails later, on qty_on_hand
        NEW.total_cost := -v.inventory_value;
    ELSE
        NEW.total_cost := -ROUND(v.inventory_value * -NEW.delta / v.qty_on_hand, 2);
    END IF;
    NEW.unit_cost := ROUND(NEW.total_cost / NEW.delta, 4);
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Must sort after trigger_guard_return: that one locks the order before the variant
CREATE TRIGGER trigger_set_movement_cost
    BEFORE INSERT ON stock_movements
    FOR EACH ROW EXECUTE FUNCTION set_movement_cost();

CREATE FUNCTION apply_stock_movement() RETURNS TRIGGER AS $$
BEGIN
    UPDATE product_variants
    SET qty_on_hand = qty_on_hand + NEW.delta,
        inventory_value = inventory_value + NEW.total_cost,
        cost_price = CASE WHEN NEW.reason IN ('purchase', 'opening') THEN NEW.unit_cost ELSE cost_price END
    WHERE id = NEW.variant_id;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_apply_stock_movement
    AFTER INSERT ON stock_movements
    FOR EACH ROW EXECUTE FUNCTION apply_stock_movement();

-- Depth > 1 means the change came from another trigger. The only one meant to do
-- that is apply_stock_movement(). This check cannot tell triggers apart, so never
-- write qty_on_hand from a new trigger: insert into stock_movements instead.
CREATE FUNCTION guard_qty_on_hand() RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.qty_on_hand <> 0 OR NEW.inventory_value <> 0 THEN
            RAISE EXCEPTION 'create variants with 0 stock, then insert the stock into stock_movements';
        END IF;
    ELSIF (NEW.qty_on_hand <> OLD.qty_on_hand OR NEW.inventory_value <> OLD.inventory_value) AND pg_trigger_depth() < 2 THEN
        RAISE EXCEPTION 'change stock through stock_movements, not qty_on_hand';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_guard_qty_on_hand
    BEFORE INSERT OR UPDATE ON product_variants
    FOR EACH ROW EXECUTE FUNCTION guard_qty_on_hand();

CREATE FUNCTION record_po_receipt() RETURNS TRIGGER AS $$
DECLARE
    v_po_id INTEGER;
BEGIN
    UPDATE purchase_order_items SET received_qty = received_qty + NEW.delta
    WHERE id = NEW.purchase_order_item_id RETURNING po_id INTO v_po_id;
    UPDATE purchase_orders SET status = CASE
        WHEN EXISTS (SELECT 1 FROM purchase_order_items WHERE po_id = v_po_id AND received_qty < qty)
        THEN 'partially_received' ELSE 'received' END
    WHERE id = v_po_id;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_record_po_receipt
    AFTER INSERT ON stock_movements
    FOR EACH ROW WHEN (NEW.purchase_order_item_id IS NOT NULL)
    EXECUTE FUNCTION record_po_receipt();

CREATE FUNCTION receive_purchase(p_po_item_id INTEGER, p_qty INTEGER) RETURNS VOID AS $$
BEGIN
    PERFORM require_role('admin', 'finance');
    INSERT INTO stock_movements (variant_id, delta, reason, purchase_order_item_id)
    SELECT variant_id, p_qty, 'purchase', id FROM purchase_order_items WHERE id = p_po_item_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'purchase order item % does not exist', p_po_item_id;
    END IF;
END;
$$ LANGUAGE plpgsql;

CREATE FUNCTION record_sale_stock() RETURNS TRIGGER AS $$
DECLARE
    v_status TEXT;
BEGIN
    -- The lock stops the order being cancelled or paid while a line is added
    SELECT status INTO v_status FROM orders WHERE id = NEW.order_id FOR NO KEY UPDATE;
    IF v_status <> 'pending' THEN
        RAISE EXCEPTION 'cannot add lines to a % order', v_status;
    END IF;
    IF EXISTS (SELECT 1 FROM discount_redemptions WHERE order_id = NEW.order_id) THEN
        RAISE EXCEPTION 'add all lines before applying the discount code';
    END IF;
    INSERT INTO stock_movements (variant_id, order_id, delta, reason)
    VALUES (NEW.variant_id, NEW.order_id, -NEW.qty, 'sale');
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_record_sale_stock
    AFTER INSERT ON order_items
    FOR EACH ROW EXECUTE FUNCTION record_sale_stock();

CREATE FUNCTION restore_cancelled_stock() RETURNS TRIGGER AS $$
BEGIN
    INSERT INTO stock_movements (variant_id, order_id, delta, reason)
    SELECT variant_id, order_id, qty, 'cancellation'
    FROM order_items WHERE order_id = NEW.id
    ORDER BY variant_id;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_restore_cancelled_stock
    AFTER UPDATE ON orders
    FOR EACH ROW WHEN (NEW.status = 'cancelled' AND OLD.status <> 'cancelled')
    EXECUTE FUNCTION restore_cancelled_stock();

-- Orders not fully paid in time. Their stock goes back on sale.
-- Commits after each order, on purpose: several orders in one transaction would lock
-- variants out of order and deadlock with checkouts. p_limit caps one run (NULL = all);
-- the next run carries on. Run it outside a transaction block.
CREATE PROCEDURE cancel_expired_orders(p_limit INTEGER DEFAULT NULL) LANGUAGE plpgsql AS $$
DECLARE
    v_done INTEGER := 0;
BEGIN
    LOOP
        EXIT WHEN v_done >= p_limit;
        UPDATE orders SET status = 'cancelled'
        WHERE id = (
            SELECT id FROM orders
            WHERE status = 'pending' AND expires_at < CURRENT_TIMESTAMP
            ORDER BY expires_at LIMIT 1
            FOR UPDATE SKIP LOCKED
        );
        EXIT WHEN NOT FOUND;
        COMMIT;
        v_done := v_done + 1;
    END LOOP;
END;
$$;

-- =====================================================
-- 9. Discount codes (one per order)
--    A cancelled or expired order gives its use of the code back.
-- =====================================================
CREATE TABLE discount_codes (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    code VARCHAR(50) UNIQUE NOT NULL CHECK (code ~ '^[A-Z0-9_-]+$'),  -- stored in capitals
    description VARCHAR(255),
    kind VARCHAR(20) NOT NULL CHECK (kind IN ('percent', 'fixed', 'free_shipping')),
    value NUMERIC(12,2),                                 -- 10 = 10% or 10.00 off
    currency CHAR(3) CHECK (currency ~ '^[A-Z]{3}$'),    -- of value, max_discount, min_subtotal
    max_discount NUMERIC(12,2) CHECK (max_discount > 0), -- e.g. 20% off, up to 50.00
    min_subtotal NUMERIC(12,2) CHECK (min_subtotal > 0),
    max_uses INTEGER CHECK (max_uses > 0),               -- NULL = unlimited
    max_uses_per_user INTEGER DEFAULT 1 CHECK (max_uses_per_user > 0),
    first_order_only BOOLEAN NOT NULL DEFAULT FALSE,
    exclude_sale_items BOOLEAN NOT NULL DEFAULT FALSE,
    starts_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ends_at TIMESTAMPTZ,                                 -- NULL = no end
    status SMALLINT NOT NULL DEFAULT 1 CHECK (status IN (0, 1)),
    created_by INTEGER DEFAULT current_app_user() REFERENCES users(user_id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT discount_codes_value_ok CHECK (
        (kind = 'percent' AND value IS NOT NULL AND value > 0 AND value <= 100) OR
        (kind = 'fixed' AND value IS NOT NULL AND value > 0) OR
        (kind = 'free_shipping' AND value IS NULL)
    ),
    CONSTRAINT discount_codes_currency_needed CHECK (
        currency IS NOT NULL OR (kind <> 'fixed' AND max_discount IS NULL AND min_subtotal IS NULL)
    ),
    CONSTRAINT discount_codes_dates CHECK (ends_at > starts_at)
);

CREATE TRIGGER trigger_update_discount_codes_updated_at
    BEFORE UPDATE ON discount_codes
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- Limits a code to some products or categories (subcategories included).
-- No rows = the whole order.
CREATE TABLE discount_code_targets (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    discount_code_id INTEGER NOT NULL REFERENCES discount_codes(id) ON DELETE CASCADE,
    -- RESTRICT: losing its last target would silently widen a code to everything
    product_id INTEGER REFERENCES products(id) ON DELETE RESTRICT,
    category_id INTEGER REFERENCES categories(id) ON DELETE RESTRICT,
    CHECK (num_nonnulls(product_id, category_id) = 1),
    UNIQUE (discount_code_id, product_id),
    UNIQUE (discount_code_id, category_id)
);

-- Written by apply_discount_code(), never directly
CREATE TABLE discount_redemptions (
    order_id INTEGER PRIMARY KEY REFERENCES orders(id) ON DELETE RESTRICT,
    discount_code_id INTEGER NOT NULL REFERENCES discount_codes(id) ON DELETE RESTRICT,
    user_id INTEGER NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
    amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_discount_redemptions_code ON discount_redemptions(discount_code_id, user_id);
CREATE INDEX idx_discount_redemptions_user_id ON discount_redemptions(user_id);

CREATE TRIGGER trigger_discount_redemptions_append_only
    BEFORE UPDATE OR DELETE ON discount_redemptions
    FOR EACH ROW EXECUTE FUNCTION block_changes();

CREATE CONSTRAINT TRIGGER trigger_check_discount_redemptions
    AFTER INSERT ON discount_redemptions
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION check_order_subtotal();

CREATE TYPE discount_line AS (
    variant_id INTEGER,
    qty INTEGER,
    list_price NUMERIC,
    unit_price NUMERIC
);

-- Shared rules for preview and apply. Returns the amount or raises the reason.
-- Must stay VOLATILE: after waiting for the code's lock it has to see new redemptions.
CREATE FUNCTION calc_discount(
    p_code TEXT, p_user_id INTEGER, p_currency TEXT, p_shipping_fee NUMERIC,
    p_lines discount_line[], p_order_id INTEGER
) RETURNS NUMERIC AS $$
DECLARE
    c discount_codes%ROWTYPE;
    v_subtotal NUMERIC;
    v_eligible NUMERIC;
    v_amount NUMERIC;
BEGIN
    SELECT * INTO c FROM discount_codes WHERE code = UPPER(TRIM(p_code));
    IF NOT FOUND OR c.status = 0 OR c.starts_at > CURRENT_TIMESTAMP THEN
        RAISE EXCEPTION 'discount code is not valid';
    ELSIF c.ends_at <= CURRENT_TIMESTAMP THEN
        RAISE EXCEPTION 'discount code has expired';
    ELSIF c.currency <> p_currency THEN
        RAISE EXCEPTION 'discount code is only for % orders', c.currency;
    END IF;

    IF c.max_uses IS NOT NULL AND c.max_uses <= (
        SELECT COUNT(*) FROM discount_redemptions r JOIN orders o ON o.id = r.order_id
        WHERE r.discount_code_id = c.id AND o.status <> 'cancelled'
    ) THEN
        RAISE EXCEPTION 'discount code has been fully used';
    END IF;
    IF c.max_uses_per_user IS NOT NULL AND c.max_uses_per_user <= (
        SELECT COUNT(*) FROM discount_redemptions r JOIN orders o ON o.id = r.order_id
        WHERE r.discount_code_id = c.id AND r.user_id = p_user_id AND o.status <> 'cancelled'
    ) THEN
        RAISE EXCEPTION 'you have already used this discount code';
    END IF;
    IF c.first_order_only AND EXISTS (
        SELECT 1 FROM orders
        WHERE user_id = p_user_id AND status <> 'cancelled' AND id IS DISTINCT FROM p_order_id
    ) THEN
        RAISE EXCEPTION 'discount code is only for a first order';
    END IF;

    WITH RECURSIVE cats AS (
        SELECT category_id AS id FROM discount_code_targets
        WHERE discount_code_id = c.id AND category_id IS NOT NULL
        UNION
        SELECT k.id FROM categories k JOIN cats ON k.parent_id = cats.id
    )
    SELECT COALESCE(SUM(l.qty * l.unit_price), 0),
           COALESCE(SUM(l.qty * l.unit_price) FILTER (WHERE
               (NOT c.exclude_sale_items OR l.unit_price >= l.list_price)
               AND (NOT EXISTS (SELECT 1 FROM discount_code_targets WHERE discount_code_id = c.id)
                    OR p.category_id IN (SELECT id FROM cats)
                    OR p.id IN (SELECT product_id FROM discount_code_targets
                                WHERE discount_code_id = c.id AND product_id IS NOT NULL))
           ), 0)
    INTO v_subtotal, v_eligible
    FROM unnest(p_lines) l
    JOIN product_variants v ON v.id = l.variant_id
    JOIN products p ON p.id = v.product_id;

    IF v_subtotal < c.min_subtotal THEN
        RAISE EXCEPTION 'discount code needs an order of at least % %', c.min_subtotal, c.currency;
    ELSIF v_eligible = 0 THEN
        RAISE EXCEPTION 'discount code does not apply to these items';
    END IF;

    v_amount := CASE c.kind
        WHEN 'percent' THEN ROUND(v_eligible * c.value / 100, 2)
        WHEN 'fixed' THEN LEAST(c.value, v_eligible)
        ELSE p_shipping_fee
    END;
    v_amount := LEAST(v_amount, c.max_discount);         -- LEAST ignores NULL
    IF v_amount <= 0 THEN
        RAISE EXCEPTION 'discount code gives nothing off this order';
    END IF;
    RETURN v_amount;
END;
$$ LANGUAGE plpgsql;

-- For the cart page. Reserves nothing; p_user_id is NULL for guests; the
-- storefront pool always gets the signed-in user, whatever it sends.
-- Skips items that are not for sale, or it would give away the price of hidden products.
CREATE FUNCTION preview_discount_code(
    p_cart_id UUID, p_code TEXT, p_user_id INTEGER, p_currency TEXT, p_shipping_fee NUMERIC
) RETURNS NUMERIC AS $$
    SELECT calc_discount(p_code, CASE WHEN is_restricted_login() THEN current_app_user() ELSE p_user_id END, p_currency, p_shipping_fee, (
        SELECT array_agg(ROW(v.id, i.qty, ROUND(v.unit_price / f.fx, 2), ROUND(current_price(v) / f.fx, 2))::discount_line)
        FROM cart_items i JOIN product_variants v ON v.id = i.variant_id
        CROSS JOIN (SELECT get_fx_rate(p_currency, biz_date(CURRENT_TIMESTAMP)) AS fx) f
        WHERE i.cart_id = p_cart_id AND v.id IN (SELECT variant_id FROM v_variant_prices)
    ), NULL);
$$ LANGUAGE sql;

-- For checkout. Sets orders.discount and returns the amount.
CREATE FUNCTION apply_discount_code(p_order_id INTEGER, p_code TEXT) RETURNS NUMERIC AS $$
DECLARE
    v_order orders%ROWTYPE;
    v_code_id INTEGER;
    v_amount NUMERIC;
BEGIN
    SELECT * INTO v_order FROM orders WHERE id = p_order_id FOR NO KEY UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'order id % does not exist', p_order_id;
    ELSIF v_order.status <> 'pending' THEN
        RAISE EXCEPTION 'cannot apply a discount code to a % order', v_order.status;
    ELSIF EXISTS (SELECT 1 FROM discount_redemptions WHERE order_id = p_order_id) THEN
        RAISE EXCEPTION 'order already has a discount code';
    END IF;

    -- One checkout at a time per code, so limits hold under load
    SELECT id INTO v_code_id FROM discount_codes
    WHERE code = UPPER(TRIM(p_code)) FOR NO KEY UPDATE;

    v_amount := calc_discount(p_code, v_order.user_id, v_order.currency, v_order.shipping_fee, (
        SELECT array_agg(ROW(variant_id, qty, list_price, unit_price)::discount_line)
        FROM order_items WHERE order_id = p_order_id
    ), p_order_id);

    UPDATE orders SET discount = v_amount WHERE id = p_order_id;
    INSERT INTO discount_redemptions (order_id, discount_code_id, user_id, amount)
    VALUES (p_order_id, v_code_id, v_order.user_id, v_amount);
    RETURN v_amount;
END;
$$ LANGUAGE plpgsql;

-- Checkout in one call. Sending the same key again (double click, network retry)
-- returns the order that already exists; two calls at once wait for each other.
-- The cart is emptied, so a new key on the same cart cannot order it twice either.
-- p_context: {"ip","user_agent","utm_source","utm_medium","utm_campaign"}, all optional.
CREATE FUNCTION place_order(
    p_key UUID, p_cart_id UUID, p_currency TEXT,
    p_shipping_address JSONB, p_billing_address JSONB, p_shipping_method_id INTEGER,
    p_expected_subtotal NUMERIC,                         -- what the customer saw
    p_discount_code TEXT DEFAULT NULL, p_context JSONB DEFAULT '{}'
) RETURNS INTEGER AS $$
DECLARE
    v_user INTEGER := current_app_user();
    v_order_id INTEGER;
    v_fx NUMERIC;
    v_subtotal NUMERIC;
    v_weight BIGINT;
    v_fee NUMERIC;
    v_hidden INTEGER;
BEGIN
    IF v_user IS NULL THEN
        RAISE EXCEPTION 'sign in to place an order';
    END IF;
    -- One checkout at a time per user
    PERFORM 1 FROM users WHERE user_id = v_user FOR NO KEY UPDATE;
    SELECT id INTO v_order_id FROM orders WHERE user_id = v_user AND idempotency_key = p_key;
    IF FOUND THEN
        RETURN v_order_id;
    END IF;
    PERFORM 1 FROM carts WHERE id = p_cart_id AND (user_id = v_user OR user_id IS NULL) FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'cart not found';
    END IF;
    -- Before any amount is worked out: the errors below would tell a hidden product's price
    SELECT i.variant_id INTO v_hidden FROM cart_items i
    WHERE i.cart_id = p_cart_id AND NOT EXISTS (SELECT 1 FROM v_variant_prices x WHERE x.variant_id = i.variant_id) LIMIT 1;
    IF FOUND THEN
        RAISE EXCEPTION 'variant % is not for sale', v_hidden;
    END IF;

    v_fx := get_fx_rate(p_currency, biz_date(CURRENT_TIMESTAMP));
    SELECT SUM(i.qty * ROUND(current_price(v) / v_fx, 2)), SUM(i.qty::BIGINT * COALESCE(v.weight_grams, 0))
    INTO v_subtotal, v_weight
    FROM cart_items i JOIN product_variants v ON v.id = i.variant_id WHERE i.cart_id = p_cart_id;
    IF v_subtotal IS NULL THEN
        RAISE EXCEPTION 'cart is empty';
    ELSIF v_subtotal IS DISTINCT FROM p_expected_subtotal THEN
        RAISE EXCEPTION 'prices have changed: the subtotal is now %', v_subtotal;
    END IF;
    SELECT q.fee INTO v_fee
    FROM quote_shipping(p_shipping_address->>'country_code', v_subtotal, v_weight, p_currency) q
    WHERE q.method_id = p_shipping_method_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'this shipping method is not available for this order';
    END IF;

    INSERT INTO orders (user_id, idempotency_key, currency, subtotal, shipping_fee,
                        shipping_method_id, shipping_address, billing_address,
                        ip_address, user_agent, utm_source, utm_medium, utm_campaign)
    VALUES (v_user, p_key, p_currency, v_subtotal, v_fee,
            p_shipping_method_id, p_shipping_address, p_billing_address,
            (p_context->>'ip')::INET, p_context->>'user_agent',
            LEFT(p_context->>'utm_source', 100), LEFT(p_context->>'utm_medium', 100), LEFT(p_context->>'utm_campaign', 100))
    RETURNING id INTO v_order_id;
    INSERT INTO order_items (order_id, variant_id, qty)
    SELECT v_order_id, variant_id, qty FROM cart_items WHERE cart_id = p_cart_id ORDER BY variant_id;
    IF p_discount_code IS NOT NULL THEN
        PERFORM apply_discount_code(v_order_id, p_discount_code);
    END IF;
    PERFORM apply_order_tax(v_order_id);
    DELETE FROM cart_items WHERE cart_id = p_cart_id;
    UPDATE orders SET status = 'confirmed' WHERE id = v_order_id AND total = 0;   -- nothing to pay
    RETURN v_order_id;
END;
$$ LANGUAGE plpgsql;

-- =====================================================
-- 10. Payments, refunds, shipments (amounts are in the order's currency)
-- =====================================================
-- A list, so that a typo cannot split the reports
CREATE TABLE payment_providers (
    code VARCHAR(30) PRIMARY KEY CHECK (code ~ '^[a-z0-9_]+$'),
    name VARCHAR(100) NOT NULL
);

-- !! Add every provider you use before taking payments !! 'internal' is redeem_gift_card()
INSERT INTO payment_providers (code, name) VALUES
    ('internal', 'Gift cards and store credit'), ('stripe', 'Stripe'), ('razorpay', 'Razorpay'),
    ('bank_transfer', 'Direct bank transfer');

CREATE TABLE payments (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
    method VARCHAR(20) NOT NULL
        CHECK (method IN ('card', 'upi', 'netbanking', 'wallet', 'bank_transfer', 'gift_card')),
    provider VARCHAR(30) NOT NULL REFERENCES payment_providers(code) ON DELETE RESTRICT,
    provider_payment_id VARCHAR(255),                    -- never store card numbers
    amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
    status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'authorized', 'captured', 'failed')),
    failure_reason TEXT,
    recorded_by INTEGER DEFAULT current_app_user() REFERENCES users(user_id) ON DELETE RESTRICT,
    captured_at TIMESTAMPTZ,                             -- set by trigger when money arrives
    gift_card_id INTEGER,                                -- foreign key added in section 13
    gateway_fee NUMERIC(12,2) CHECK (gateway_fee >= 0),  -- order's currency; set once
    settled_at TIMESTAMPTZ,                              -- when it reached the bank; needs gateway_fee first
    settled_amount NUMERIC(12,2) CHECK (settled_amount >= 0),    -- what reached it, base currency; NULL = amount - fee
    settlement_ref VARCHAR(255),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (provider, provider_payment_id),              -- repeated webhooks cannot double-record
    -- Captured money needs evidence: a provider reference
    CONSTRAINT payments_evidence_check CHECK (status <> 'captured' OR provider_payment_id IS NOT NULL),
    CONSTRAINT payments_gift_card CHECK ((method = 'gift_card') = (gift_card_id IS NOT NULL)),
    CONSTRAINT payments_fee_needs_capture CHECK (
        (gateway_fee IS NULL AND settled_at IS NULL AND settled_amount IS NULL)
        OR (status = 'captured' AND method <> 'gift_card' AND gateway_fee <= amount
            AND (settled_at IS NULL OR gateway_fee IS NOT NULL)
            AND (settled_amount IS NULL) = (settled_at IS NULL)))
);

CREATE INDEX idx_payments_order_id ON payments(order_id);
CREATE INDEX idx_payments_unsettled ON payments(captured_at)
    WHERE status = 'captured' AND settled_at IS NULL AND method <> 'gift_card';

CREATE TRIGGER trigger_update_payments_updated_at
    BEFORE UPDATE ON payments
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER trigger_payments_no_delete
    BEFORE DELETE ON payments
    FOR EACH ROW EXECUTE FUNCTION block_changes();

CREATE FUNCTION guard_payment() RETURNS TRIGGER AS $$
DECLARE
    v_fx NUMERIC;
BEGIN
    IF TG_OP = 'UPDATE' AND OLD.status = 'captured' AND
       (NEW.order_id, NEW.method, NEW.provider, NEW.provider_payment_id, NEW.amount, NEW.status, NEW.recorded_by, NEW.captured_at, NEW.gift_card_id)
       IS DISTINCT FROM
       (OLD.order_id, OLD.method, OLD.provider, OLD.provider_payment_id, OLD.amount, OLD.status, OLD.recorded_by, OLD.captured_at, OLD.gift_card_id) THEN
        RAISE EXCEPTION 'payment % is captured and cannot change; record a refund instead', OLD.id;
    END IF;
    IF TG_OP = 'UPDATE' AND (
        (OLD.gateway_fee IS NOT NULL AND NEW.gateway_fee IS DISTINCT FROM OLD.gateway_fee)
        OR (OLD.settled_at IS NOT NULL
            AND (NEW.settled_at, NEW.settled_amount) IS DISTINCT FROM (OLD.settled_at, OLD.settled_amount))) THEN
        RAISE EXCEPTION 'payment %: fee and settlement are already in the books', OLD.id;
    END IF;
    SELECT fx_rate INTO v_fx FROM orders WHERE id = NEW.order_id;
    IF NEW.settled_at IS NOT NULL THEN
        NEW.settled_amount := COALESCE(NEW.settled_amount,
            ROUND(NEW.amount * v_fx, 2) - ROUND(NEW.gateway_fee * v_fx, 2));
    END IF;
    IF NEW.status = 'captured' THEN
        NEW.captured_at := COALESCE(NEW.captured_at, CURRENT_TIMESTAMP);
    ELSE
        NEW.captured_at := NULL;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_guard_payment
    BEFORE INSERT OR UPDATE ON payments
    FOR EACH ROW EXECUTE FUNCTION guard_payment();

CREATE TABLE refunds (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    payment_id INTEGER NOT NULL REFERENCES payments(id) ON DELETE RESTRICT,
    provider_refund_id VARCHAR(255),
    amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
    reason TEXT,
    override_reason TEXT CHECK (TRIM(override_reason) <> ''),    -- why it may exceed refund_limit()
    return_fee NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (return_fee >= 0),  -- kept back for the return; set by trigger, not part of amount
    status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed')),
    created_by INTEGER DEFAULT current_app_user() REFERENCES users(user_id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (payment_id, provider_refund_id)
);

CREATE TRIGGER trigger_update_refunds_updated_at
    BEFORE UPDATE ON refunds
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- What the goods of an order cost the customer after discount, tax included
CREATE FUNCTION goods_paid(p_order_id INTEGER) RETURNS NUMERIC AS $$
BEGIN
    RETURN (SELECT o.subtotal - CASE WHEN c.kind = 'free_shipping' THEN 0 ELSE o.discount END
            FROM orders o
            LEFT JOIN discount_redemptions r ON r.order_id = o.id
            LEFT JOIN discount_codes c ON c.id = r.discount_code_id
            WHERE o.id = p_order_id);
END;
$$ LANGUAGE plpgsql STABLE;

-- What the customer paid for the items of a return, after discount, tax included. The
-- return fee is not off yet: for "you get back", show GREATEST(return_goods(id) - return_fee, 0).
-- Customers only get an answer for their own returns.
CREATE FUNCTION return_goods(p_return_id INTEGER) RETURNS NUMERIC AS $$
BEGIN
    PERFORM 1 FROM returns t JOIN orders o ON o.id = t.order_id WHERE t.id = p_return_id
        AND (o.user_id = current_app_user() OR can_view('admin', 'support', 'finance'));
    IF NOT FOUND THEN
        RAISE EXCEPTION 'return not found';
    END IF;
    RETURN (SELECT COALESCE(ROUND(SUM(i.line_total * goods_paid(o.id) / NULLIF(o.subtotal, 0) * ri.qty / i.qty), 2), 0)
            FROM return_items ri
            JOIN order_items i ON i.id = ri.order_item_id
            JOIN orders o ON o.id = i.order_id
            WHERE ri.return_id = p_return_id);
END;
$$ LANGUAGE plpgsql STABLE;

-- The most a delivered order may be refunded in all: its goods with their tax, less the fees
-- of its returns, plus anything the customer paid in excess. The delivery charge is kept.
CREATE FUNCTION refund_limit(p_order_id INTEGER) RETURNS NUMERIC AS $$
BEGIN
    RETURN goods_paid(p_order_id)
        - (SELECT COALESCE(SUM(LEAST(return_fee, return_goods(id))), 0) FROM returns
           WHERE order_id = p_order_id AND status NOT IN ('rejected', 'cancelled'))
        + GREATEST((SELECT COALESCE(SUM(amount), 0) FROM payments WHERE order_id = p_order_id AND status = 'captured')
                   - (SELECT total FROM orders WHERE id = p_order_id), 0);
END;
$$ LANGUAGE plpgsql STABLE;

-- Refunds can never add up to more than was captured, nor after delivery to more than
-- refund_limit(), unless override_reason says why
CREATE FUNCTION guard_refund() RETURNS TRIGGER AS $$
DECLARE
    v_payment payments%ROWTYPE;
    v_other NUMERIC;
    v_delivered TIMESTAMPTZ;
    v_limit NUMERIC;
    v_return_id INTEGER;
BEGIN
    NEW.return_fee := CASE WHEN TG_OP = 'UPDATE' THEN OLD.return_fee ELSE 0 END;
    IF TG_OP = 'UPDATE' AND OLD.status = 'succeeded' AND
       (NEW.payment_id, NEW.amount, NEW.status) IS DISTINCT FROM (OLD.payment_id, OLD.amount, OLD.status) THEN
        RAISE EXCEPTION 'refund % has succeeded and cannot change', OLD.id;
    END IF;
    IF NEW.status = 'failed' THEN
        RETURN NEW;
    END IF;
    SELECT * INTO v_payment FROM payments WHERE id = NEW.payment_id FOR NO KEY UPDATE;
    IF v_payment.status <> 'captured' THEN
        RAISE EXCEPTION 'payment % is %, only captured payments can be refunded', v_payment.id, v_payment.status;
    END IF;
    SELECT COALESCE(SUM(amount), 0) INTO v_other
    FROM refunds WHERE payment_id = NEW.payment_id AND status <> 'failed' AND id <> NEW.id;
    IF v_other + NEW.amount > v_payment.amount THEN
        RAISE EXCEPTION 'refunds (%) would exceed payment (%)', v_other + NEW.amount, v_payment.amount;
    END IF;
    -- Not when a pending refund merely succeeds: that money has already left
    IF NEW.override_reason IS NULL AND (TG_OP = 'INSERT' OR OLD.status = 'failed' OR OLD.override_reason IS NOT NULL
       OR (NEW.payment_id, NEW.amount) IS DISTINCT FROM (OLD.payment_id, OLD.amount)) THEN
        SELECT delivered_at INTO v_delivered FROM orders WHERE id = v_payment.order_id FOR NO KEY UPDATE;
        IF v_delivered IS NOT NULL THEN
            SELECT COALESCE(SUM(r.amount), 0) INTO v_other
            FROM refunds r JOIN payments p ON p.id = r.payment_id
            WHERE p.order_id = v_payment.order_id AND r.status <> 'failed' AND r.id <> NEW.id;
            v_limit := refund_limit(v_payment.order_id);
            IF v_other + NEW.amount > v_limit THEN
                RAISE EXCEPTION 'refunds (%) would exceed the goods less return fees (%); give an override_reason if this is intended',
                    v_other + NEW.amount, v_limit;
            END IF;
        END IF;
    END IF;
    -- The first refund of a return carries its fee, as far as it really was kept back
    IF TG_OP = 'UPDATE' AND NEW.status = 'succeeded' AND OLD.status <> 'succeeded' THEN
        -- Lock the order first: two refunds of one return, on different payments, would
        -- otherwise both see no fee yet and book it twice
        SELECT delivered_at INTO v_delivered FROM orders WHERE id = v_payment.order_id FOR NO KEY UPDATE;
        SELECT return_id INTO v_return_id FROM return_refunds WHERE refund_id = NEW.id;
        IF FOUND AND v_delivered IS NOT NULL THEN
            SELECT GREATEST(LEAST(t.return_fee - x.fees, return_goods(t.id) - x.fees - x.paid - NEW.amount), 0) INTO NEW.return_fee
            FROM returns t CROSS JOIN LATERAL (
                SELECT COALESCE(SUM(r.return_fee), 0) AS fees, COALESCE(SUM(r.amount), 0) AS paid
                FROM return_refunds l JOIN refunds r ON r.id = l.refund_id
                WHERE l.return_id = t.id AND r.status = 'succeeded' AND r.id <> NEW.id) x
            WHERE t.id = v_return_id;
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_guard_refund
    BEFORE INSERT OR UPDATE ON refunds
    FOR EACH ROW EXECUTE FUNCTION guard_refund();

CREATE TRIGGER trigger_refunds_no_delete
    BEFORE DELETE ON refunds
    FOR EACH ROW EXECUTE FUNCTION block_changes();

-- The only place payment_status is set. Also confirms orders once paid.
-- A payment landing on a cancelled order is recorded but does not revive it.
CREATE FUNCTION sync_order_payment() RETURNS TRIGGER AS $$
DECLARE
    v_order_id INTEGER;
    v_total NUMERIC;
    v_new TEXT;
BEGIN
    IF TG_TABLE_NAME = 'payments' THEN
        v_order_id := NEW.order_id;
    ELSE
        SELECT order_id INTO v_order_id FROM payments WHERE id = NEW.payment_id;
    END IF;
    -- Lock first, so two part payments at once both get counted
    SELECT total INTO v_total FROM orders WHERE id = v_order_id FOR NO KEY UPDATE;
    v_new := calc_payment_status(v_order_id, v_total);
    UPDATE orders
    SET payment_status = v_new,
        status = CASE WHEN status = 'pending' AND v_new = 'paid'
                      THEN 'confirmed' ELSE status END
    WHERE id = v_order_id AND payment_status <> v_new;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_sync_payment
    AFTER INSERT OR UPDATE ON payments
    FOR EACH ROW WHEN (NEW.status = 'captured')
    EXECUTE FUNCTION sync_order_payment();

CREATE TRIGGER trigger_sync_refund
    AFTER INSERT OR UPDATE ON refunds
    FOR EACH ROW WHEN (NEW.status = 'succeeded')
    EXECUTE FUNCTION sync_order_payment();

-- Orders that sold nothing but still hold the customer's money: cancelled (late payment, or
-- cancelled after paying), or returned without ever being delivered. Check this daily and refund them. For admins: covers all users.
CREATE VIEW v_refunds_owed AS
SELECT o.id AS order_id, o.order_no, o.user_id, o.currency,
       SUM(p.amount - COALESCE(r.refunded, 0)) AS amount_owed
FROM orders o
JOIN payments p ON p.order_id = o.id AND p.status = 'captured'
LEFT JOIN (SELECT payment_id, SUM(amount) AS refunded FROM refunds
           WHERE status = 'succeeded' GROUP BY payment_id) r ON r.payment_id = p.id
WHERE (o.status = 'cancelled' OR (o.status = 'returned' AND o.delivered_at IS NULL))
  AND (SELECT can_view('admin', 'support', 'finance'))
GROUP BY o.id
HAVING SUM(p.amount - COALESCE(r.refunded, 0)) > 0;

CREATE TABLE shipments (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
    courier VARCHAR(100) NOT NULL,
    tracking_no VARCHAR(100),
    shipped_at TIMESTAMPTZ,
    delivered_at TIMESTAMPTZ,
    cost NUMERIC(12,2) CHECK (cost >= 0),                -- base currency. For analysis only: the
                                                         -- courier's invoice goes into expenses
    weight_grams INTEGER CHECK (weight_grams > 0),
    length_mm INTEGER CHECK (length_mm > 0),
    width_mm INTEGER CHECK (width_mm > 0),
    height_mm INTEGER CHECK (height_mm > 0),
    label_url TEXT,
    created_by INTEGER DEFAULT current_app_user() REFERENCES users(user_id) ON DELETE RESTRICT,  -- later edits: audit_log
    status VARCHAR(20) GENERATED ALWAYS AS (             -- follows the dates, never set it
        CASE WHEN delivered_at IS NOT NULL THEN 'delivered'
             WHEN shipped_at IS NOT NULL THEN 'in_transit'
             ELSE 'preparing' END) STORED,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (courier, tracking_no),
    CONSTRAINT shipments_dates CHECK (
        delivered_at IS NULL OR (shipped_at IS NOT NULL AND delivered_at >= shipped_at)
    )
);

CREATE FUNCTION guard_shipment() RETURNS TRIGGER AS $$
DECLARE
    v_status TEXT;
    v_risk TEXT;
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF OLD.shipped_at IS NOT NULL THEN
            RAISE EXCEPTION 'shipment % has been dispatched and cannot be deleted', OLD.id;
        END IF;
        RETURN OLD;
    END IF;
    IF TG_OP = 'UPDATE' AND (
        NEW.order_id <> OLD.order_id
        OR (OLD.shipped_at IS NOT NULL AND NEW.shipped_at IS NULL)
        OR (OLD.delivered_at IS NOT NULL AND NEW.delivered_at IS NULL)
    ) THEN
        RAISE EXCEPTION 'shipment % cannot move to another order or be un-shipped', OLD.id;
    END IF;
    -- New shipments and dispatches need a live order
    IF TG_OP = 'INSERT' OR (OLD.shipped_at IS NULL AND NEW.shipped_at IS NOT NULL) THEN
        -- Not FOR SHARE: sync_order_shipment() updates this row next, and two
        -- parcels upgrading a shared lock at once would deadlock
        SELECT status, risk_status INTO v_status, v_risk FROM orders WHERE id = NEW.order_id FOR NO KEY UPDATE;
        IF v_status IN ('pending', 'cancelled', 'returned', 'delivered') THEN
            RAISE EXCEPTION 'cannot ship a % order', v_status;
        ELSIF v_risk IN ('review', 'rejected') THEN
            RAISE EXCEPTION 'cannot ship: the fraud check of this order is %', v_risk;
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_guard_shipment
    BEFORE INSERT OR UPDATE OR DELETE ON shipments
    FOR EACH ROW EXECUTE FUNCTION guard_shipment();

-- Moves the order along with its parcels: 'shipped' when the first one leaves,
-- 'delivered' when every one has arrived. Steps through each status so that
-- guard_order() and the status history see the normal path.
-- Also runs when an undispatched parcel is deleted: the rest may all have arrived.
CREATE FUNCTION sync_order_shipment() RETURNS TRIGGER AS $$
DECLARE
    v_order_id INTEGER;
    v_status TEXT;
BEGIN
    IF TG_OP = 'DELETE' THEN
        v_order_id := OLD.order_id;
    ELSE
        v_order_id := NEW.order_id;
    END IF;
    SELECT status INTO v_status FROM orders WHERE id = v_order_id FOR NO KEY UPDATE;
    IF TG_OP <> 'DELETE' THEN                            -- a deletion never ships an order
        IF v_status = 'confirmed' THEN
            UPDATE orders SET status = 'processing' WHERE id = v_order_id;
            v_status := 'processing';
        END IF;
        IF v_status = 'processing' THEN
            UPDATE orders SET status = 'shipped' WHERE id = v_order_id;
            v_status := 'shipped';
        END IF;
    END IF;
    IF v_status = 'shipped' AND NOT EXISTS (
        SELECT 1 FROM shipments WHERE order_id = v_order_id AND delivered_at IS NULL
    ) THEN
        UPDATE orders SET status = 'delivered' WHERE id = v_order_id;
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_sync_shipment
    AFTER INSERT OR UPDATE ON shipments
    FOR EACH ROW WHEN (NEW.shipped_at IS NOT NULL)
    EXECUTE FUNCTION sync_order_shipment();

CREATE TRIGGER trigger_sync_shipment_delete
    AFTER DELETE ON shipments
    FOR EACH ROW EXECUTE FUNCTION sync_order_shipment();

-- The other direction, checked at COMMIT: an order cannot be marked shipped or
-- delivered by hand unless its shipments say the same, nor returned unless every unit
-- came back through a return (that would write off what the customer owes).
CREATE FUNCTION check_order_shipped() RETURNS TRIGGER AS $$
BEGIN
    IF NEW.status = 'returned' THEN
        IF (SELECT SUM(delta) FROM stock_movements WHERE order_id = NEW.id AND reason IN ('sale', 'return')) <> 0 THEN
            RAISE EXCEPTION 'order % is marked returned but not every item came back; use returns', NEW.order_no;
        END IF;
    ELSIF NOT EXISTS (
        SELECT 1 FROM shipments WHERE order_id = NEW.id AND shipped_at IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'order % is marked % but has no dispatched shipment', NEW.order_no, NEW.status;
    ELSIF NEW.status = 'delivered' AND EXISTS (
        SELECT 1 FROM shipments WHERE order_id = NEW.id AND delivered_at IS NULL
    ) THEN
        RAISE EXCEPTION 'order % is marked delivered but a shipment has not arrived', NEW.order_no;
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER trigger_check_order_shipped
    AFTER UPDATE OF status ON orders
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW WHEN (NEW.status IN ('shipped', 'delivered', 'returned') AND NEW.status IS DISTINCT FROM OLD.status)
    EXECUTE FUNCTION check_order_shipped();

CREATE INDEX idx_shipments_order_id ON shipments(order_id);

-- =====================================================
-- 11. Invoices
--    Numbered from a counter row, not a sequence: a rollback leaves no gap.
-- =====================================================
CREATE TABLE invoice_counters (
    year SMALLINT PRIMARY KEY,
    last_no INTEGER NOT NULL
);

CREATE TABLE invoices (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id INTEGER UNIQUE NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
    -- Everything down to tax_breakdown is filled in by the trigger from the order.
    -- total = subtotal + shipping_fee - discount, all with tax; print tax as "of which GST"
    invoice_no VARCHAR(16) UNIQUE NOT NULL,              -- GST allows 16 characters at most
    seller_name VARCHAR(255) NOT NULL,
    seller_address TEXT NOT NULL,
    seller_gstin VARCHAR(15) NOT NULL,
    billing_address JSONB NOT NULL,                      -- with the customer's "gstin" if they gave one
    shipping_address JSONB NOT NULL,
    place_of_supply VARCHAR(100),                        -- the state it was sent to
    -- One per item, then the delivery charge. price and amount are with tax, amount after discount:
    -- [{"name":"...","sku":"...","hsn":"8471","qty":1,"price":118.00,"discount":0.00,"amount":118.00,
    --   "taxable":100.00,"tax_rate":18,"tax":18.00}]    tax_breakdown splits it into CGST, SGST, IGST
    lines JSONB NOT NULL,
    currency CHAR(3) NOT NULL,
    subtotal NUMERIC(12,2) NOT NULL,
    tax NUMERIC(12,2) NOT NULL,
    shipping_fee NUMERIC(12,2) NOT NULL,
    discount NUMERIC(12,2) NOT NULL,
    total NUMERIC(12,2) NOT NULL,
    amount_due NUMERIC(12,2) NOT NULL,                   -- at issue; 0, as orders are paid before they are invoiced
    tax_breakdown JSONB NOT NULL DEFAULT '[]',           -- e.g. [{"name":"GST","rate":18,"taxable":100.00,"amount":18.00}]; tax_class null = delivery
    file_path TEXT,                                      -- the only column that may change later
    issued_by INTEGER DEFAULT current_app_user() REFERENCES users(user_id) ON DELETE RESTRICT,
    issued_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_invoices_issued_at ON invoices(issued_at);

CREATE FUNCTION fill_invoice() RETURNS TRIGGER AS $$
DECLARE
    v_order orders%ROWTYPE;
    v_year SMALLINT := EXTRACT(YEAR FROM biz_date(CURRENT_TIMESTAMP));   -- not the server's year
    v_no INTEGER;
    v_company company_settings%ROWTYPE;
    v_goods NUMERIC := goods_paid(NEW.order_id);
BEGIN
    SELECT * INTO v_company FROM company_settings;
    IF v_company.legal_name IS NULL OR v_company.address IS NULL OR v_company.gstin IS NULL THEN
        RAISE EXCEPTION 'fill in legal_name, address and gstin in company_settings before issuing invoices';
    END IF;
    SELECT * INTO v_order FROM orders WHERE id = NEW.order_id FOR SHARE;
    IF v_order.status IN ('pending', 'cancelled') THEN
        RAISE EXCEPTION 'cannot invoice a % order', v_order.status;
    ELSIF v_order.payment_status IN ('unpaid', 'partially_paid') THEN
        RAISE EXCEPTION 'cannot invoice an order that is %', v_order.payment_status;
    END IF;
    INSERT INTO invoice_counters AS c (year, last_no) VALUES (v_year, 1)
    ON CONFLICT (year) DO UPDATE SET last_no = c.last_no + 1
    RETURNING last_no INTO v_no;

    NEW.invoice_no := 'INV-' || v_year || '-' || LPAD(v_no::TEXT, 7, '0');
    NEW.seller_name := v_company.legal_name;
    NEW.seller_address := v_company.address;
    NEW.seller_gstin := v_company.gstin;
    NEW.billing_address := v_order.billing_address;
    NEW.shipping_address := v_order.shipping_address;
    NEW.place_of_supply := LEFT(TRIM(v_order.shipping_address->>'state'), 100);
    NEW.currency := v_order.currency;
    NEW.subtotal := v_order.subtotal;
    NEW.tax := v_order.tax;
    NEW.shipping_fee := v_order.shipping_fee;
    NEW.discount := v_order.discount;
    NEW.total := v_order.total;
    -- Discount and tax are shared out by running totals, so the lines add up to the cent
    WITH tax AS (
        SELECT tax_class, SUM(tax_amount) AS tax, SUM(rate) * 100 AS rate
        FROM order_tax_lines WHERE order_id = NEW.order_id GROUP BY tax_class
    ), item AS (
        SELECT i.*, COALESCE(i.hsn_code, p.hsn_code) AS hsn, COALESCE(t.rate, 0) AS rate, COALESCE(t.tax, 0) AS class_tax,
               SUM(i.line_total) OVER (PARTITION BY i.tax_class) AS class_total,
               SUM(i.line_total) OVER (PARTITION BY i.tax_class ORDER BY i.id) AS class_upto,
               SUM(i.line_total) OVER (ORDER BY i.tax_class, i.id) AS upto
        FROM order_items i
        JOIN product_variants v ON v.id = i.variant_id JOIN products p ON p.id = v.product_id
        LEFT JOIN tax t ON t.tax_class = i.tax_class
        WHERE i.order_id = NEW.order_id
    ), line AS (
        SELECT id, product_name, sku, hsn, qty, unit_price, line_total, rate,
               COALESCE(ROUND(upto * v_goods / NULLIF(v_order.subtotal, 0), 2)
                        - ROUND((upto - line_total) * v_goods / NULLIF(v_order.subtotal, 0), 2), 0) AS amount,
               COALESCE(ROUND(class_upto * class_tax / NULLIF(class_total, 0), 2)
                        - ROUND((class_upto - line_total) * class_tax / NULLIF(class_total, 0), 2), 0) AS tax
        FROM item
        UNION ALL
        SELECT NULL, 'Delivery', NULL, v_company.delivery_sac, 1, v_order.shipping_fee, v_order.shipping_fee,
               COALESCE((SELECT rate FROM tax WHERE tax_class IS NULL), 0), v_order.total - v_goods,
               COALESCE((SELECT tax FROM tax WHERE tax_class IS NULL), 0)
        WHERE v_order.shipping_fee > 0
    )
    SELECT jsonb_agg(jsonb_build_object('name', product_name, 'sku', sku, 'hsn', hsn, 'qty', qty, 'price', unit_price,
               'discount', line_total - amount, 'amount', amount, 'taxable', amount - tax,
               'tax_rate', rate, 'tax', tax) ORDER BY id NULLS LAST)
    INTO NEW.lines FROM line;
    NEW.tax_breakdown := (
        SELECT COALESCE(jsonb_agg(jsonb_build_object('name', tax_name, 'rate', rate * 100, 'tax_class', tax_class,
                                  'taxable', taxable_amount, 'amount', tax_amount) ORDER BY id), '[]')
        FROM order_tax_lines WHERE order_id = NEW.order_id);
    NEW.amount_due := GREATEST(v_order.total - (
        SELECT COALESCE(SUM(amount), 0) FROM payments
        WHERE order_id = NEW.order_id AND status = 'captured'), 0);
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_fill_invoice
    BEFORE INSERT ON invoices
    FOR EACH ROW EXECUTE FUNCTION fill_invoice();

CREATE TRIGGER trigger_invoices_no_delete
    BEFORE DELETE ON invoices
    FOR EACH ROW EXECUTE FUNCTION block_changes();

CREATE TRIGGER trigger_invoices_frozen
    BEFORE UPDATE ON invoices
    FOR EACH ROW WHEN (to_jsonb(NEW) - 'file_path' IS DISTINCT FROM to_jsonb(OLD) - 'file_path')
    EXECUTE FUNCTION block_changes();

-- What to show the customer after checkout and in "My orders".
-- The storefront pool gets the signed-in customer's orders; the others need WHERE user_id = $1.
CREATE VIEW v_order_summary AS
SELECT o.id AS order_id, o.order_no, o.user_id, o.status, o.payment_status,
       o.currency, o.total, paid.amount AS amount_received,
       CASE
           WHEN o.status = 'cancelled' THEN 'cancelled'
           WHEN o.status = 'returned' THEN 'returned'
           WHEN o.status = 'pending' THEN 'awaiting_payment'
           ELSE 'confirmed'
       END AS customer_state,
       o.status NOT IN ('pending', 'cancelled', 'returned') AS show_confirmation,
       i.invoice_no, i.file_path AS invoice_file
FROM orders o
LEFT JOIN invoices i ON i.order_id = o.id
CROSS JOIN LATERAL (
    SELECT COALESCE(SUM(amount), 0) AS amount FROM payments
    WHERE order_id = o.id AND status = 'captured'
) paid
WHERE o.user_id = (SELECT current_app_user()) OR (SELECT can_view('admin', 'support', 'finance'));

-- =====================================================
-- 12. Returns (RMA)
--     requested -> approved -> received -> completed   (or rejected / cancelled)
--     Once received, inspect each line: 'restock' or 'scrap' is final and writes the stock
--     ledger; 'refurbish' means being repaired, decide restock or scrap afterwards.
--     Refund refund_for_return() through refunds, then link each refund to the return in return_refunds.
-- =====================================================
CREATE TABLE returns (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    rma_no VARCHAR(30) UNIQUE NOT NULL DEFAULT ('RMA-' || LPAD(nextval('rma_no_seq')::TEXT, 10, '0')),
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
    status VARCHAR(20) NOT NULL DEFAULT 'requested'
        CHECK (status IN ('requested', 'approved', 'received', 'completed', 'rejected', 'cancelled')),
    reason VARCHAR(30) NOT NULL
        CHECK (reason IN ('damaged', 'defective', 'wrong_item', 'not_as_described', 'changed_mind', 'undelivered', 'other')),
    note TEXT,
    return_fee NUMERIC(12,2) NOT NULL CHECK (return_fee >= 0),   -- order's currency, tax included; NULL on insert = default, see guard_rma()
    created_by INTEGER DEFAULT current_app_user() REFERENCES users(user_id) ON DELETE RESTRICT,
    received_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_returns_order_id ON returns(order_id);
CREATE INDEX idx_returns_status ON returns(status, created_at);

CREATE TRIGGER trigger_update_returns_updated_at
    BEFORE UPDATE ON returns
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TABLE return_items (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    return_id INTEGER NOT NULL REFERENCES returns(id) ON DELETE RESTRICT,
    order_item_id INTEGER NOT NULL REFERENCES order_items(id) ON DELETE RESTRICT,
    qty INTEGER NOT NULL CHECK (qty > 0),
    disposition VARCHAR(20) CHECK (disposition IN ('restock', 'refurbish', 'scrap')),   -- NULL = not inspected
    inspection_note TEXT,
    inspected_by INTEGER REFERENCES users(user_id) ON DELETE RESTRICT,
    UNIQUE (return_id, order_item_id)
);

CREATE INDEX idx_return_items_order_item_id ON return_items(order_item_id);

-- What sending goods back costs the customer. Nothing if it was our mistake, or if the order
-- was never delivered: then the customer gets everything back. The app can show it on the
-- return form. Customers only get an answer for their own orders.
CREATE FUNCTION default_return_fee(p_order_id INTEGER, p_reason TEXT) RETURNS NUMERIC AS $$
BEGIN
    PERFORM 1 FROM orders WHERE id = p_order_id
        AND (user_id = current_app_user() OR can_view('admin', 'support', 'finance'));
    IF NOT FOUND THEN
        RAISE EXCEPTION 'order not found';
    END IF;
    RETURN (SELECT CASE WHEN delivered_at IS NULL
                          OR p_reason IN ('damaged', 'defective', 'wrong_item', 'not_as_described') THEN 0
                        ELSE shipping_fee END
            FROM orders WHERE id = p_order_id);
END;
$$ LANGUAGE plpgsql STABLE;

CREATE FUNCTION guard_rma() RETURNS TRIGGER AS $$
DECLARE
    v_status TEXT;
    v_frozen BOOLEAN;
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT status INTO v_status FROM orders WHERE id = NEW.order_id;
        NEW.return_fee := COALESCE(NEW.return_fee, default_return_fee(NEW.order_id, NEW.reason));
        IF v_status NOT IN ('shipped', 'delivered', 'returned') THEN
            RAISE EXCEPTION 'cannot return a % order', v_status;
        ELSIF NEW.status <> 'requested' THEN
            RAISE EXCEPTION 'new returns must start as requested';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW.order_id <> OLD.order_id THEN
        RAISE EXCEPTION 'return % cannot move to another order', OLD.rma_no;
    END IF;
    IF NEW.return_fee <> OLD.return_fee OR NEW.reason <> OLD.reason THEN
        PERFORM 1 FROM orders WHERE id = OLD.order_id FOR NO KEY UPDATE;    -- no refund meanwhile
        v_frozen := OLD.status IN ('completed', 'rejected', 'cancelled')
            OR EXISTS (SELECT 1 FROM return_refunds l JOIN refunds r ON r.id = l.refund_id
                       WHERE l.return_id = OLD.id AND r.status <> 'failed');
        IF NEW.return_fee <> OLD.return_fee AND v_frozen THEN
            RAISE EXCEPTION 'return %: return_fee cannot change once the return is closed or has a refund', OLD.rma_no;
        ELSIF NEW.return_fee = OLD.return_fee AND NOT v_frozen THEN      -- another reason, no fee given
            NEW.return_fee := default_return_fee(NEW.order_id, NEW.reason);
        END IF;
    END IF;
    IF NEW.status <> OLD.status THEN
        IF (OLD.status, NEW.status) NOT IN (
            ('requested', 'approved'), ('requested', 'rejected'), ('requested', 'cancelled'),
            ('approved', 'received'), ('approved', 'cancelled'), ('received', 'completed')
        ) THEN
            RAISE EXCEPTION 'return % cannot go from % to %', OLD.rma_no, OLD.status, NEW.status;
        END IF;
        IF NEW.status IN ('approved', 'received')
           AND NOT EXISTS (SELECT 1 FROM return_items WHERE return_id = OLD.id) THEN
            RAISE EXCEPTION 'return % has no items', OLD.rma_no;
        ELSIF NEW.status = 'received' THEN
            NEW.received_at := CURRENT_TIMESTAMP;
        ELSIF NEW.status = 'completed' THEN
            IF EXISTS (SELECT 1 FROM return_items WHERE return_id = OLD.id
                       AND disposition IS DISTINCT FROM 'restock' AND disposition IS DISTINCT FROM 'scrap') THEN
                RAISE EXCEPTION 'return %: every item must be restocked or scrapped first', OLD.rma_no;
            END IF;
            NEW.completed_at := CURRENT_TIMESTAMP;
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_guard_rma
    BEFORE INSERT OR UPDATE ON returns
    FOR EACH ROW EXECUTE FUNCTION guard_rma();

CREATE TRIGGER trigger_returns_no_delete
    BEFORE DELETE ON returns
    FOR EACH ROW EXECUTE FUNCTION block_changes();

-- A return can have several refunds (part now, rest later); a refund pays for one return
CREATE TABLE return_refunds (
    refund_id INTEGER PRIMARY KEY REFERENCES refunds(id) ON DELETE RESTRICT,
    return_id INTEGER NOT NULL REFERENCES returns(id) ON DELETE RESTRICT
);

CREATE INDEX idx_return_refunds_return_id ON return_refunds(return_id);

CREATE FUNCTION guard_return_refund() RETURNS TRIGGER AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM returns t JOIN payments p ON p.order_id = t.order_id JOIN refunds r ON r.payment_id = p.id
        WHERE t.id = NEW.return_id AND r.id = NEW.refund_id
    ) THEN
        RAISE EXCEPTION 'refund % and return % are not of the same order', NEW.refund_id, NEW.return_id;
    END IF;
    PERFORM 1 FROM orders WHERE id = (SELECT order_id FROM returns WHERE id = NEW.return_id) FOR NO KEY UPDATE;  -- the fee is frozen from here
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_guard_return_refund
    BEFORE INSERT OR UPDATE ON return_refunds
    FOR EACH ROW EXECUTE FUNCTION guard_return_refund();

-- What to refund for this return, in the order's currency: the price paid for its items, after
-- discount and with tax, less the return fee and what was already refunded. 0 if nothing (more) is due.
CREATE FUNCTION refund_for_return(p_return_id INTEGER) RETURNS NUMERIC AS $$
DECLARE
    v_order orders%ROWTYPE;
    v_due NUMERIC;
    v_linked NUMERIC;
    v_captured NUMERIC;
    v_refunded NUMERIC;
BEGIN
    PERFORM require_role('admin', 'support', 'finance');
    SELECT o.* INTO v_order FROM returns t JOIN orders o ON o.id = t.order_id WHERE t.id = p_return_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'return id % does not exist', p_return_id;
    ELSIF EXISTS (SELECT 1 FROM returns WHERE id = p_return_id AND status IN ('rejected', 'cancelled')) THEN
        RETURN 0;
    ELSIF v_order.delivered_at IS NULL THEN
        RAISE EXCEPTION 'order % was never delivered, so nothing was sold: see v_refunds_owed', v_order.order_no;
    END IF;
    SELECT return_goods(id) - return_fee INTO v_due FROM returns WHERE id = p_return_id;
    SELECT COALESCE(SUM(r.amount), 0) INTO v_linked
    FROM return_refunds l JOIN refunds r ON r.id = l.refund_id WHERE l.return_id = p_return_id AND r.status <> 'failed';
    SELECT COALESCE(SUM(amount), 0) INTO v_captured FROM payments WHERE order_id = v_order.id AND status = 'captured';
    SELECT COALESCE(SUM(r.amount), 0) INTO v_refunded
    FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE p.order_id = v_order.id AND r.status <> 'failed';
    RETURN GREATEST(LEAST(v_due - v_linked, refund_limit(v_order.id) - v_refunded, v_captured - v_refunded), 0);
END;
$$ LANGUAGE plpgsql STABLE;

-- Completed returns whose refund is still to be made. Check this daily, with v_refunds_owed.
-- A refund not linked in return_refunds can leave its return on this list: link it.
CREATE VIEW v_returns_to_refund AS
SELECT x.* FROM (
    SELECT t.id AS return_id, t.rma_no, t.order_id, o.order_no, o.user_id, o.currency, t.completed_at, t.return_fee,
           refund_for_return(t.id) AS amount_due
    FROM returns t JOIN orders o ON o.id = t.order_id
    WHERE t.status = 'completed' AND o.delivered_at IS NOT NULL AND (SELECT can_view('admin', 'support', 'finance'))
) x WHERE x.amount_due > 0;

-- When every unit has come back, the whole order is 'returned'
CREATE FUNCTION close_returned_order() RETURNS TRIGGER AS $$
BEGIN
    PERFORM 1 FROM orders WHERE id = NEW.order_id FOR NO KEY UPDATE;
    IF (SELECT SUM(delta) FROM stock_movements
        WHERE order_id = NEW.order_id AND reason IN ('sale', 'return')) = 0 THEN
        UPDATE orders SET status = 'returned'
        WHERE id = NEW.order_id AND status IN ('shipped', 'delivered');
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_close_returned_order
    AFTER UPDATE ON returns
    FOR EACH ROW WHEN (NEW.status = 'completed' AND OLD.status <> 'completed')
    EXECUTE FUNCTION close_returned_order();

CREATE FUNCTION guard_return_item() RETURNS TRIGGER AS $$
DECLARE
    v_return returns%ROWTYPE;
    v_item order_items%ROWTYPE;
    v_other INTEGER;
BEGIN
    SELECT * INTO v_return FROM returns
    WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.return_id ELSE NEW.return_id END FOR NO KEY UPDATE;
    IF TG_OP = 'INSERT' OR TG_OP = 'DELETE'
       OR (NEW.return_id, NEW.order_item_id, NEW.qty) IS DISTINCT FROM (OLD.return_id, OLD.order_item_id, OLD.qty) THEN
        IF v_return.status <> 'requested' THEN
            RAISE EXCEPTION 'return % is %, its items cannot change', v_return.rma_no, v_return.status;
        ELSIF TG_OP = 'DELETE' THEN
            RETURN OLD;
        ELSIF TG_OP = 'UPDATE' AND NEW.return_id <> OLD.return_id THEN
            RAISE EXCEPTION 'items cannot move to another return';
        END IF;
        -- One at a time per order, so two returns cannot claim the same unit
        PERFORM 1 FROM orders WHERE id = v_return.order_id FOR NO KEY UPDATE;
        SELECT * INTO v_item FROM order_items WHERE id = NEW.order_item_id;
        IF v_item.order_id <> v_return.order_id THEN
            RAISE EXCEPTION 'item does not belong to the order of return %', v_return.rma_no;
        END IF;
        SELECT COALESCE(SUM(i.qty), 0) INTO v_other
        FROM return_items i JOIN returns r ON r.id = i.return_id
        WHERE i.order_item_id = NEW.order_item_id AND i.id <> NEW.id AND r.status NOT IN ('rejected', 'cancelled');
        IF v_other + NEW.qty > v_item.qty THEN
            RAISE EXCEPTION 'only % of % can still be returned', v_item.qty - v_other, v_item.product_name;
        END IF;
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW.disposition IS NOT NULL THEN
            RAISE EXCEPTION 'items are inspected after they are received';
        END IF;
    ELSIF NEW.disposition IS DISTINCT FROM OLD.disposition THEN
        IF v_return.status <> 'received' THEN
            RAISE EXCEPTION 'return % is %, items are inspected once received', v_return.rma_no, v_return.status;
        ELSIF OLD.disposition IN ('restock', 'scrap') THEN
            RAISE EXCEPTION 'this item is already marked %', OLD.disposition;
        END IF;
        NEW.inspected_by := COALESCE(current_app_user(), NEW.inspected_by);
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_guard_return_item
    BEFORE INSERT OR UPDATE OR DELETE ON return_items
    FOR EACH ROW EXECUTE FUNCTION guard_return_item();

CREATE FUNCTION record_return_stock() RETURNS TRIGGER AS $$
DECLARE
    v_order_id INTEGER;
    v_variant_id INTEGER;
BEGIN
    SELECT order_id, variant_id INTO v_order_id, v_variant_id FROM order_items WHERE id = NEW.order_item_id;
    INSERT INTO stock_movements (variant_id, order_id, delta, reason)
    VALUES (v_variant_id, v_order_id, NEW.qty, 'return');
    IF NEW.disposition = 'scrap' THEN
        INSERT INTO stock_movements (variant_id, order_id, delta, reason)
        VALUES (v_variant_id, v_order_id, -NEW.qty, 'damage');
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_record_return_stock
    AFTER UPDATE ON return_items
    FOR EACH ROW WHEN (NEW.disposition IN ('restock', 'scrap') AND NEW.disposition IS DISTINCT FROM OLD.disposition)
    EXECUTE FUNCTION record_return_stock();

-- =====================================================
-- 13. Gift cards and store credit (base currency only)
-- =====================================================
CREATE TABLE gift_cards (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    code_hash CHAR(64) UNIQUE NOT NULL,                  -- a code is money: only its hash is kept
    last4 CHAR(4) NOT NULL,
    source VARCHAR(20) NOT NULL CHECK (source IN ('sold', 'promotion', 'store_credit')),
    balance NUMERIC(12,2) NOT NULL DEFAULT 0,            -- set by gift_card_transactions only
    issued_to INTEGER REFERENCES users(user_id) ON DELETE RESTRICT,
    expires_at TIMESTAMPTZ,                              -- NULL = never; many countries forbid expiry
    status SMALLINT NOT NULL DEFAULT 1 CHECK (status IN (0, 1)),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT gift_cards_balance_check CHECK (balance >= 0)
);

CREATE TABLE gift_card_transactions (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    gift_card_id INTEGER NOT NULL REFERENCES gift_cards(id) ON DELETE RESTRICT,
    order_id INTEGER REFERENCES orders(id) ON DELETE RESTRICT,
    kind VARCHAR(20) NOT NULL CHECK (kind IN ('issue', 'redeem', 'refund', 'expire')),
    amount NUMERIC(12,2) NOT NULL,                       -- + adds to the card, - takes from it
    created_by INTEGER DEFAULT current_app_user() REFERENCES users(user_id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK ((kind IN ('issue', 'refund') AND amount > 0) OR (kind IN ('redeem', 'expire') AND amount < 0)),
    CHECK ((kind IN ('redeem', 'refund')) = (order_id IS NOT NULL))
);

ALTER TABLE payments ADD FOREIGN KEY (gift_card_id) REFERENCES gift_cards(id) ON DELETE RESTRICT;

CREATE INDEX idx_gift_card_transactions_card ON gift_card_transactions(gift_card_id);

CREATE TRIGGER trigger_gift_card_transactions_append_only
    BEFORE UPDATE OR DELETE ON gift_card_transactions
    FOR EACH ROW EXECUTE FUNCTION block_changes();

CREATE FUNCTION apply_gift_card_transaction() RETURNS TRIGGER AS $$
BEGIN
    UPDATE gift_cards SET balance = balance + NEW.amount WHERE id = NEW.gift_card_id;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_apply_gift_card_transaction
    AFTER INSERT ON gift_card_transactions
    FOR EACH ROW EXECUTE FUNCTION apply_gift_card_transaction();

CREATE FUNCTION hash_gift_code(p_code TEXT) RETURNS TEXT AS $$
    SELECT encode(sha256(convert_to(UPPER(TRIM(p_code)), 'UTF8')), 'hex');
$$ LANGUAGE sql IMMUTABLE;

-- The app makes the code: at least 16 random characters, shown once.
CREATE FUNCTION issue_gift_card(
    p_code TEXT, p_amount NUMERIC, p_source TEXT,
    p_issued_to INTEGER DEFAULT NULL, p_expires_at TIMESTAMPTZ DEFAULT NULL
) RETURNS INTEGER AS $$
DECLARE
    v_id INTEGER;
BEGIN
    PERFORM require_role('admin', 'finance');
    IF LENGTH(TRIM(p_code)) < 16 THEN
        RAISE EXCEPTION 'gift card codes need at least 16 characters';
    END IF;
    INSERT INTO gift_cards (code_hash, last4, source, issued_to, expires_at)
    VALUES (hash_gift_code(p_code), RIGHT(UPPER(TRIM(p_code)), 4), p_source, p_issued_to, p_expires_at)
    RETURNING id INTO v_id;
    INSERT INTO gift_card_transactions (gift_card_id, kind, amount) VALUES (v_id, 'issue', p_amount);
    RETURN v_id;
END;
$$ LANGUAGE plpgsql;

-- Pays as much of a pending order as the card allows. Returns the amount used.
-- Rate-limit attempts in the app.
CREATE FUNCTION redeem_gift_card(p_order_id INTEGER, p_code TEXT) RETURNS NUMERIC AS $$
DECLARE
    v_order orders%ROWTYPE;
    v_card gift_cards%ROWTYPE;
    v_amount NUMERIC;
    v_tx BIGINT;
BEGIN
    SELECT * INTO v_order FROM orders WHERE id = p_order_id FOR NO KEY UPDATE;
    IF NOT FOUND OR (is_restricted_login() AND v_order.user_id IS DISTINCT FROM current_app_user()) THEN
        RAISE EXCEPTION 'order not found';
    ELSIF v_order.status <> 'pending' THEN
        RAISE EXCEPTION 'gift cards can only pay a pending order';
    ELSIF v_order.currency <> base_currency() THEN
        RAISE EXCEPTION 'gift cards only work on % orders', base_currency();
    END IF;
    SELECT * INTO v_card FROM gift_cards WHERE code_hash = hash_gift_code(p_code) FOR NO KEY UPDATE;
    IF NOT FOUND OR v_card.status = 0 OR v_card.balance = 0 OR v_card.expires_at <= CURRENT_TIMESTAMP THEN
        RAISE EXCEPTION 'gift card is not valid';
    END IF;
    v_amount := LEAST(v_card.balance, v_order.total - (
        SELECT COALESCE(SUM(p.amount), 0) - COALESCE(SUM((SELECT SUM(r.amount) FROM refunds r
               WHERE r.payment_id = p.id AND r.status = 'succeeded')), 0)
        FROM payments p WHERE p.order_id = p_order_id AND p.status = 'captured'));
    IF v_amount <= 0 THEN
        RAISE EXCEPTION 'nothing left to pay on this order';
    END IF;
    INSERT INTO gift_card_transactions (gift_card_id, order_id, kind, amount)
    VALUES (v_card.id, p_order_id, 'redeem', -v_amount) RETURNING id INTO v_tx;
    INSERT INTO payments (order_id, method, provider, provider_payment_id, amount, status, gift_card_id)
    VALUES (p_order_id, 'gift_card', 'internal', 'GC-' || v_tx, v_amount, 'captured', v_card.id);
    RETURN v_amount;
END;
$$ LANGUAGE plpgsql;

-- =====================================================
-- 14. Reviews and feedback
-- =====================================================
CREATE TABLE reviews (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    product_id INTEGER REFERENCES products(id) ON DELETE CASCADE,      -- NULL = general feedback
    order_id INTEGER REFERENCES orders(id) ON DELETE RESTRICT,         -- set = verified purchase
    kind VARCHAR(20) NOT NULL DEFAULT 'review' CHECK (kind IN ('review', 'feedback')),
    rating SMALLINT CHECK (rating BETWEEN 1 AND 5),
    title VARCHAR(150),
    body TEXT NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    reply_body TEXT,                                                   -- the shop's public answer
    replied_by INTEGER REFERENCES users(user_id) ON DELETE SET NULL,
    replied_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT reviews_kind_fields_check CHECK (
        (kind = 'review' AND product_id IS NOT NULL AND rating IS NOT NULL) OR
        (kind = 'feedback' AND product_id IS NULL)
    ),
    UNIQUE (user_id, product_id)                         -- NULL product_id is not restricted
);

-- An order_id marks a verified purchase, so it must really be one
CREATE FUNCTION guard_review_order() RETURNS TRIGGER AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM orders o
        JOIN order_items i ON i.order_id = o.id
        JOIN product_variants v ON v.id = i.variant_id
        WHERE o.id = NEW.order_id AND o.user_id = NEW.user_id
          AND o.status NOT IN ('pending', 'cancelled')
          AND (NEW.product_id IS NULL OR v.product_id = NEW.product_id)
    ) THEN
        RAISE EXCEPTION 'not a verified purchase: order does not match this user and product';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_guard_review_order
    BEFORE INSERT OR UPDATE OF user_id, product_id, order_id ON reviews
    FOR EACH ROW WHEN (NEW.order_id IS NOT NULL)
    EXECUTE FUNCTION guard_review_order();

CREATE INDEX idx_reviews_product_id ON reviews(product_id, status);
CREATE INDEX idx_reviews_pending ON reviews(created_at) WHERE status = 'pending';

CREATE TRIGGER trigger_update_reviews_updated_at
    BEFORE UPDATE ON reviews
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TABLE review_media (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    review_id INTEGER NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
    file_path TEXT NOT NULL,
    mime_type VARCHAR(100) NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'video/mp4')),
    uploaded_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_review_media_review_id ON review_media(review_id);

-- What everybody may read
CREATE VIEW v_public_reviews AS
SELECT r.id, r.product_id, u.first_name AS reviewer, r.order_id IS NOT NULL AS verified_purchase,
       r.rating, r.title, r.body, r.reply_body, r.replied_at, r.created_at,
       ARRAY(SELECT file_path FROM review_media m WHERE m.review_id = r.id ORDER BY m.id) AS media
FROM reviews r
JOIN users u ON u.user_id = r.user_id
JOIN products p ON p.id = r.product_id
WHERE r.status = 'approved' AND r.kind = 'review' AND p.status = 1
  AND (p.category_id IS NULL OR p.category_id IN (SELECT id FROM v_visible_categories));

-- One row per product on show. Approved reviews only; rating is NULL when there are none.
CREATE VIEW v_product_rating AS
SELECT p.id AS product_id, COUNT(r.id) AS review_count, ROUND(AVG(r.rating), 2) AS rating
FROM products p
LEFT JOIN reviews r ON r.product_id = p.id AND r.kind = 'review' AND r.status = 'approved'
WHERE p.status = 1
  AND (p.category_id IS NULL OR p.category_id IN (SELECT id FROM v_visible_categories))
GROUP BY p.id;

-- =====================================================
-- 15. Support tickets
-- =====================================================
-- Adjust to what you promise
CREATE TABLE sla_policies (
    priority VARCHAR(10) PRIMARY KEY CHECK (priority IN ('low', 'medium', 'high')),
    first_response INTERVAL NOT NULL,
    resolution INTERVAL NOT NULL
);
INSERT INTO sla_policies VALUES
    ('high', '2 hours', '1 day'), ('medium', '8 hours', '3 days'), ('low', '1 day', '7 days');

CREATE TABLE queries (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    ticket_no VARCHAR(30) UNIQUE NOT NULL
        DEFAULT ('TKT-' || LPAD(nextval('ticket_no_seq')::TEXT, 10, '0')),
    user_id INTEGER NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
    order_id INTEGER REFERENCES orders(id) ON DELETE RESTRICT,
    assigned_to INTEGER REFERENCES users(user_id) ON DELETE SET NULL,  -- admin handling it
    kind VARCHAR(20) NOT NULL DEFAULT 'query' CHECK (kind IN ('query', 'complaint')),
    subject VARCHAR(255) NOT NULL,
    body TEXT NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'in_progress', 'resolved', 'closed')),
    priority VARCHAR(10) NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    resolved_at TIMESTAMPTZ,                             -- set by trigger; cleared on reopening
    first_response_due TIMESTAMPTZ,                      -- set by trigger from sla_policies
    resolve_due TIMESTAMPTZ,
    first_response_at TIMESTAMPTZ,                       -- set by the first staff reply
    escalated_at TIMESTAMPTZ,
    escalation_note TEXT
);

CREATE INDEX idx_queries_user_id ON queries(user_id);
CREATE INDEX idx_queries_order_id ON queries(order_id);
CREATE INDEX idx_queries_assigned_to ON queries(assigned_to);
CREATE INDEX idx_queries_status ON queries(status, created_at);

CREATE TRIGGER trigger_update_queries_updated_at
    BEFORE UPDATE ON queries
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE FUNCTION set_query_resolved_at() RETURNS TRIGGER AS $$
BEGIN
    IF NEW.status IN ('resolved', 'closed') THEN
        NEW.resolved_at := COALESCE(NEW.resolved_at, CURRENT_TIMESTAMP);
    ELSE
        NEW.resolved_at := NULL;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_set_query_resolved_at
    BEFORE INSERT OR UPDATE ON queries
    FOR EACH ROW EXECUTE FUNCTION set_query_resolved_at();

CREATE FUNCTION set_query_sla() RETURNS TRIGGER AS $$
BEGIN
    SELECT NEW.created_at + first_response, NEW.created_at + resolution
    INTO NEW.first_response_due, NEW.resolve_due
    FROM sla_policies WHERE priority = NEW.priority;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_set_query_sla
    BEFORE INSERT OR UPDATE OF priority ON queries
    FOR EACH ROW EXECUTE FUNCTION set_query_sla();

-- resolved_at only holds the last time; this keeps every reopening. Goes with its ticket.
CREATE TABLE query_status_history (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    query_id INTEGER NOT NULL REFERENCES queries(id) ON DELETE CASCADE,
    old_status VARCHAR(20),
    new_status VARCHAR(20) NOT NULL,
    changed_by INTEGER REFERENCES users(user_id) ON DELETE RESTRICT,  -- NULL = system
    changed_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_query_status_history_query_id ON query_status_history(query_id);

-- Not on DELETE: that would block deleting the ticket. Nobody is granted DELETE here.
CREATE TRIGGER trigger_query_status_history_no_update
    BEFORE UPDATE ON query_status_history
    FOR EACH ROW EXECUTE FUNCTION block_changes();

CREATE FUNCTION record_query_status() RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        INSERT INTO query_status_history (query_id, new_status, changed_by)
        VALUES (NEW.id, NEW.status, current_app_user());
    ELSIF NEW.status <> OLD.status THEN
        INSERT INTO query_status_history (query_id, old_status, new_status, changed_by)
        VALUES (NEW.id, OLD.status, NEW.status, current_app_user());
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_record_query_status
    AFTER INSERT OR UPDATE ON queries
    FOR EACH ROW EXECUTE FUNCTION record_query_status();

-- Only when the assignee changes, so a ticket stays editable after its admin leaves
CREATE FUNCTION guard_query_assignee() RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND NEW.assigned_to IS NOT DISTINCT FROM OLD.assigned_to THEN
        RETURN NEW;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM users WHERE user_id = NEW.assigned_to AND role IN ('admin', 'support') AND status = 1
    ) THEN
        RAISE EXCEPTION 'tickets can only be assigned to an active admin or support user';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_guard_query_assignee
    BEFORE INSERT OR UPDATE OF assigned_to ON queries
    FOR EACH ROW WHEN (NEW.assigned_to IS NOT NULL)
    EXECUTE FUNCTION guard_query_assignee();

CREATE TABLE query_replies (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    query_id INTEGER NOT NULL REFERENCES queries(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
    body TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (query_id, id)                                -- target for query_media
);

CREATE FUNCTION record_first_response() RETURNS TRIGGER AS $$
BEGIN
    UPDATE queries SET first_response_at = NEW.created_at
    WHERE id = NEW.query_id AND first_response_at IS NULL AND user_id <> NEW.user_id
      AND EXISTS (SELECT 1 FROM users WHERE user_id = NEW.user_id AND role IN ('admin', 'support'));
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_record_first_response
    AFTER INSERT ON query_replies
    FOR EACH ROW EXECUTE FUNCTION record_first_response();

-- Only the path + metadata live here; files live in object storage
CREATE TABLE query_media (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    query_id INTEGER NOT NULL REFERENCES queries(id) ON DELETE CASCADE,
    reply_id INTEGER,                                    -- NULL = attached to the ticket itself
    file_path TEXT NOT NULL,
    original_filename TEXT NOT NULL,
    mime_type VARCHAR(100) NOT NULL
        CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'application/pdf')),
    file_size INTEGER NOT NULL CHECK (file_size BETWEEN 1 AND 26214400), -- 25 MB
    uploaded_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- the reply must belong to the same ticket
    FOREIGN KEY (query_id, reply_id) REFERENCES query_replies(query_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_query_media_query_id ON query_media(query_id, reply_id);

-- =====================================================
-- 16. Email
-- =====================================================
CREATE TABLE templates (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name VARCHAR(255) UNIQUE NOT NULL,
    subject VARCHAR(255) NOT NULL,
    body TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TRIGGER trigger_update_templates_updated_at
    BEFORE UPDATE ON templates
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- To retry, leave status 'pending', bump attempts and move send_after.
-- 'failed' means given up.
CREATE TABLE email_logs (
    id BIGINT GENERATED ALWAYS AS IDENTITY,
    template_id INTEGER REFERENCES templates(id) ON DELETE SET NULL,
    user_id INTEGER REFERENCES users(user_id) ON DELETE SET NULL,
    entity_type VARCHAR(30),                             -- what it is about: 'order', 'ticket' ...
    entity_id BIGINT,
    dedup_key VARCHAR(200),                              -- the same key is never queued twice
    recipient_email VARCHAR(255) NOT NULL,
    subject VARCHAR(255) NOT NULL,                       -- never put an OTP in the subject
    payload JSONB,                                       -- wiped once no longer pending
    status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'sent', 'failed', 'bounced', 'opened', 'clicked')),
    attempts SMALLINT NOT NULL DEFAULT 0,
    error_message TEXT,
    send_after TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    sent_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

CREATE INDEX idx_email_logs_user_id ON email_logs(user_id);
CREATE INDEX idx_email_logs_recipient_email ON email_logs(LOWER(recipient_email));
CREATE INDEX idx_email_logs_created_at ON email_logs(created_at);
CREATE INDEX idx_email_logs_pending ON email_logs(send_after) WHERE status = 'pending';
CREATE INDEX idx_email_logs_entity ON email_logs(entity_type, entity_id, template_id);

-- A partitioned table cannot have UNIQUE (dedup_key), so the keys live here
CREATE TABLE email_keys (
    dedup_key VARCHAR(200) PRIMARY KEY,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE FUNCTION skip_duplicate_email() RETURNS TRIGGER AS $$
BEGIN
    INSERT INTO email_keys (dedup_key) VALUES (NEW.dedup_key) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN
        RETURN NULL;                                     -- already queued: silently skip
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_skip_duplicate_email
    BEFORE INSERT ON email_logs
    FOR EACH ROW WHEN (NEW.dedup_key IS NOT NULL)
    EXECUTE FUNCTION skip_duplicate_email();

CREATE FUNCTION wipe_email_payload() RETURNS TRIGGER AS $$
BEGIN
    NEW.payload := NULL;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_wipe_email_payload
    BEFORE INSERT OR UPDATE ON email_logs
    FOR EACH ROW WHEN (NEW.status <> 'pending')
    EXECUTE FUNCTION wipe_email_payload();

-- =====================================================
-- 17. Logs and notifications
-- =====================================================
-- Optional: drop this table if you use Sentry or similar
CREATE TABLE error_logs (
    id BIGINT GENERATED ALWAYS AS IDENTITY,
    user_id INTEGER REFERENCES users(user_id) ON DELETE SET NULL,
    level VARCHAR(10) NOT NULL DEFAULT 'error'
        CHECK (level IN ('debug', 'info', 'warning', 'error', 'critical')),
    message TEXT NOT NULL,
    stack_trace TEXT,
    endpoint VARCHAR(255),
    http_method VARCHAR(10),
    status_code SMALLINT,
    context JSONB,                                       -- strip passwords, tokens and OTPs first
    resolved BOOLEAN NOT NULL DEFAULT FALSE,
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id, occurred_at)
) PARTITION BY RANGE (occurred_at);

CREATE INDEX idx_error_logs_occurred_at ON error_logs(occurred_at);
CREATE INDEX idx_error_logs_user_id ON error_logs(user_id);
CREATE INDEX idx_error_logs_unresolved ON error_logs(occurred_at) WHERE NOT resolved;

CREATE TABLE audit_log (
    id BIGINT GENERATED ALWAYS AS IDENTITY,
    user_id INTEGER DEFAULT current_app_user() REFERENCES users(user_id) ON DELETE RESTRICT,
    action VARCHAR(50) NOT NULL,
    table_name VARCHAR(50) NOT NULL,
    record_id TEXT,
    old_value JSONB,
    new_value JSONB,
    ip_address INET,
    user_agent VARCHAR(500),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

CREATE INDEX idx_audit_log_user_id ON audit_log(user_id);
CREATE INDEX idx_audit_log_record ON audit_log(table_name, record_id);
CREATE INDEX idx_audit_log_created_at ON audit_log(created_at);

CREATE TRIGGER trigger_audit_log_append_only
    BEFORE UPDATE OR DELETE ON audit_log
    FOR EACH ROW EXECUTE FUNCTION block_changes();

-- Records who changed what: only the changed columns, personal data blacked out.
-- Changes to stock are left out, stock_movements has them. TG_ARGV[0] = primary key.
-- For IP and browser, the app sets app.client_ip and app.client_user_agent.
CREATE FUNCTION audit_row() RETURNS TRIGGER AS $$
DECLARE
    v_old JSONB := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
    v_new JSONB := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
    v_id TEXT := COALESCE(v_new, v_old)->>TG_ARGV[0];
    k TEXT;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        FOR k IN SELECT key FROM jsonb_object_keys(v_new) AS key LOOP
            IF k IN ('updated_at', 'qty_on_hand', 'inventory_value') OR v_old->k = v_new->k THEN
                v_old := v_old - k;
                v_new := v_new - k;
            END IF;
        END LOOP;
        IF v_new = '{}' THEN
            RETURN NULL;
        END IF;
    END IF;
    FOREACH k IN ARRAY ARRAY['first_name', 'last_name', 'email', 'ph_no', 'first_referrer', 'first_landing_page',
                             'shipping_address', 'billing_address', 'ip_address', 'user_agent'] LOOP
        IF v_old->>k IS NOT NULL THEN
            v_old := v_old || jsonb_build_object(k, '[hidden]');
        END IF;
        IF v_new->>k IS NOT NULL THEN
            v_new := v_new || jsonb_build_object(k, '[hidden]');
        END IF;
    END LOOP;
    INSERT INTO audit_log (action, table_name, record_id, old_value, new_value, ip_address, user_agent)
    VALUES (LOWER(TG_OP), TG_TABLE_NAME, v_id, v_old, v_new, NULLIF(current_setting('app.client_ip', true), '')::INET,
            LEFT(NULLIF(current_setting('app.client_user_agent', true), ''), 500));
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DO $$
DECLARE t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY['orders', 'order_tax_lines', 'payments', 'refunds', 'shipments', 'returns', 'return_items', 'products',
                             'product_variants', 'discount_codes', 'discount_code_targets', 'tax_rates', 'currency_rates',
                             'shipping_methods', 'shipping_rates', 'suppliers', 'purchase_orders', 'purchase_order_items', 'gift_cards'] LOOP
        EXECUTE format('CREATE TRIGGER trigger_audit AFTER INSERT OR UPDATE OR DELETE ON %I
                        FOR EACH ROW EXECUTE FUNCTION audit_row(''id'')', t);
    END LOOP;
    CREATE TRIGGER trigger_audit AFTER INSERT OR UPDATE OR DELETE ON users
        FOR EACH ROW EXECUTE FUNCTION audit_row('user_id');
    CREATE TRIGGER trigger_audit AFTER INSERT OR UPDATE OR DELETE ON payment_providers
        FOR EACH ROW EXECUTE FUNCTION audit_row('code');
    CREATE TRIGGER trigger_audit AFTER INSERT OR UPDATE OR DELETE ON return_refunds
        FOR EACH ROW EXECUTE FUNCTION audit_row('refund_id');
    CREATE TRIGGER trigger_audit AFTER INSERT OR UPDATE OR DELETE ON company_settings
        FOR EACH ROW EXECUTE FUNCTION audit_row('id');
END $$;

-- One row per recipient
CREATE TABLE notifications (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    recipient_id INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    type VARCHAR(50) NOT NULL,                           -- new_complaint, low_stock, new_review ...
    message TEXT NOT NULL,
    data JSONB,
    entity_type VARCHAR(30),                             -- what it is about: 'order', 'ticket' ...
    entity_id BIGINT,
    dedup_key VARCHAR(200),                              -- always give one, see the header
    read_at TIMESTAMPTZ,                                 -- NULL = unread
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (recipient_id, dedup_key)                     -- NULL keys are not restricted
);

CREATE INDEX idx_notifications_recipient ON notifications(recipient_id, created_at DESC);
CREATE INDEX idx_notifications_created_at ON notifications(created_at);
CREATE INDEX idx_notifications_entity ON notifications(entity_type, entity_id);

-- =====================================================
-- 18. The books: a double-entry journal in base currency
--     Triggers post everything the shop does. Finance adds the rest (opening balances,
--     loans, owner's money, depreciation, moving money between bank and petty cash) with post_manual_entry().
--       goods ordered     inventory -> allocated inventory   (still an asset)
--       payment captured  gateway clearing / gift cards against the customer
--       order delivered   customer against sales, shipping, discounts and tax; stock -> COGS
--       refund            before delivery: the customer's money back. After: sales
--                         returns, and the tax given back is no longer owed (2200)
--       return fee        kept back from the refund: shipping income and its tax
--       settlement        gateway clearing -> bank, fee, exchange difference
--     Revenue therefore counts on delivery. The sales views in section 20 count on order date.
-- =====================================================
CREATE TABLE accounts (
    code VARCHAR(10) PRIMARY KEY,
    name VARCHAR(100) UNIQUE NOT NULL,
    type VARCHAR(10) NOT NULL CHECK (type IN ('asset', 'liability', 'equity', 'income', 'expense')),
    section VARCHAR(20) NOT NULL CHECK (section IN
        ('cash', 'current', 'fixed', 'long_term', 'equity', 'revenue', 'cogs', 'opex', 'other', 'tax')),
    cash_flow VARCHAR(10) NOT NULL DEFAULT 'operating' CHECK (cash_flow IN ('operating', 'investing', 'financing')),
    UNIQUE (code, section)
);

-- Codes used by the posting triggers; add your own, do not renumber these
INSERT INTO accounts (code, name, type, section, cash_flow) VALUES
    ('1000', 'Bank', 'asset', 'cash', 'operating'),
    ('1005', 'Cash in hand', 'asset', 'cash', 'operating'),
    ('1010', 'Payment gateway clearing', 'asset', 'current', 'operating'),
    ('1100', 'Customer accounts', 'asset', 'current', 'operating'),
    ('1200', 'Inventory', 'asset', 'current', 'operating'),
    ('1210', 'Inventory allocated to orders', 'asset', 'current', 'operating'),
    ('1300', 'Prepaid expenses', 'asset', 'current', 'operating'),
    ('1500', 'Equipment', 'asset', 'fixed', 'investing'),
    ('1590', 'Accumulated depreciation', 'asset', 'fixed', 'investing'),
    ('2000', 'Accounts payable', 'liability', 'current', 'operating'),
    ('2010', 'Payable for equipment', 'liability', 'current', 'investing'),
    ('2200', 'Sales tax payable, less reclaimable', 'liability', 'current', 'operating'),
    ('2300', 'Gift cards and store credit', 'liability', 'current', 'operating'),
    ('2400', 'Income tax payable', 'liability', 'current', 'operating'),
    ('2500', 'Loans', 'liability', 'long_term', 'financing'),
    ('3000', 'Owner''s capital', 'equity', 'equity', 'financing'),
    ('3100', 'Owner''s drawings', 'equity', 'equity', 'financing'),
    ('3200', 'Opening balances', 'equity', 'equity', 'financing'),
    ('4000', 'Product sales', 'income', 'revenue', 'operating'),
    ('4010', 'Discounts given', 'income', 'revenue', 'operating'),
    ('4020', 'Shipping income', 'income', 'revenue', 'operating'),
    ('4030', 'Refunds and returns', 'income', 'revenue', 'operating'),
    ('4900', 'Other income', 'income', 'other', 'operating'),
    ('5000', 'Cost of goods sold', 'expense', 'cogs', 'operating'),
    ('5100', 'Courier charges', 'expense', 'cogs', 'operating'),
    ('5200', 'Damage and stock differences', 'expense', 'cogs', 'operating'),
    ('5300', 'Freight in, duties, packaging', 'expense', 'cogs', 'operating'),
    ('6000', 'Rent', 'expense', 'opex', 'operating'),
    ('6010', 'Salaries', 'expense', 'opex', 'operating'),
    ('6020', 'Marketing', 'expense', 'opex', 'operating'),
    ('6030', 'Software', 'expense', 'opex', 'operating'),
    ('6040', 'Payment processing fees', 'expense', 'opex', 'operating'),
    ('6050', 'Legal and accounting', 'expense', 'opex', 'operating'),
    ('6060', 'Utilities', 'expense', 'opex', 'operating'),
    ('6090', 'Other operating expenses', 'expense', 'opex', 'operating'),
    ('6900', 'Depreciation', 'expense', 'opex', 'operating'),
    ('7000', 'Interest', 'expense', 'other', 'operating'),
    ('7100', 'Exchange differences', 'expense', 'other', 'operating'),
    ('8000', 'Income tax', 'expense', 'tax', 'operating');

-- Close a month once it is over: nothing can be booked into it any more
CREATE TABLE accounting_periods (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    period_start DATE NOT NULL,
    period_end DATE NOT NULL,                            -- last day, included
    status VARCHAR(10) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'locked')),  -- locked = for good
    closed_by INTEGER REFERENCES users(user_id) ON DELETE RESTRICT,
    closed_at TIMESTAMPTZ,
    CHECK (period_end >= period_start),
    EXCLUDE USING gist (daterange(period_start, period_end, '[]') WITH &&)
);

CREATE FUNCTION guard_accounting_period() RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP <> 'INSERT' AND OLD.status = 'locked' THEN
        RAISE EXCEPTION 'this period is locked';
    ELSIF TG_OP = 'DELETE' THEN
        IF OLD.status <> 'open' THEN
            RAISE EXCEPTION 'this period is closed';
        END IF;
        RETURN OLD;
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.status = 'closed'
       AND (NEW.period_start, NEW.period_end) IS DISTINCT FROM (OLD.period_start, OLD.period_end) THEN
        RAISE EXCEPTION 'reopen the period before changing its dates';
    END IF;
    IF NEW.status = 'open' THEN
        NEW.closed_at := NULL;
        NEW.closed_by := NULL;
    ELSE
        IF NEW.period_end >= biz_date(CURRENT_TIMESTAMP) THEN
            RAISE EXCEPTION 'a period can only be closed once it is over';
        END IF;
        LOCK TABLE journal_entries IN SHARE ROW EXCLUSIVE MODE;   -- wait for entries under way
        NEW.closed_at := COALESCE(NEW.closed_at, CURRENT_TIMESTAMP);
        NEW.closed_by := COALESCE(NEW.closed_by, current_app_user());
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_guard_accounting_period
    BEFORE INSERT OR UPDATE OR DELETE ON accounting_periods
    FOR EACH ROW EXECUTE FUNCTION guard_accounting_period();

CREATE TABLE journal_entries (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    entry_date DATE NOT NULL,
    description TEXT NOT NULL,
    source_table VARCHAR(50) NOT NULL,                   -- 'manual' for hand-made entries
    source_id BIGINT,
    event VARCHAR(30) NOT NULL,
    order_id INTEGER REFERENCES orders(id) ON DELETE RESTRICT,
    created_by INTEGER DEFAULT current_app_user() REFERENCES users(user_id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (source_table, source_id, event)              -- nothing is ever booked twice
);

CREATE INDEX idx_journal_entries_date ON journal_entries(entry_date);
CREATE INDEX idx_journal_entries_order_id ON journal_entries(order_id);

CREATE TABLE journal_lines (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    entry_id BIGINT NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
    account_code VARCHAR(10) NOT NULL REFERENCES accounts(code) ON DELETE RESTRICT,
    debit NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
    credit NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
    CHECK ((debit = 0) <> (credit = 0))
);

CREATE INDEX idx_journal_lines_entry_id ON journal_lines(entry_id);
CREATE INDEX idx_journal_lines_account_code ON journal_lines(account_code);

CREATE TRIGGER trigger_journal_entries_append_only
    BEFORE UPDATE OR DELETE ON journal_entries
    FOR EACH ROW EXECUTE FUNCTION block_changes();
CREATE TRIGGER trigger_journal_lines_append_only
    BEFORE UPDATE OR DELETE ON journal_lines
    FOR EACH ROW EXECUTE FUNCTION block_changes();

CREATE FUNCTION check_journal_balance() RETURNS TRIGGER AS $$
DECLARE
    v_entry_id BIGINT;
    v_lines INTEGER;
    v_diff NUMERIC;
BEGIN
    IF TG_TABLE_NAME = 'journal_entries' THEN
        v_entry_id := NEW.id;
    ELSE
        v_entry_id := NEW.entry_id;
    END IF;
    SELECT COUNT(*), SUM(debit - credit) INTO v_lines, v_diff FROM journal_lines WHERE entry_id = v_entry_id;
    IF v_lines < 2 OR v_diff <> 0 THEN
        RAISE EXCEPTION 'journal entry % does not balance (difference %)', v_entry_id, v_diff;
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER trigger_check_journal_entries
    AFTER INSERT ON journal_entries DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION check_journal_balance();
CREATE CONSTRAINT TRIGGER trigger_check_journal_lines
    AFTER INSERT ON journal_lines DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION check_journal_balance();

-- The only writer of the journal. Amounts: + debit, - credit; zeros are skipped.
-- In a closed period: p_strict entries (typed by people) fail; events of the shop, which
-- must not be blocked (a late delivery scan), are booked today instead. So a sale can show
-- up in a later month than its delivered_at. To list those for the auditor:
--   SELECT o.order_no, biz_date(o.delivered_at) AS delivered, e.entry_date AS booked
--   FROM journal_entries e JOIN orders o ON o.id = e.source_id
--   WHERE e.source_table = 'orders' AND e.event = 'delivered' AND e.entry_date <> biz_date(o.delivered_at);
CREATE FUNCTION post_journal(
    p_date DATE, p_description TEXT, p_source TEXT, p_source_id BIGINT, p_event TEXT,
    p_order_id INTEGER, p_accounts TEXT[], p_amounts NUMERIC[], p_strict BOOLEAN DEFAULT FALSE
) RETURNS BIGINT AS $$
DECLARE
    v_id BIGINT;
    v_date DATE := p_date;
BEGIN
    IF (SELECT COUNT(*) FROM unnest(p_amounts) a WHERE a <> 0) = 0 THEN
        RETURN NULL;
    END IF;
    LOCK TABLE journal_entries IN ROW EXCLUSIVE MODE;    -- before looking, see guard_accounting_period()
    IF EXISTS (SELECT 1 FROM accounting_periods
               WHERE status <> 'open' AND p_date BETWEEN period_start AND period_end) THEN
        IF p_strict THEN
            RAISE EXCEPTION 'the books are closed for %', p_date;
        END IF;
        v_date := biz_date(CURRENT_TIMESTAMP);
    END IF;
    INSERT INTO journal_entries (entry_date, description, source_table, source_id, event, order_id)
    VALUES (v_date, p_description, p_source, p_source_id, p_event, p_order_id) RETURNING id INTO v_id;
    INSERT INTO journal_lines (entry_id, account_code, debit, credit)
    SELECT v_id, t.code, GREATEST(t.amount, 0), GREATEST(-t.amount, 0)
    FROM unnest(p_accounts, p_amounts) AS t(code, amount) WHERE t.amount <> 0;
    RETURN v_id;
END;
$$ LANGUAGE plpgsql;

-- SELECT post_manual_entry('2026-01-01', 'Owner puts in money',
--   '[{"account":"1000","debit":50000},{"account":"3000","credit":50000}]');
CREATE FUNCTION post_manual_entry(p_date DATE, p_description TEXT, p_lines JSONB) RETURNS BIGINT AS $$
DECLARE
    v_accounts TEXT[];
    v_amounts NUMERIC[];
BEGIN
    PERFORM require_role('admin', 'finance');
    SELECT array_agg(l->>'account'), array_agg(ROUND(COALESCE((l->>'debit')::NUMERIC, 0) - COALESCE((l->>'credit')::NUMERIC, 0), 2))
    INTO v_accounts, v_amounts FROM jsonb_array_elements(p_lines) l;
    IF COALESCE((SELECT SUM(a) FROM unnest(v_amounts) a), 1) <> 0 THEN
        RAISE EXCEPTION 'debits and credits are not equal';
    END IF;
    RETURN post_journal(p_date, p_description, 'manual', NULL, 'manual', NULL, v_accounts, v_amounts, TRUE);
END;
$$ LANGUAGE plpgsql;

-- What this order's customer has paid beyond what is booked against them (minus = owes us)
CREATE FUNCTION customer_credit(p_order_id INTEGER) RETURNS NUMERIC AS $$
    SELECT COALESCE(SUM(l.credit - l.debit), 0)
    FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
    WHERE e.order_id = p_order_id AND l.account_code = '1100';
$$ LANGUAGE sql;

CREATE FUNCTION post_stock_movement() RETURNS TRIGGER AS $$
DECLARE
    v_other TEXT;
BEGIN
    v_other := CASE NEW.reason
        WHEN 'purchase' THEN '2000'
        WHEN 'opening' THEN '3200'
        WHEN 'sale' THEN '1210'
        WHEN 'cancellation' THEN '1210'
        WHEN 'return' THEN (SELECT CASE WHEN delivered_at IS NULL THEN '1210' ELSE '5000' END
                            FROM orders WHERE id = NEW.order_id)
        ELSE '5200' END;
    PERFORM post_journal(biz_date(NEW.created_at), 'Stock: ' || NEW.reason, 'stock_movements', NEW.id, NEW.reason,
        NEW.order_id, ARRAY['1200', v_other], ARRAY[NEW.total_cost, -NEW.total_cost]);
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_post_stock_movement
    AFTER INSERT ON stock_movements
    FOR EACH ROW EXECUTE FUNCTION post_stock_movement();

CREATE FUNCTION post_payment() RETURNS TRIGGER AS $$
DECLARE
    v_order orders%ROWTYPE;
    v_amount NUMERIC;
    v_fee NUMERIC;
BEGIN
    SELECT * INTO v_order FROM orders WHERE id = NEW.order_id;
    v_amount := ROUND(NEW.amount * v_order.fx_rate, 2);
    v_fee := ROUND(COALESCE(NEW.gateway_fee, 0) * v_order.fx_rate, 2);
    IF TG_OP = 'INSERT' OR OLD.status <> 'captured' THEN
        PERFORM post_journal(biz_date(NEW.captured_at), 'Payment for ' || v_order.order_no, 'payments', NEW.id, 'captured', NEW.order_id,
            ARRAY[CASE NEW.method WHEN 'gift_card' THEN '2300' ELSE '1010' END, '1100'],
            ARRAY[v_amount, -v_amount]);
    END IF;
    IF v_fee <> 0 AND (TG_OP = 'INSERT' OR OLD.gateway_fee IS NULL) THEN
        PERFORM post_journal(biz_date(CURRENT_TIMESTAMP), 'Gateway fee for ' || v_order.order_no, 'payments', NEW.id, 'fee', NEW.order_id,
            ARRAY['6040', '1010'], ARRAY[v_fee, -v_fee]);
    END IF;
    IF NEW.settled_at IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.settled_at IS NULL) THEN
        PERFORM post_journal(biz_date(NEW.settled_at), 'Settlement for ' || v_order.order_no, 'payments', NEW.id, 'settled', NEW.order_id,
            ARRAY['1000', '1010', '7100'],
            ARRAY[NEW.settled_amount, v_fee - v_amount, v_amount - v_fee - NEW.settled_amount]);
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_post_payment
    AFTER INSERT OR UPDATE ON payments
    FOR EACH ROW WHEN (NEW.status = 'captured')
    EXECUTE FUNCTION post_payment();

-- The tax given back by each refund after delivery, in base currency. Written by post_refund().
CREATE TABLE refund_tax_lines (
    refund_id INTEGER NOT NULL REFERENCES refunds(id) ON DELETE RESTRICT,
    order_tax_line_id BIGINT NOT NULL REFERENCES order_tax_lines(id) ON DELETE RESTRICT,
    share NUMERIC NOT NULL CHECK (share > 0),            -- how much of that tax line was undone, 1 = all
    taxable_amount NUMERIC(14,2) NOT NULL,
    tax_amount NUMERIC(14,2) NOT NULL,
    PRIMARY KEY (refund_id, order_tax_line_id)
);

CREATE INDEX idx_refund_tax_lines_order_tax_line_id ON refund_tax_lines(order_tax_line_id);

CREATE TRIGGER trigger_refund_tax_lines_append_only
    BEFORE UPDATE OR DELETE ON refund_tax_lines
    FOR EACH ROW EXECUTE FUNCTION block_changes();

-- The tax inside the return fee kept back by a refund, in base currency. Written by post_refund().
CREATE TABLE return_fee_tax_lines (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    refund_id INTEGER NOT NULL REFERENCES refunds(id) ON DELETE RESTRICT,
    country_code CHAR(2) NOT NULL,
    region_code VARCHAR(100),
    tax_name VARCHAR(50) NOT NULL,
    rate NUMERIC(6,4) NOT NULL,
    taxable_amount NUMERIC(14,2) NOT NULL,
    tax_amount NUMERIC(14,2) NOT NULL
);

CREATE INDEX idx_return_fee_tax_lines_refund_id ON return_fee_tax_lines(refund_id);

CREATE TRIGGER trigger_return_fee_tax_lines_append_only
    BEFORE UPDATE OR DELETE ON return_fee_tax_lines
    FOR EACH ROW EXECUTE FUNCTION block_changes();

-- Works out the tax inside a return fee (base currency) and returns it. Taxed like a delivery
-- charge in apply_order_tax(), at today's rates.
CREATE FUNCTION split_return_fee_tax(p_refund_id INTEGER, p_order_id INTEGER, p_fee NUMERIC) RETURNS NUMERIC AS $$
DECLARE
    v_today DATE := biz_date(CURRENT_TIMESTAMP);
    v_country TEXT;
    v_region TEXT;
    v_tax NUMERIC;
BEGIN
    SELECT shipping_address->>'country_code', UPPER(TRIM(shipping_address->>'state')) INTO v_country, v_region
    FROM orders WHERE id = p_order_id;
    WITH live AS (
        SELECT * FROM tax_rates
        WHERE country_code = v_country AND tax_class = 'standard' AND effective_from <= v_today
          AND (effective_to IS NULL OR effective_to > v_today)
          AND (region_code IS NULL OR UPPER(region_code) = v_region)
    ), taxed AS (
        SELECT t.*, ROUND(p_fee * t.rate / (1 + SUM(t.rate) OVER ()), 2) AS amount
        FROM live t
        WHERE t.applies_to_shipping
          AND (t.region_code IS NOT NULL OR NOT EXISTS (SELECT 1 FROM live x WHERE x.region_code IS NOT NULL))
    )
    INSERT INTO return_fee_tax_lines (refund_id, country_code, region_code, tax_name, rate, taxable_amount, tax_amount)
    SELECT p_refund_id, country_code, region_code, tax_name, rate, p_fee - SUM(amount) OVER (), amount
    FROM taxed ORDER BY tax_name;
    SELECT COALESCE(SUM(tax_amount), 0) INTO v_tax FROM return_fee_tax_lines WHERE refund_id = p_refund_id;
    RETURN v_tax;
END;
$$ LANGUAGE plpgsql;

-- Works out the tax inside p_amount (base currency, tax included) and returns it. The money
-- goes first to the items of the linked return, then to the other goods, and only what is
-- more than all goods (needs an override_reason) to the delivery charge. Never gives back
-- more of a tax line than is left of it.
CREATE FUNCTION split_refund_tax(p_refund_id INTEGER, p_order_id INTEGER, p_amount NUMERIC) RETURNS NUMERIC AS $$
DECLARE
    v_order orders%ROWTYPE;
    v_goods NUMERIC;
    v_reduced NUMERIC;                                   -- share undone by refunds before delivery
    v_tax NUMERIC;
BEGIN
    SELECT * INTO v_order FROM orders WHERE id = p_order_id;
    v_goods := goods_paid(p_order_id);
    SELECT COALESCE(SUM(l.debit) / NULLIF(v_order.total * v_order.fx_rate, 0), 0) INTO v_reduced
    FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
    WHERE e.order_id = p_order_id AND e.source_table = 'orders' AND e.event LIKE 'reduction%';
    WITH done AS (
        SELECT t.id, SUM(x.share) AS share, SUM(x.taxable_amount) AS taxable, SUM(x.tax_amount) AS tax
        FROM order_tax_lines t JOIN refund_tax_lines x ON x.order_tax_line_id = t.id
        WHERE t.order_id = p_order_id GROUP BY t.id
    ), part AS (                                         -- what was paid per tax class; NULL = delivery
        SELECT i.tax_class, SUM(i.line_total) * v_goods / NULLIF(v_order.subtotal, 0) * v_order.fx_rate AS gross,
               COALESCE(SUM(i.line_total * b.qty / i.qty), 0) * v_goods / NULLIF(v_order.subtotal, 0) * v_order.fx_rate AS back
        FROM order_items i
        LEFT JOIN (SELECT ri.order_item_id, SUM(ri.qty) AS qty
                   FROM return_refunds l JOIN return_items ri ON ri.return_id = l.return_id
                   WHERE l.refund_id = p_refund_id GROUP BY ri.order_item_id) b ON b.order_item_id = i.id
        WHERE i.order_id = p_order_id GROUP BY i.tax_class
        UNION ALL
        SELECT NULL, (v_order.total - v_goods) * v_order.fx_rate, 0
    ), room AS (
        SELECT p.tax_class, p.gross, p.back, p.gross * GREATEST(1 - v_reduced - COALESCE((
                   SELECT MAX(d.share) FROM done d JOIN order_tax_lines t ON t.id = d.id
                   WHERE t.tax_class IS NOT DISTINCT FROM p.tax_class), 0), 0) AS room
        FROM part p WHERE p.gross > 0
    ), want AS (
        SELECT r.*, LEAST(r.back, r.room) AS first,
               SUM(LEAST(r.back, r.room)) OVER (PARTITION BY r.tax_class IS NULL) AS all_first,
               SUM(r.room) OVER (PARTITION BY r.tax_class IS NULL) AS all_room,
               CASE WHEN r.tax_class IS NULL
                    THEN GREATEST(p_amount - COALESCE((SELECT SUM(g.room) FROM room g WHERE g.tax_class IS NOT NULL), 0), 0)
                    ELSE p_amount END AS money
        FROM room r
    ), given AS (
        SELECT tax_class, LEAST(room,
                   COALESCE(first * LEAST(money / NULLIF(all_first, 0), 1), 0)
                   + COALESCE((room - first) * GREATEST(money - all_first, 0) / NULLIF(all_room - all_first, 0), 0)) / gross AS share
        FROM want
    )
    -- By running total, so that several part refunds add up to the cent
    INSERT INTO refund_tax_lines (refund_id, order_tax_line_id, share, taxable_amount, tax_amount)
    SELECT p_refund_id, t.id, g.share,
           ROUND(t.taxable_amount * v_order.fx_rate * (COALESCE(d.share, 0) + g.share), 2) - COALESCE(d.taxable, 0),
           ROUND(t.tax_amount * v_order.fx_rate * (COALESCE(d.share, 0) + g.share), 2) - COALESCE(d.tax, 0)
    FROM given g
    JOIN order_tax_lines t ON t.order_id = p_order_id AND t.tax_class IS NOT DISTINCT FROM g.tax_class
    LEFT JOIN done d ON d.id = t.id
    WHERE g.share > 0;
    SELECT COALESCE(SUM(tax_amount), 0) INTO v_tax FROM refund_tax_lines WHERE refund_id = p_refund_id;
    RETURN v_tax;
END;
$$ LANGUAGE plpgsql;

-- Also puts the money back on a gift card when that is what paid. A card that has expired,
-- or soon will, gets 90 days: otherwise purge_old_data() would take the refund away again.
CREATE FUNCTION post_refund() RETURNS TRIGGER AS $$
DECLARE
    v_payment payments%ROWTYPE;
    v_order orders%ROWTYPE;
    v_amount NUMERIC;
    v_from_credit NUMERIC;
    v_tax NUMERIC := 0;
    v_fee NUMERIC;                                       -- kept back for the return
    v_fee_tax NUMERIC;
BEGIN
    IF TG_OP = 'UPDATE' AND OLD.status = 'succeeded' THEN
        RETURN NULL;
    END IF;
    SELECT * INTO v_payment FROM payments WHERE id = NEW.payment_id;
    SELECT * INTO v_order FROM orders WHERE id = v_payment.order_id FOR NO KEY UPDATE;
    v_amount := ROUND(NEW.amount * v_order.fx_rate, 2);
    v_fee := ROUND(NEW.return_fee * v_order.fx_rate, 2);
    IF v_order.delivered_at IS NULL THEN
        v_from_credit := v_amount;                       -- nothing sold yet: simply their money back
    ELSE                                                 -- overpayment first, the rest undoes the sale
        v_from_credit := LEAST(v_amount, GREATEST(customer_credit(v_order.id), 0));
        IF v_amount - v_from_credit + v_fee > 0 THEN     -- the goods are undone in full, the fee is a sale of its own
            v_tax := split_refund_tax(NEW.id, v_order.id, v_amount - v_from_credit + v_fee);
        END IF;
    END IF;
    IF v_fee > 0 THEN
        v_fee_tax := split_return_fee_tax(NEW.id, v_order.id, v_fee);
        PERFORM post_journal(biz_date(CURRENT_TIMESTAMP), 'Return fee for ' || v_order.order_no, 'refunds', NEW.id, 'return_fee', v_order.id,
            ARRAY['1100', '4020', '2200'], ARRAY[v_fee, v_fee_tax - v_fee, -v_fee_tax]);
    END IF;
    PERFORM post_journal(biz_date(CURRENT_TIMESTAMP), 'Refund for ' || v_order.order_no, 'refunds', NEW.id, 'refunded', v_order.id,
        ARRAY['1100', '4030', '2200', CASE v_payment.method WHEN 'gift_card' THEN '2300' ELSE '1000' END],
        ARRAY[v_from_credit - v_fee, v_amount - v_from_credit + v_fee - v_tax, v_tax, -v_amount]);
    IF v_payment.method = 'gift_card' THEN
        UPDATE gift_cards SET expires_at = CURRENT_TIMESTAMP + INTERVAL '90 days'
        WHERE id = v_payment.gift_card_id AND expires_at < CURRENT_TIMESTAMP + INTERVAL '90 days';
        INSERT INTO gift_card_transactions (gift_card_id, order_id, kind, amount)
        VALUES (v_payment.gift_card_id, v_order.id, 'refund', NEW.amount);
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_post_refund
    AFTER INSERT OR UPDATE ON refunds
    FOR EACH ROW WHEN (NEW.status = 'succeeded')
    EXECUTE FUNCTION post_refund();

-- Refunds may come before or after the return is completed: post_refund() books a refund
-- after delivery against the sale, not against 1100, so the credit read below is the same.
CREATE FUNCTION post_order() RETURNS TRIGGER AS $$
DECLARE
    v_total NUMERIC := ROUND(NEW.total * NEW.fx_rate, 2);
    v_tax NUMERIC := ROUND(NEW.tax * NEW.fx_rate, 2);
    v_shipping NUMERIC := ROUND((NEW.shipping_fee - (SELECT COALESCE(SUM(tax_amount), 0) FROM order_tax_lines
        WHERE order_id = NEW.id AND tax_class IS NULL)) * NEW.fx_rate, 2);      -- without its tax
    v_discount NUMERIC := ROUND(NEW.discount * NEW.fx_rate, 2);
    v_day DATE := biz_date(NEW.delivered_at);
    v_captured NUMERIC;
    v_refunded NUMERIC;
    v_undo NUMERIC := 0;
    v_undo_tax NUMERIC;
    v_cost NUMERIC;
BEGIN
    IF NEW.status = 'delivered' THEN
        -- Sales are booked without tax; discounts as given, that is with tax
        PERFORM post_journal(v_day, 'Sale ' || NEW.order_no, 'orders', NEW.id, 'delivered', NEW.id,
            ARRAY['1100', '4010', '2200', '4020', '4000'],
            ARRAY[v_total, v_discount, -v_tax, -v_shipping, -(v_total + v_discount - v_tax - v_shipping)]);
        SELECT -SUM(total_cost) INTO v_cost FROM stock_movements
        WHERE order_id = NEW.id AND reason IN ('sale', 'cancellation', 'return');
        PERFORM post_journal(v_day, 'Cost of ' || NEW.order_no, 'orders', NEW.id, 'cogs', NEW.id,
            ARRAY['5000', '1210'], ARRAY[v_cost, -v_cost]);
        -- Refunds given before delivery were a price reduction, not a debt
        SELECT COALESCE(SUM(p.amount), 0), COALESCE(SUM(r.amount), 0) INTO v_captured, v_refunded
        FROM payments p LEFT JOIN (SELECT payment_id, SUM(amount) AS amount FROM refunds
                                   WHERE status = 'succeeded' GROUP BY payment_id) r ON r.payment_id = p.id
        WHERE p.order_id = NEW.id AND p.status = 'captured';
        v_undo := ROUND(LEAST(v_refunded, GREATEST(NEW.total - (v_captured - v_refunded), 0)) * NEW.fx_rate, 2);
    ELSIF OLD.status = 'delivered' THEN                  -- returned: whatever was never paid is not owed any more
        v_undo := GREATEST(-customer_credit(NEW.id), 0);
        v_day := biz_date(CURRENT_TIMESTAMP);
    END IF;
    IF v_undo > 0 THEN
        v_undo_tax := COALESCE(ROUND(v_undo * v_tax / NULLIF(v_total, 0), 2), 0);
        PERFORM post_journal(v_day, 'Reduction on ' || NEW.order_no, 'orders', NEW.id, 'reduction_' || NEW.status, NEW.id,
            ARRAY['4030', '2200', '1100'], ARRAY[v_undo - v_undo_tax, v_undo_tax, -v_undo]);
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_post_order
    AFTER UPDATE ON orders
    FOR EACH ROW WHEN (NEW.status IN ('delivered', 'returned') AND NEW.status <> OLD.status)
    EXECUTE FUNCTION post_order();

-- Redeeming and refunding are booked with the payment and the refund.
-- A sold card counts as money in the gateway account (1010).
CREATE FUNCTION post_gift_card() RETURNS TRIGGER AS $$
DECLARE
    v_other TEXT;
BEGIN
    SELECT CASE WHEN NEW.kind = 'expire' THEN '4900' WHEN source = 'sold' THEN '1010'
                WHEN source = 'promotion' THEN '6020' ELSE '4030' END INTO v_other
    FROM gift_cards WHERE id = NEW.gift_card_id;
    PERFORM post_journal(biz_date(NEW.created_at), 'Gift card ' || NEW.kind, 'gift_card_transactions', NEW.id, NEW.kind, NULL,
        ARRAY[v_other, '2300'], ARRAY[NEW.amount, -NEW.amount]);
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_post_gift_card
    AFTER INSERT ON gift_card_transactions
    FOR EACH ROW WHEN (NEW.kind IN ('issue', 'expire'))
    EXECUTE FUNCTION post_gift_card();

CREATE FUNCTION post_purchase_order_tax() RETURNS TRIGGER AS $$
DECLARE
    v_tax NUMERIC := ROUND(NEW.recoverable_tax * NEW.fx_rate, 2);
BEGIN
    PERFORM post_journal(biz_date(NEW.received_at), 'Reclaimable tax on ' || NEW.po_no, 'purchase_orders', NEW.id, 'tax', NULL,
        ARRAY['2200', '2000'], ARRAY[v_tax, -v_tax]);
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_post_purchase_order_tax
    AFTER UPDATE ON purchase_orders
    FOR EACH ROW WHEN (NEW.status = 'received' AND OLD.status <> 'received')
    EXECUTE FUNCTION post_purchase_order_tax();

CREATE TABLE supplier_payments (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
    po_id INTEGER REFERENCES purchase_orders(id) ON DELETE RESTRICT,     -- NULL = goods bought without a PO
    amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),    -- PO's currency; base currency without a PO
    bank_amount NUMERIC(12,2) CHECK (bank_amount > 0),   -- what left the bank, base currency; NULL = at the PO's rate
    paid_on DATE NOT NULL,
    reference VARCHAR(100),
    recorded_by INTEGER DEFAULT current_app_user() REFERENCES users(user_id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_supplier_payments_po_id ON supplier_payments(po_id);
CREATE INDEX idx_supplier_payments_supplier_id ON supplier_payments(supplier_id);

CREATE TRIGGER trigger_supplier_payments_append_only
    BEFORE UPDATE OR DELETE ON supplier_payments
    FOR EACH ROW EXECUTE FUNCTION block_changes();

CREATE FUNCTION post_supplier_payment() RETURNS TRIGGER AS $$
DECLARE
    v_po purchase_orders%ROWTYPE;
    v_owed NUMERIC := NEW.amount;
    v_bank NUMERIC;
BEGIN
    IF NEW.po_id IS NOT NULL THEN
        SELECT * INTO v_po FROM purchase_orders WHERE id = NEW.po_id;
        IF v_po.supplier_id <> NEW.supplier_id THEN
            RAISE EXCEPTION 'purchase order % is from another supplier', v_po.po_no;
        ELSIF v_po.status IN ('draft', 'cancelled') THEN
            RAISE EXCEPTION 'purchase order % is %', v_po.po_no, v_po.status;
        END IF;
        v_owed := ROUND(NEW.amount * v_po.fx_rate, 2);
    END IF;
    v_bank := COALESCE(NEW.bank_amount, v_owed);
    PERFORM post_journal(NEW.paid_on, 'Supplier payment', 'supplier_payments', NEW.id, 'paid', NULL,
        ARRAY['2000', '7100', '1000'], ARRAY[v_owed, v_bank - v_owed, -v_bank], TRUE);
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_post_supplier_payment
    AFTER INSERT ON supplier_payments
    FOR EACH ROW EXECUTE FUNCTION post_supplier_payment();

-- Paying the collected tax to the authority
CREATE TABLE tax_remittances (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    country_code CHAR(2) NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
    region_code VARCHAR(100),
    period_start DATE NOT NULL,
    period_end DATE NOT NULL,
    amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),    -- base currency
    paid_on DATE NOT NULL,
    reference VARCHAR(100),
    recorded_by INTEGER DEFAULT current_app_user() REFERENCES users(user_id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (period_end >= period_start)
);

CREATE TRIGGER trigger_tax_remittances_append_only
    BEFORE UPDATE OR DELETE ON tax_remittances
    FOR EACH ROW EXECUTE FUNCTION block_changes();

CREATE FUNCTION post_tax_remittance() RETURNS TRIGGER AS $$
BEGIN
    PERFORM post_journal(NEW.paid_on, 'Sales tax paid', 'tax_remittances', NEW.id, 'paid', NULL,
        ARRAY['2200', '1000'], ARRAY[NEW.amount, -NEW.amount], TRUE);
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_post_tax_remittance
    AFTER INSERT ON tax_remittances
    FOR EACH ROW EXECUTE FUNCTION post_tax_remittance();

-- Every bill that is not stock: rent, salaries, courier invoices, equipment, income tax.
-- Not gateway fees: those come from payments.gateway_fee.
CREATE TABLE expense_categories (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name VARCHAR(100) UNIQUE NOT NULL,
    account_code VARCHAR(10) NOT NULL,
    section VARCHAR(20) NOT NULL CHECK (section IN ('cogs', 'opex', 'fixed', 'other', 'tax')),
    FOREIGN KEY (account_code, section) REFERENCES accounts(code, section) ON DELETE RESTRICT
);

INSERT INTO expense_categories (name, account_code, section)
SELECT name, code, section FROM accounts
WHERE code IN ('1500', '5100', '5300', '6000', '6010', '6020', '6030', '6050', '6060', '6090', '7000', '8000');

-- Bills already booked are paid off against the account they were booked to
CREATE FUNCTION guard_expense_category() RETURNS TRIGGER AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM expenses WHERE category_id = OLD.id) THEN
        RAISE EXCEPTION 'category % is in use; add a new one for another account', OLD.name;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_guard_expense_category
    BEFORE UPDATE ON expense_categories
    FOR EACH ROW WHEN ((NEW.account_code, NEW.section) IS DISTINCT FROM (OLD.account_code, OLD.section))
    EXECUTE FUNCTION guard_expense_category();

CREATE TABLE expenses (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    category_id INTEGER NOT NULL REFERENCES expense_categories(id) ON DELETE RESTRICT,
    amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),    -- including tax
    recoverable_tax NUMERIC(12,2) NOT NULL DEFAULT 0,    -- the part of amount you can reclaim
    currency CHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    fx_rate NUMERIC(20,10) NOT NULL DEFAULT 1,           -- set by trigger
    description TEXT,
    vendor VARCHAR(255),
    invoice_ref VARCHAR(100),
    channel VARCHAR(100),                                -- for marketing: the utm_source it paid for
    incurred_on DATE NOT NULL,                           -- counts in the P&L from this day
    paid_on DATE,                                        -- NULL = still owed (accounts payable)
    paid_from VARCHAR(10) NOT NULL DEFAULT 'bank' CHECK (paid_from IN ('bank', 'cash')),
    voided_at TIMESTAMPTZ,                               -- entered by mistake: set this, then enter it again
    recorded_by INTEGER DEFAULT current_app_user() REFERENCES users(user_id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT expenses_tax_check CHECK (recoverable_tax >= 0 AND recoverable_tax < amount),
    CONSTRAINT expenses_dates CHECK (paid_on >= incurred_on)     -- pay earlier? book it to Prepaid by hand
);

CREATE INDEX idx_expenses_incurred_on ON expenses(incurred_on);
CREATE INDEX idx_expenses_category_id ON expenses(category_id, incurred_on);
CREATE INDEX idx_expenses_unpaid ON expenses(incurred_on) WHERE paid_on IS NULL AND voided_at IS NULL;

CREATE TRIGGER trigger_update_expenses_updated_at
    BEFORE UPDATE ON expenses
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
CREATE TRIGGER trigger_expenses_no_delete
    BEFORE DELETE ON expenses
    FOR EACH ROW EXECUTE FUNCTION block_changes();

CREATE FUNCTION guard_expense() RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        NEW.fx_rate := get_fx_rate(NEW.currency, NEW.incurred_on);
        IF NEW.voided_at IS NOT NULL THEN
            RAISE EXCEPTION 'a new expense cannot be void';
        END IF;
    ELSIF OLD.voided_at IS NOT NULL
       OR (NEW.category_id, NEW.amount, NEW.recoverable_tax, NEW.currency, NEW.fx_rate, NEW.incurred_on)
          IS DISTINCT FROM (OLD.category_id, OLD.amount, OLD.recoverable_tax, OLD.currency, OLD.fx_rate, OLD.incurred_on)
       OR (OLD.paid_on IS NOT NULL AND (NEW.paid_on, NEW.paid_from) IS DISTINCT FROM (OLD.paid_on, OLD.paid_from)) THEN
        RAISE EXCEPTION 'expense % is in the books; void it and enter it again', OLD.id;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_guard_expense
    BEFORE INSERT OR UPDATE ON expenses
    FOR EACH ROW EXECUTE FUNCTION guard_expense();

CREATE FUNCTION post_expense() RETURNS TRIGGER AS $$
DECLARE
    v_amount NUMERIC := ROUND(NEW.amount * NEW.fx_rate, 2);
    v_tax NUMERIC := ROUND(NEW.recoverable_tax * NEW.fx_rate, 2);
    v_account TEXT;
    v_payable TEXT;
    e RECORD;
BEGIN
    SELECT account_code, CASE section WHEN 'fixed' THEN '2010' ELSE '2000' END INTO v_account, v_payable
    FROM expense_categories WHERE id = NEW.category_id;
    IF TG_OP = 'INSERT' THEN
        PERFORM post_journal(NEW.incurred_on, COALESCE(NEW.description, NEW.vendor, 'Expense'), 'expenses', NEW.id, 'incurred', NULL,
            ARRAY[v_account, '2200', v_payable], ARRAY[v_amount - v_tax, v_tax, -v_amount], TRUE);
    END IF;
    IF NEW.paid_on IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.paid_on IS NULL) THEN
        PERFORM post_journal(NEW.paid_on, 'Paid: ' || COALESCE(NEW.description, NEW.vendor, 'expense'), 'expenses', NEW.id, 'paid', NULL,
            ARRAY[v_payable, CASE NEW.paid_from WHEN 'cash' THEN '1005' ELSE '1000' END], ARRAY[v_amount, -v_amount], TRUE);
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.voided_at IS NOT NULL AND OLD.voided_at IS NULL THEN
        FOR e IN SELECT j.id, j.event, j.entry_date, array_agg(l.account_code::TEXT) AS codes, array_agg(l.credit - l.debit) AS amounts
                 FROM journal_entries j JOIN journal_lines l ON l.entry_id = j.id
                 WHERE j.source_table = 'expenses' AND j.source_id = NEW.id GROUP BY j.id LOOP
            PERFORM post_journal(e.entry_date, 'Void of entry ' || e.id, 'expenses', NEW.id, 'void_' || e.event, NULL, e.codes, e.amounts);
        END LOOP;
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_post_expense
    AFTER INSERT OR UPDATE ON expenses
    FOR EACH ROW EXECUTE FUNCTION post_expense();

CREATE TRIGGER trigger_audit AFTER INSERT OR UPDATE OR DELETE ON accounting_periods
    FOR EACH ROW EXECUTE FUNCTION audit_row('id');
CREATE TRIGGER trigger_audit AFTER INSERT OR UPDATE OR DELETE ON expenses
    FOR EACH ROW EXECUTE FUNCTION audit_row('id');
CREATE TRIGGER trigger_audit AFTER INSERT OR UPDATE OR DELETE ON accounts
    FOR EACH ROW EXECUTE FUNCTION audit_row('code');

-- =====================================================
-- 19. Financial statements (base currency; roles admin and finance)
--     SELECT * FROM income_statement('2026-04-01', '2026-04-30');    dates are inclusive
--     SELECT * FROM balance_sheet('2026-04-30');
--     SELECT * FROM cash_flow('2026-04-01', '2026-04-30');
-- =====================================================
CREATE FUNCTION income_statement(p_from DATE, p_to DATE)
RETURNS TABLE (line INTEGER, item TEXT, amount NUMERIC, is_total BOOLEAN) AS $$
BEGIN
    PERFORM require_role('admin', 'finance');
    RETURN QUERY
    WITH b AS (
        SELECT a.code, a.name, a.section, SUM(l.credit - l.debit) AS amt
        FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id JOIN accounts a ON a.code = l.account_code
        WHERE e.entry_date BETWEEN p_from AND p_to AND a.type IN ('income', 'expense')
        GROUP BY a.code
    ), pos(section, ord) AS (VALUES ('revenue', 1), ('cogs', 2), ('opex', 3), ('other', 4), ('tax', 5)),
    totals(ord, label) AS (VALUES (1, 'Net revenue'), (2, 'Gross profit'), (3, 'Operating profit'),
                                  (4, 'Profit before tax'), (5, 'Net profit'))
    SELECT (ROW_NUMBER() OVER (ORDER BY x.ord, x.total, x.code))::INTEGER, x.label, x.amt, x.total
    FROM (
        SELECT pos.ord, FALSE AS total, b.code::TEXT AS code, b.name::TEXT AS label, b.amt FROM b JOIN pos ON pos.section = b.section
        UNION ALL
        SELECT t.ord, TRUE, NULL, t.label,
               COALESCE((SELECT SUM(b.amt) FROM b JOIN pos ON pos.section = b.section WHERE pos.ord <= t.ord), 0)
        FROM totals t
    ) x ORDER BY 1;
END;
$$ LANGUAGE plpgsql;

-- Customer accounts are split: orders that owe us are an asset, prepaid ones a liability.
-- Profit is never "closed" into equity by an entry; it is simply added up to the date.
CREATE FUNCTION balance_sheet(p_as_of DATE)
RETURNS TABLE (line INTEGER, side TEXT, item TEXT, amount NUMERIC, is_total BOOLEAN) AS $$
BEGIN
    PERFORM require_role('admin', 'finance');
    RETURN QUERY
    WITH l AS (
        SELECT e.order_id, a.code, a.name, a.type, jl.debit - jl.credit AS amt
        FROM journal_entries e JOIN journal_lines jl ON jl.entry_id = e.id JOIN accounts a ON a.code = jl.account_code
        WHERE e.entry_date <= p_as_of
    ), customers AS (
        SELECT SUM(l.amt) AS amt FROM l WHERE l.code = '1100' GROUP BY l.order_id
    ), items AS (
        SELECT 1 AS ord, l.code::TEXT AS code, l.name::TEXT AS label, SUM(l.amt) AS amt
        FROM l WHERE l.type = 'asset' AND l.code <> '1100' GROUP BY l.code, l.name
        UNION ALL
        SELECT 1, '1100', 'Receivable from customers', SUM(c.amt) FROM customers c WHERE c.amt > 0
        UNION ALL
        SELECT 2, '2100', 'Customer deposits and refunds owed', -SUM(c.amt) FROM customers c WHERE c.amt < 0
        UNION ALL
        SELECT CASE l.type WHEN 'liability' THEN 2 ELSE 3 END, l.code, l.name, -SUM(l.amt)
        FROM l WHERE l.type IN ('liability', 'equity') GROUP BY l.type, l.code, l.name
        UNION ALL
        SELECT 3, '3900', 'Retained earnings (profit to date)', -SUM(l.amt) FROM l WHERE l.type IN ('income', 'expense')
    ), sides(ord, side) AS (VALUES (1, 'Assets'), (2, 'Liabilities'), (3, 'Equity'))
    SELECT (ROW_NUMBER() OVER (ORDER BY x.ord, x.total, x.code))::INTEGER, x.side, x.label, x.amt, x.total
    FROM (
        SELECT s.ord, FALSE AS total, i.code, s.side, i.label, i.amt FROM items i JOIN sides s ON s.ord = i.ord WHERE i.amt <> 0
        UNION ALL
        SELECT s.ord, TRUE, NULL, s.side, 'Total ' || LOWER(s.side), COALESCE((SELECT SUM(i.amt) FROM items i WHERE i.ord = s.ord), 0)
        FROM sides s
        UNION ALL
        SELECT 4, TRUE, NULL, 'Check', 'Total liabilities and equity', COALESCE((SELECT SUM(i.amt) FROM items i WHERE i.ord > 1), 0)
    ) x ORDER BY 1;
END;
$$ LANGUAGE plpgsql;

-- Direct method: every entry that touches bank or cash, by what was on its other side
CREATE FUNCTION cash_flow(p_from DATE, p_to DATE)
RETURNS TABLE (line INTEGER, activity TEXT, item TEXT, amount NUMERIC, is_total BOOLEAN) AS $$
BEGIN
    PERFORM require_role('admin', 'finance');
    RETURN QUERY
    WITH cash AS (
        SELECT e.id, e.entry_date, SUM(l.debit - l.credit) AS amt
        FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id JOIN accounts a ON a.code = l.account_code
        WHERE a.section = 'cash' AND e.entry_date <= p_to GROUP BY e.id
    ), flows AS (
        SELECT a.cash_flow::TEXT AS act, a.code::TEXT AS code, a.name::TEXT AS label, SUM(l.credit - l.debit) AS amt
        FROM cash c JOIN journal_lines l ON l.entry_id = c.id JOIN accounts a ON a.code = l.account_code
        WHERE c.entry_date >= p_from AND a.section <> 'cash' GROUP BY a.code
    ), acts(ord, act) AS (VALUES (1, 'operating'), (2, 'investing'), (3, 'financing'))
    SELECT (ROW_NUMBER() OVER (ORDER BY x.ord, x.total, x.code))::INTEGER, x.act, x.label, x.amt, x.total
    FROM (
        SELECT 0 AS ord, TRUE AS total, NULL::TEXT AS code, NULL::TEXT AS act, 'Opening cash' AS label,
               COALESCE((SELECT SUM(c.amt) FROM cash c WHERE c.entry_date < p_from), 0) AS amt
        UNION ALL
        SELECT s.ord, FALSE, f.code, f.act, f.label, f.amt FROM flows f JOIN acts s ON s.act = f.act WHERE f.amt <> 0
        UNION ALL
        SELECT s.ord, TRUE, NULL, s.act, 'Net cash from ' || s.act, COALESCE((SELECT SUM(f.amt) FROM flows f WHERE f.act = s.act), 0)
        FROM acts s
        UNION ALL
        SELECT 4, TRUE, NULL, NULL, 'Closing cash', COALESCE((SELECT SUM(c.amt) FROM cash c), 0)
    ) x ORDER BY 1;
END;
$$ LANGUAGE plpgsql;

CREATE FUNCTION trial_balance(p_as_of DATE)
RETURNS TABLE (code VARCHAR, name VARCHAR, debit NUMERIC, credit NUMERIC) AS $$
BEGIN
    PERFORM require_role('admin', 'finance');
    RETURN QUERY
    SELECT a.code, a.name, GREATEST(SUM(l.debit - l.credit), 0), GREATEST(SUM(l.credit - l.debit), 0)
    FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id JOIN accounts a ON a.code = l.account_code
    WHERE e.entry_date <= p_as_of GROUP BY a.code ORDER BY a.code;
END;
$$ LANGUAGE plpgsql;

-- Tax on orders delivered and return fees kept in the period, less the tax share of refunds made in it.
-- For the amount to pay, also look at account 2200: it includes the tax you can reclaim.
CREATE FUNCTION tax_report(p_from DATE, p_to DATE)
RETURNS TABLE (country_code CHAR, region_code VARCHAR, tax_name VARCHAR, rate NUMERIC,
               orders BIGINT, taxable NUMERIC, tax_charged NUMERIC, tax_refunded NUMERIC, tax_net NUMERIC) AS $$
BEGIN
    PERFORM require_role('admin', 'finance');
    RETURN QUERY
    WITH sold AS (
        SELECT t.country_code, t.region_code, t.tax_name, t.rate, 1 AS n, t.taxable_amount * o.fx_rate AS taxable,
               t.tax_amount * o.fx_rate AS charged, 0::NUMERIC AS refunded
        FROM order_tax_lines t JOIN orders o ON o.id = t.order_id
        WHERE biz_date(o.delivered_at) BETWEEN p_from AND p_to
    ), reduced AS (                                      -- from the journal, so it agrees with account 2200
        SELECT t.country_code, t.region_code, t.tax_name, t.rate, 0, -t.taxable_amount * u.tax / o.tax,
               0::NUMERIC, t.tax_amount * u.tax / o.tax
        FROM (SELECT e.order_id, SUM(l.debit) AS tax
              FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
              WHERE l.account_code = '2200' AND l.debit > 0 AND e.source_table = 'orders'
                AND e.entry_date BETWEEN p_from AND p_to GROUP BY e.order_id) u
        JOIN orders o ON o.id = u.order_id JOIN order_tax_lines t ON t.order_id = o.id
    ), refunded AS (
        SELECT t.country_code, t.region_code, t.tax_name, t.rate, 0, -f.taxable_amount, 0::NUMERIC, f.tax_amount
        FROM journal_entries e JOIN refund_tax_lines f ON f.refund_id = e.source_id
        JOIN order_tax_lines t ON t.id = f.order_tax_line_id
        WHERE e.source_table = 'refunds' AND e.event = 'refunded' AND e.entry_date BETWEEN p_from AND p_to
    ), fees AS (                                         -- return fees kept back
        SELECT f.country_code, f.region_code, f.tax_name, f.rate, 0, f.taxable_amount, f.tax_amount, 0::NUMERIC
        FROM journal_entries e JOIN return_fee_tax_lines f ON f.refund_id = e.source_id
        WHERE e.source_table = 'refunds' AND e.event = 'return_fee' AND e.entry_date BETWEEN p_from AND p_to
    ), x AS (SELECT * FROM sold UNION ALL SELECT * FROM reduced UNION ALL SELECT * FROM refunded UNION ALL SELECT * FROM fees)
    SELECT x.country_code, x.region_code, x.tax_name, x.rate, SUM(x.n),
           ROUND(SUM(x.taxable), 2), ROUND(SUM(x.charged), 2), ROUND(SUM(x.refunded), 2),
           ROUND(SUM(x.charged - x.refunded), 2)
    FROM x GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4;
END;
$$ LANGUAGE plpgsql;

-- One row per month. break_even_revenue = the revenue at which the month makes no loss.
CREATE VIEW v_monthly_pnl AS
WITH m AS (
    SELECT DATE_TRUNC('month', e.entry_date)::DATE AS month,
           COALESCE(SUM(l.credit - l.debit) FILTER (WHERE a.section = 'revenue'), 0) AS revenue,
           COALESCE(SUM(l.debit - l.credit) FILTER (WHERE a.section = 'cogs'), 0) AS cogs,
           COALESCE(SUM(l.debit - l.credit) FILTER (WHERE a.code = '6040'), 0) AS payment_fees,
           COALESCE(SUM(l.debit - l.credit) FILTER (WHERE a.section = 'opex' AND a.code <> '6040'), 0) AS fixed_costs,
           COALESCE(SUM(l.credit - l.debit) FILTER (WHERE a.section = 'other'), 0) AS other_net,
           COALESCE(SUM(l.debit - l.credit) FILTER (WHERE a.section = 'tax'), 0) AS income_tax
    FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id JOIN accounts a ON a.code = l.account_code
    WHERE (SELECT can_view('admin', 'finance')) AND a.type IN ('income', 'expense')
    GROUP BY 1
)
SELECT month, revenue, cogs, revenue - cogs AS gross_profit,
       ROUND(100 * (revenue - cogs) / NULLIF(revenue, 0), 1) AS gross_margin_pct,
       payment_fees, fixed_costs, other_net, income_tax,
       revenue - cogs - payment_fees - fixed_costs + other_net - income_tax AS net_profit,
       CASE WHEN revenue - cogs - payment_fees > 0
            THEN ROUND(fixed_costs * revenue / (revenue - cogs - payment_fees), 2) END AS break_even_revenue
FROM m;

-- Unpaid bills and purchase orders. PO amounts cover what has been received.
CREATE VIEW v_accounts_payable AS
SELECT 'expense' AS kind, x.id, x.vendor::TEXT AS owed_to, x.incurred_on AS since,
       ROUND(x.amount * x.fx_rate, 2) AS amount_owed
FROM expenses x
WHERE x.paid_on IS NULL AND x.voided_at IS NULL AND (SELECT can_view('admin', 'finance'))
UNION ALL
SELECT 'purchase_order', po.id, s.name, biz_date(po.ordered_at),
       ROUND((i.received + CASE WHEN po.status = 'received' THEN po.recoverable_tax ELSE 0 END - COALESCE(p.paid, 0)) * po.fx_rate, 2)
FROM purchase_orders po
JOIN suppliers s ON s.id = po.supplier_id
JOIN (SELECT po_id, SUM(received_qty * unit_cost) AS received FROM purchase_order_items GROUP BY po_id) i ON i.po_id = po.id
LEFT JOIN (SELECT po_id, SUM(amount) AS paid FROM supplier_payments GROUP BY po_id) p ON p.po_id = po.id
WHERE (SELECT can_view('admin', 'finance'))
  AND i.received + CASE WHEN po.status = 'received' THEN po.recoverable_tax ELSE 0 END <> COALESCE(p.paid, 0);

-- Every difference must be 0. Look at it before closing a month.
-- Customers and tax: manual entries are left out, the shop knows nothing of them. How much
-- of a refund undid the sale (the rest was overpaid) depends on what came first, so that
-- split is read from the journal; everything else is worked out from the shop's own rows.
CREATE VIEW v_books_check AS
WITH gl AS (SELECT account_code, SUM(debit - credit) AS amt FROM journal_lines GROUP BY account_code),
undone AS (                                              -- sales undone by refunds and reductions
    SELECT e.order_id, x.amt,
           CASE e.source_table WHEN 'refunds' THEN COALESCE((SELECT SUM(f.tax_amount) FROM refund_tax_lines f WHERE f.refund_id = e.source_id), 0)
                ELSE ROUND(x.amt * ROUND(o.tax * o.fx_rate, 2) / NULLIF(ROUND(o.total * o.fx_rate, 2), 0), 2) END AS tax
    FROM journal_entries e
    JOIN orders o ON o.id = e.order_id
    JOIN (SELECT entry_id, SUM(debit - credit) AS amt FROM journal_lines
          WHERE account_code IN ('4030', '2200') GROUP BY entry_id) x ON x.entry_id = e.id
    WHERE (e.source_table = 'refunds' AND e.event = 'refunded') OR (e.source_table = 'orders' AND e.event LIKE 'reduction%')
), customers AS (                                        -- per order: + owes us, - we owe them
    SELECT COALESCE(b.amt, 0) AS books,
           CASE WHEN o.delivered_at IS NULL THEN 0 ELSE ROUND(o.total * o.fx_rate, 2) END
           - COALESCE(p.amt, 0) + COALESCE(r.amt, 0) - COALESCE(u.amt, 0) AS shop      -- r includes the return fees
    FROM orders o
    LEFT JOIN (SELECT e.order_id, SUM(l.debit - l.credit) AS amt FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
               WHERE l.account_code = '1100' GROUP BY e.order_id) b ON b.order_id = o.id
    LEFT JOIN (SELECT p.order_id, SUM(ROUND(p.amount * o.fx_rate, 2)) AS amt FROM payments p JOIN orders o ON o.id = p.order_id
               WHERE p.status = 'captured' GROUP BY p.order_id) p ON p.order_id = o.id
    LEFT JOIN (SELECT p.order_id, SUM(ROUND(r.amount * o.fx_rate, 2) + ROUND(r.return_fee * o.fx_rate, 2)) AS amt
               FROM refunds r JOIN payments p ON p.id = r.payment_id JOIN orders o ON o.id = p.order_id
               WHERE r.status = 'succeeded' GROUP BY p.order_id) r ON r.order_id = o.id
    LEFT JOIN (SELECT order_id, SUM(amt) AS amt FROM undone GROUP BY order_id) u ON u.order_id = o.id
)
SELECT c.item, COALESCE(c.books, 0) AS books, COALESCE(c.shop, 0) AS shop, COALESCE(c.books, 0) - COALESCE(c.shop, 0) AS difference
FROM (
    SELECT 'debits = credits' AS item, (SELECT SUM(amt) FROM gl) AS books, 0::NUMERIC AS shop
    UNION ALL
    SELECT 'inventory', (SELECT amt FROM gl WHERE account_code = '1200'), (SELECT SUM(inventory_value) FROM product_variants)
    UNION ALL
    SELECT 'inventory in undelivered orders', (SELECT amt FROM gl WHERE account_code = '1210'),
           (SELECT -SUM(m.total_cost) FROM stock_movements m JOIN orders o ON o.id = m.order_id
            WHERE o.delivered_at IS NULL AND m.reason IN ('sale', 'cancellation', 'return'))
    UNION ALL
    SELECT 'gift cards', (SELECT -amt FROM gl WHERE account_code = '2300'), (SELECT SUM(balance) FROM gift_cards)
    UNION ALL
    SELECT 'receivable from customers', SUM(books) FILTER (WHERE books > 0), SUM(shop) FILTER (WHERE shop > 0) FROM customers
    UNION ALL
    SELECT 'customer deposits and refunds owed', -SUM(books) FILTER (WHERE books < 0), -SUM(shop) FILTER (WHERE shop < 0) FROM customers
    UNION ALL
    SELECT 'sales tax payable, less reclaimable',
           (SELECT SUM(l.credit - l.debit) FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
            WHERE l.account_code = '2200' AND e.source_table <> 'manual'),
           (SELECT COALESCE(SUM(ROUND(tax * fx_rate, 2)), 0) FROM orders WHERE delivered_at IS NOT NULL)
           - (SELECT COALESCE(SUM(tax), 0) FROM undone)
           + (SELECT COALESCE(SUM(tax_amount), 0) FROM return_fee_tax_lines)
           - (SELECT COALESCE(SUM(ROUND(recoverable_tax * fx_rate, 2)), 0) FROM purchase_orders WHERE status = 'received')
           - (SELECT COALESCE(SUM(ROUND(recoverable_tax * fx_rate, 2)), 0) FROM expenses WHERE voided_at IS NULL)
           - (SELECT COALESCE(SUM(amount), 0) FROM tax_remittances)
) c
WHERE (SELECT can_view('admin', 'finance'));

-- =====================================================
-- 20. Business analysis (base currency, by order date; roles admin and finance)
--     Sales leave out pending and cancelled orders. Net sales = after discount, without tax;
--     gross sales and discounts are with tax, as the customer saw them.
-- =====================================================
-- Used by the views below, not granted to anyone
CREATE VIEW v_order_tax AS
SELECT o.id AS order_id, COALESCE(SUM(t.tax_amount) FILTER (WHERE t.tax_class IS NOT NULL), 0) AS goods,
       COALESCE(SUM(t.tax_amount) FILTER (WHERE t.tax_class IS NULL), 0) AS shipping
FROM orders o LEFT JOIN order_tax_lines t ON t.order_id = o.id GROUP BY o.id;

CREATE VIEW v_revenue_daily AS
SELECT biz_date(created_at) AS day, COUNT(*) AS orders, COUNT(DISTINCT user_id) AS customers,
       ROUND(SUM(subtotal * fx_rate), 2) AS gross_sales,
       ROUND(SUM(discount * fx_rate), 2) AS discounts,
       ROUND(SUM((subtotal - discount - t.goods) * fx_rate), 2) AS net_sales,
       ROUND(SUM((shipping_fee - t.shipping) * fx_rate), 2) AS shipping_charged,
       ROUND(SUM(tax * fx_rate), 2) AS tax_charged,
       ROUND(AVG(total * fx_rate), 2) AS average_order_value
FROM orders JOIN v_order_tax t ON t.order_id = orders.id
WHERE status NOT IN ('pending', 'cancelled') AND (SELECT can_view('admin', 'finance'))
GROUP BY 1;

-- One row per order line after returns; the other sales views build on it
CREATE VIEW v_sales_lines AS
SELECT o.id AS order_id, biz_date(o.created_at) AS day, o.user_id, o.utm_source,
       i.variant_id, i.sku, i.product_name, v.product_id, p.category_id,
       i.qty AS units_sold, c.returned AS units_returned,
       ROUND((i.line_total * (1 - COALESCE(o.discount / NULLIF(o.subtotal, 0), 0)) - COALESCE(x.tax, 0)) * o.fx_rate * (i.qty - c.returned) / i.qty, 2) AS net_sales,
       c.cost
FROM orders o
JOIN order_items i ON i.order_id = o.id
JOIN product_variants v ON v.id = i.variant_id
JOIN products p ON p.id = v.product_id
CROSS JOIN LATERAL (
    SELECT COALESCE(SUM(m.delta) FILTER (WHERE m.reason = 'return'), 0) AS returned, -SUM(m.total_cost) AS cost
    FROM stock_movements m
    WHERE m.order_id = o.id AND m.variant_id = i.variant_id AND m.reason IN ('sale', 'return')
) c
CROSS JOIN LATERAL (                                     -- the line's share of its class's tax
    SELECT i.line_total * (SELECT SUM(tax_amount) FROM order_tax_lines WHERE order_id = o.id AND tax_class = i.tax_class)
           / NULLIF((SELECT SUM(line_total) FROM order_items WHERE order_id = o.id AND tax_class = i.tax_class), 0) AS tax
) x
WHERE o.status NOT IN ('pending', 'cancelled') AND (SELECT can_view('admin', 'finance'));

CREATE VIEW v_revenue_by_product AS
SELECT s.product_id, p.name, s.variant_id, s.sku, SUM(s.units_sold) AS units_sold, SUM(s.units_returned) AS units_returned,
       SUM(s.net_sales) AS net_sales, SUM(s.cost) AS cost, SUM(s.net_sales - s.cost) AS gross_profit,
       ROUND(100 * SUM(s.net_sales - s.cost) / NULLIF(SUM(s.net_sales), 0), 1) AS margin_pct,
       ROUND(100.0 * SUM(s.units_returned) / SUM(s.units_sold), 1) AS return_rate_pct
FROM v_sales_lines s JOIN products p ON p.id = s.product_id
GROUP BY s.product_id, p.name, s.variant_id, s.sku;

CREATE VIEW v_revenue_by_category AS
SELECT s.category_id, c.name, SUM(s.units_sold - s.units_returned) AS units, SUM(s.net_sales) AS net_sales,
       SUM(s.net_sales - s.cost) AS gross_profit,
       ROUND(100 * SUM(s.net_sales - s.cost) / NULLIF(SUM(s.net_sales), 0), 1) AS margin_pct
FROM v_sales_lines s LEFT JOIN categories c ON c.id = s.category_id
GROUP BY s.category_id, c.name;

CREATE VIEW v_revenue_by_channel AS
SELECT DATE_TRUNC('month', day)::DATE AS month, COALESCE(utm_source, 'direct') AS channel,
       COUNT(DISTINCT order_id) AS orders, SUM(net_sales) AS net_sales, SUM(net_sales - cost) AS gross_profit
FROM v_sales_lines GROUP BY 1, 2;

-- Used by the views below, not granted to anyone. How much of each order's sale was undone,
-- without tax, in base currency. Delivered: as booked. Before that: refunds, but not of money
-- paid in excess; and for a returned order also whatever was never paid.
CREATE VIEW v_order_undone AS
SELECT o.id AS order_id,
       CASE WHEN o.delivered_at IS NOT NULL THEN COALESCE((
                SELECT SUM(l.debit - l.credit) FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
                WHERE e.order_id = o.id AND l.account_code = '4030'), 0)
            ELSE COALESCE(ROUND(CASE WHEN o.status = 'returned' THEN GREATEST(o.total - m.captured + m.refunded, 0)
                     ELSE LEAST(m.refunded, GREATEST(o.total - m.captured + m.refunded, 0)) END
                 * (1 - o.tax / NULLIF(o.total, 0)) * o.fx_rate, 2), 0) END AS amount
FROM orders o
CROSS JOIN LATERAL (
    SELECT COALESCE(SUM(p.amount), 0) AS captured, COALESCE(SUM(r.amount), 0) AS refunded
    FROM payments p
    LEFT JOIN LATERAL (SELECT SUM(amount) AS amount FROM refunds WHERE payment_id = p.id AND status = 'succeeded') r ON TRUE
    WHERE p.order_id = o.id AND p.status = 'captured'
) m;

-- Used by the views below, not granted to anyone. Return fees kept, without tax, as booked.
CREATE VIEW v_order_return_fees AS
SELECT o.id AS order_id, COALESCE((
           SELECT SUM(l.credit - l.debit) FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
           WHERE e.order_id = o.id AND e.source_table = 'refunds' AND e.event = 'return_fee' AND l.account_code = '4020'), 0) AS amount
FROM orders o;

-- What each order really earned. refunded includes what a returned order never paid. courier_cost comes from shipments.cost.
CREATE VIEW v_order_profit AS
SELECT x.*, x.net_sales + x.shipping_charged + x.return_fees - x.refunded - x.cost_of_goods - x.gateway_fees - x.courier_cost AS contribution
FROM (
    SELECT o.id AS order_id, o.order_no, biz_date(o.created_at) AS day, o.status,
           ROUND((o.subtotal - o.discount - t.goods) * o.fx_rate, 2) AS net_sales,
           ROUND((o.shipping_fee - t.shipping) * o.fx_rate, 2) AS shipping_charged,
           rf.amount AS return_fees,
           r.amount AS refunded,   -- without tax, before the return fee was taken off
           COALESCE(c.cost, 0) AS cost_of_goods,
           ROUND(COALESCE(f.fees, 0) * o.fx_rate, 2) AS gateway_fees,
           COALESCE(s.cost, 0) AS courier_cost
    FROM orders o
    JOIN v_order_tax t ON t.order_id = o.id
    JOIN v_order_undone r ON r.order_id = o.id
    JOIN v_order_return_fees rf ON rf.order_id = o.id
    LEFT JOIN LATERAL (SELECT SUM(gateway_fee) AS fees FROM payments WHERE order_id = o.id AND status = 'captured') f ON TRUE
    LEFT JOIN LATERAL (SELECT -SUM(total_cost) AS cost FROM stock_movements
                       WHERE order_id = o.id AND reason IN ('sale', 'cancellation', 'return')) c ON TRUE
    LEFT JOIN LATERAL (SELECT SUM(cost) AS cost FROM shipments WHERE order_id = o.id) s ON TRUE
    WHERE o.status NOT IN ('pending', 'cancelled') AND (SELECT can_view('admin', 'finance'))
) x;

CREATE VIEW v_shipping_margin AS
SELECT DATE_TRUNC('month', day)::DATE AS month, SUM(shipping_charged) AS charged, SUM(courier_cost) AS cost,
       SUM(shipping_charged - courier_cost) AS margin
FROM v_order_profit GROUP BY 1;

CREATE VIEW v_inventory_value AS
SELECT v.id AS variant_id, v.sku, p.name, v.qty_on_hand,
       ROUND(v.inventory_value / NULLIF(v.qty_on_hand, 0), 4) AS average_cost,
       v.inventory_value AS cost_value,
       v.qty_on_hand * current_price(v) AS retail_value            -- with tax
FROM product_variants v JOIN products p ON p.id = v.product_id
WHERE (SELECT can_view('admin', 'finance'));

-- Last 365 days. turnover = cost of units sold / average stock value.
CREATE VIEW v_inventory_turnover AS
SELECT x.variant_id, x.sku, x.units_sold, x.cost_sold, ROUND((x.value_now + x.value_then) / 2, 2) AS average_value,
       ROUND(x.cost_sold / NULLIF((x.value_now + x.value_then) / 2, 0), 2) AS turnover,
       ROUND(365 * (x.value_now + x.value_then) / 2 / NULLIF(x.cost_sold, 0), 0) AS days_of_stock
FROM (
    SELECT v.id AS variant_id, v.sku, v.inventory_value AS value_now,
           v.inventory_value - COALESCE(SUM(m.total_cost), 0) AS value_then,
           COALESCE(-SUM(m.delta) FILTER (WHERE m.reason IN ('sale', 'cancellation', 'return')), 0) AS units_sold,
           COALESCE(-SUM(m.total_cost) FILTER (WHERE m.reason IN ('sale', 'cancellation', 'return')), 0) AS cost_sold
    FROM product_variants v
    LEFT JOIN stock_movements m ON m.variant_id = v.id AND m.created_at > CURRENT_TIMESTAMP - INTERVAL '365 days'
    WHERE (SELECT can_view('admin', 'finance'))
    GROUP BY v.id
) x;

-- In stock, but nothing sold for 90 days. last_sold_at is NULL if it never sold.
CREATE VIEW v_dead_stock AS
SELECT v.id AS variant_id, v.sku, p.name, v.qty_on_hand, v.inventory_value AS cost_value, s.last_sold_at
FROM product_variants v
JOIN products p ON p.id = v.product_id
LEFT JOIN LATERAL (SELECT MAX(created_at) AS last_sold_at FROM stock_movements
                   WHERE variant_id = v.id AND reason = 'sale') s ON TRUE
WHERE v.qty_on_hand > 0 AND v.created_at < CURRENT_TIMESTAMP - INTERVAL '90 days'
  AND (s.last_sold_at IS NULL OR s.last_sold_at < CURRENT_TIMESTAMP - INTERVAL '90 days')
  AND (SELECT can_view('admin', 'finance'));

-- sold_out_count = how often stock hit zero in the last 90 days
CREATE VIEW v_reorder_alerts AS
SELECT v.id AS variant_id, v.sku, p.name, v.qty_on_hand, v.reorder_level,
       COALESCE(po.on_order, 0) AS on_order, COALESCE(m.sold, 0) AS sold_30_days, COALESCE(z.n, 0) AS sold_out_count
FROM product_variants v
JOIN products p ON p.id = v.product_id
LEFT JOIN LATERAL (SELECT SUM(i.qty - i.received_qty) AS on_order FROM purchase_order_items i
                   JOIN purchase_orders o ON o.id = i.po_id
                   WHERE i.variant_id = v.id AND o.status IN ('ordered', 'partially_received')) po ON TRUE
LEFT JOIN LATERAL (SELECT -SUM(delta) AS sold FROM stock_movements
                   WHERE variant_id = v.id AND reason IN ('sale', 'cancellation')
                     AND created_at > CURRENT_TIMESTAMP - INTERVAL '30 days') m ON TRUE
LEFT JOIN LATERAL (SELECT COUNT(*) AS n FROM (
                       SELECT created_at, delta, SUM(delta) OVER (ORDER BY id) AS balance
                       FROM stock_movements WHERE variant_id = v.id) b
                   WHERE b.balance = 0 AND b.delta < 0 AND b.created_at > CURRENT_TIMESTAMP - INTERVAL '90 days') z ON TRUE
WHERE v.status = 1 AND v.qty_on_hand <= v.reorder_level
  AND (SELECT can_view('admin', 'finance', 'content', 'support'));

-- Lifetime value and RFM score per customer (5 = best). Heavy, so stored:
-- refresh_reports() renews it every night.
CREATE MATERIALIZED VIEW mv_customer_value AS
WITH s AS (
    SELECT o.user_id, COUNT(*) AS orders, MIN(o.created_at) AS first_order_at, MAX(o.created_at) AS last_order_at,
           ROUND(SUM((o.total - o.tax) * o.fx_rate - r.amount + rf.amount), 2) AS lifetime_revenue,
           ROUND(SUM((o.total - o.tax) * o.fx_rate - r.amount + rf.amount - COALESCE(c.cost, 0)), 2) AS lifetime_profit
    FROM orders o
    JOIN v_order_undone r ON r.order_id = o.id
    JOIN v_order_return_fees rf ON rf.order_id = o.id
    LEFT JOIN (SELECT order_id, -SUM(total_cost) AS cost FROM stock_movements
               WHERE reason IN ('sale', 'cancellation', 'return') GROUP BY order_id) c ON c.order_id = o.id
    WHERE o.status NOT IN ('pending', 'cancelled')
    GROUP BY o.user_id
)
SELECT s.*, NTILE(5) OVER (ORDER BY last_order_at) AS recency, NTILE(5) OVER (ORDER BY orders) AS frequency,
       NTILE(5) OVER (ORDER BY lifetime_revenue) AS monetary
FROM s;

CREATE UNIQUE INDEX uq_mv_customer_value ON mv_customer_value(user_id);

-- Revenue after refunds and without tax; profit after cost of goods
CREATE VIEW v_customer_value AS
SELECT m.*, m.last_order_at < CURRENT_TIMESTAMP - INTERVAL '180 days' AS churned,
       CASE WHEN m.recency >= 4 AND m.frequency >= 4 THEN 'champion'
            WHEN m.recency >= 4 THEN 'recent'
            WHEN m.frequency >= 4 THEN 'at_risk'
            WHEN m.recency = 1 THEN 'lost'
            ELSE 'average' END AS segment
FROM mv_customer_value m
WHERE (SELECT can_view('admin', 'finance'));

CREATE VIEW v_repeat_rate AS
SELECT COUNT(*) AS customers, COUNT(*) FILTER (WHERE orders > 1) AS repeat_customers,
       ROUND(100.0 * COUNT(*) FILTER (WHERE orders > 1) / NULLIF(COUNT(*), 0), 1) AS repeat_rate_pct,
       ROUND(100.0 * COUNT(*) FILTER (WHERE churned) / NULLIF(COUNT(*), 0), 1) AS churn_rate_pct,
       ROUND(AVG(lifetime_revenue), 2) AS average_lifetime_revenue
FROM v_customer_value;

-- Of the customers who joined in a month, how many ordered N months later
CREATE VIEW v_cohort_retention AS
WITH u AS (
    SELECT user_id, DATE_TRUNC('month', biz_date(created_at))::DATE AS cohort
    FROM users WHERE role = 'customer' AND (SELECT can_view('admin', 'finance'))
), sizes AS (SELECT cohort, COUNT(*) AS size FROM u GROUP BY cohort)
SELECT u.cohort, s.size AS cohort_size,
       ((EXTRACT(YEAR FROM biz_date(o.created_at)) - EXTRACT(YEAR FROM u.cohort)) * 12
        + EXTRACT(MONTH FROM biz_date(o.created_at)) - EXTRACT(MONTH FROM u.cohort))::INTEGER AS months_later,
       COUNT(DISTINCT u.user_id) AS active_customers,
       ROUND(100.0 * COUNT(DISTINCT u.user_id) / s.size, 1) AS retention_pct
FROM u JOIN sizes s ON s.cohort = u.cohort
JOIN orders o ON o.user_id = u.user_id AND o.status NOT IN ('pending', 'cancelled')
GROUP BY u.cohort, s.size, 3;

-- Marketing spend (expenses.channel) against customers whose first order fell in the month
CREATE VIEW v_acquisition_cost AS
WITH won AS (
    SELECT DATE_TRUNC('month', biz_date(f.first_at))::DATE AS month, COALESCE(u.first_utm_source, 'direct') AS channel, COUNT(*) AS n
    FROM (SELECT user_id, MIN(created_at) AS first_at FROM orders
          WHERE status NOT IN ('pending', 'cancelled') GROUP BY user_id) f
    JOIN users u ON u.user_id = f.user_id GROUP BY 1, 2
), spent AS (
    SELECT DATE_TRUNC('month', x.incurred_on)::DATE AS month, COALESCE(x.channel, 'unassigned') AS channel,
           ROUND(SUM((x.amount - x.recoverable_tax) * x.fx_rate), 2) AS spend
    FROM expenses x JOIN expense_categories c ON c.id = x.category_id
    WHERE c.account_code = '6020' AND x.voided_at IS NULL GROUP BY 1, 2
)
SELECT month, channel, COALESCE(won.n, 0) AS new_customers, COALESCE(spent.spend, 0) AS marketing_spend,
       ROUND(spent.spend / won.n, 2) AS cost_per_customer
FROM won FULL JOIN spent USING (month, channel)
WHERE (SELECT can_view('admin', 'finance'));

CREATE VIEW v_discount_effectiveness AS
SELECT d.id AS discount_code_id, d.code, COUNT(o.id) AS orders, COALESCE(ROUND(SUM(r.amount * o.fx_rate), 2), 0) AS discount_given,
       COALESCE(ROUND(SUM((o.subtotal - o.discount - t.goods) * o.fx_rate), 2), 0) AS net_sales,
       ROUND(AVG(o.total * o.fx_rate), 2) AS average_order_value,
       ROUND(100 * SUM(r.amount * o.fx_rate) / NULLIF(SUM(o.subtotal * o.fx_rate), 0), 1) AS discount_pct,
       COUNT(o.id) FILTER (WHERE NOT EXISTS (
           SELECT 1 FROM orders e WHERE e.user_id = o.user_id AND e.created_at < o.created_at
             AND e.status NOT IN ('pending', 'cancelled'))) AS first_orders
FROM discount_codes d
LEFT JOIN discount_redemptions r ON r.discount_code_id = d.id
LEFT JOIN orders o ON o.id = r.order_id AND o.status NOT IN ('pending', 'cancelled')
LEFT JOIN v_order_tax t ON t.order_id = o.id
WHERE (SELECT can_view('admin', 'finance', 'content'))
GROUP BY d.id;

-- Orders by day placed, and how far they ever got (not just where they are now)
CREATE VIEW v_conversion_funnel AS
SELECT biz_date(o.created_at) AS day, COUNT(*) AS placed,
       COUNT(*) FILTER (WHERE h.confirmed) AS confirmed,
       COUNT(*) FILTER (WHERE h.shipped) AS shipped,
       COUNT(*) FILTER (WHERE h.delivered) AS delivered,
       COUNT(*) FILTER (WHERE o.status = 'cancelled') AS cancelled,
       COUNT(*) FILTER (WHERE o.status = 'returned') AS returned,
       ROUND(100.0 * COUNT(*) FILTER (WHERE h.confirmed) / COUNT(*), 1) AS confirmed_pct
FROM orders o
CROSS JOIN LATERAL (
    SELECT BOOL_OR(new_status = 'confirmed') AS confirmed, BOOL_OR(new_status = 'shipped') AS shipped,
           BOOL_OR(new_status = 'delivered') AS delivered
    FROM order_status_history WHERE order_id = o.id
) h
WHERE (SELECT can_view('admin', 'finance'))
GROUP BY 1;

-- Checkout empties the cart, so anything left for a day was not bought
CREATE VIEW v_abandoned_carts AS
SELECT c.id AS cart_id, c.user_id, MAX(i.added_at) AS last_added_at, SUM(i.qty) AS units,
       SUM(i.qty * current_price(v)) AS value
FROM carts c JOIN cart_items i ON i.cart_id = c.id JOIN product_variants v ON v.id = i.variant_id
WHERE (SELECT can_view('admin', 'finance'))
GROUP BY c.id HAVING MAX(i.added_at) < CURRENT_TIMESTAMP - INTERVAL '1 day';

CREATE VIEW v_fulfillment_time AS
SELECT o.id AS order_id, o.order_no, o.created_at, s.first_shipped_at, o.delivered_at,
       ROUND((EXTRACT(EPOCH FROM s.first_shipped_at - o.created_at) / 3600)::NUMERIC, 1) AS hours_to_ship,
       ROUND((EXTRACT(EPOCH FROM o.delivered_at - s.first_shipped_at) / 3600)::NUMERIC, 1) AS hours_in_transit
FROM orders o
JOIN (SELECT order_id, MIN(shipped_at) AS first_shipped_at FROM shipments GROUP BY order_id) s ON s.order_id = o.id
WHERE s.first_shipped_at IS NOT NULL AND (SELECT can_view('admin', 'finance', 'support'));

CREATE VIEW v_monthly_rates AS
SELECT x.*, ROUND(100.0 * x.cancelled / x.orders, 1) AS cancellation_pct,
       ROUND(100.0 * x.with_return / NULLIF(x.delivered, 0), 1) AS return_pct,
       ROUND(100.0 * x.with_refund / NULLIF(x.paid, 0), 1) AS refund_pct,
       ROUND(100.0 * x.payments_ok / NULLIF(x.payments_ok + x.payments_failed, 0), 1) AS payment_success_pct
FROM (
    SELECT DATE_TRUNC('month', biz_date(o.created_at))::DATE AS month, COUNT(*) AS orders,
           COUNT(*) FILTER (WHERE o.status = 'cancelled') AS cancelled,
           COUNT(*) FILTER (WHERE o.delivered_at IS NOT NULL) AS delivered,
           COUNT(*) FILTER (WHERE o.delivered_at IS NOT NULL AND EXISTS (
               SELECT 1 FROM stock_movements m WHERE m.order_id = o.id AND m.reason = 'return')) AS with_return,
           COUNT(*) FILTER (WHERE p.ok > 0) AS paid,
           COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM refunds r JOIN payments q ON q.id = r.payment_id
                                          WHERE q.order_id = o.id AND r.status = 'succeeded')) AS with_refund,
           COALESCE(SUM(p.ok), 0) AS payments_ok, COALESCE(SUM(p.failed), 0) AS payments_failed
    FROM orders o
    LEFT JOIN (SELECT order_id, COUNT(*) FILTER (WHERE status = 'captured') AS ok,
                      COUNT(*) FILTER (WHERE status = 'failed') AS failed FROM payments GROUP BY order_id) p ON p.order_id = o.id
    WHERE (SELECT can_view('admin', 'finance'))
    GROUP BY 1
) x;

-- Tickets past their target. resolve_due / first_response_due come from sla_policies.
CREATE VIEW v_sla_breaches AS
SELECT id, ticket_no, priority, status, assigned_to, created_at,
       first_response_at IS NULL AND first_response_due < CURRENT_TIMESTAMP AS response_late,
       resolve_due < CURRENT_TIMESTAMP AS resolution_late, escalated_at
FROM queries
WHERE status IN ('open', 'in_progress') AND (SELECT can_view('admin', 'support'))
  AND ((first_response_at IS NULL AND first_response_due < CURRENT_TIMESTAMP) OR resolve_due < CURRENT_TIMESTAMP);

CREATE FUNCTION refresh_reports() RETURNS VOID AS $$
BEGIN
    REFRESH MATERIALIZED VIEW CONCURRENTLY mv_customer_value;
END;
$$ LANGUAGE plpgsql;

-- =====================================================
-- 21. Maintenance
-- =====================================================
-- Use instead of DELETE FROM users. Orders and invoices keep their address
-- copies because tax law usually requires it.
-- Also kept on purpose, pointing at the now nameless user row:
--   * discount_redemptions, order_status_history, query_status_history, stock_movements,
--     audit_log: append-only. audit_row() hides personal data; do the same if the app writes there.
--     audit_log.ip_address and user_agent do stay: they are the evidence.
--   * reviews, returns, queries, query_replies, query_media: the text and files stay. If a
--     customer typed personal details into them, an admin has to remove those.
-- error_logs are left to purge_old_data() (90 days).
CREATE FUNCTION anonymise_user(p_user_id INTEGER) RETURNS VOID AS $$
DECLARE
    v_email TEXT;
    v_hold BOOLEAN;
BEGIN
    SELECT email, legal_hold INTO v_email, v_hold FROM users WHERE user_id = p_user_id FOR UPDATE;
    IF v_hold THEN
        RAISE EXCEPTION 'user % is under legal hold', p_user_id;
    END IF;
    UPDATE users
    SET first_name = 'Deleted', last_name = 'User',
        email = 'deleted-' || user_id || '@invalid', ph_no = NULL,
        status = 0, email_verified = FALSE, anonymised_at = CURRENT_TIMESTAMP,
        first_referrer = NULL, first_landing_page = NULL
    WHERE user_id = p_user_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'user % does not exist', p_user_id;
    END IF;
    DELETE FROM auth WHERE user_id = p_user_id;
    DELETE FROM sessions WHERE user_id = p_user_id;
    DELETE FROM otp_codes WHERE user_id = p_user_id;
    DELETE FROM addresses WHERE user_id = p_user_id;
    DELETE FROM carts WHERE user_id = p_user_id;
    DELETE FROM user_totp WHERE user_id = p_user_id;
    DELETE FROM wishlists WHERE user_id = p_user_id;
    UPDATE orders SET ip_address = NULL, user_agent = NULL
    WHERE user_id = p_user_id AND (ip_address IS NOT NULL OR user_agent IS NOT NULL);
    DELETE FROM notifications WHERE recipient_id = p_user_id;
    -- By address too: some emails are logged without a user_id
    DELETE FROM email_logs
    WHERE user_id = p_user_id OR LOWER(recipient_email) = LOWER(v_email);
END;
$$ LANGUAGE plpgsql;

-- One partition per month (UTC) for the tables that never stop growing, plus a default
-- one so that a missed run loses nothing. Rows in the default partition block creating
-- the month they belong to; that raises a warning: move them by hand.
CREATE FUNCTION create_monthly_partitions(p_months_ahead INTEGER DEFAULT 3) RETURNS VOID AS $$
DECLARE
    t TEXT;
    v_from TIMESTAMP;
    v_name TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY['stock_movements', 'email_logs', 'error_logs', 'audit_log'] LOOP
        IF to_regclass(t || '_default') IS NULL THEN
            EXECUTE format('CREATE TABLE %I PARTITION OF %I DEFAULT', t || '_default', t);
        END IF;
        FOR i IN 0..p_months_ahead LOOP
            v_from := DATE_TRUNC('month', CURRENT_TIMESTAMP AT TIME ZONE 'UTC') + make_interval(months => i);
            v_name := t || '_p' || to_char(v_from, 'YYYYMM');
            IF to_regclass(v_name) IS NULL THEN
                BEGIN
                    EXECUTE format('CREATE TABLE %I PARTITION OF %I FOR VALUES FROM (%L) TO (%L)', v_name, t,
                                   v_from || '+00', (v_from + INTERVAL '1 month') || '+00');
                EXCEPTION WHEN check_violation THEN
                    RAISE WARNING 'could not create %: its rows are already in %_default', v_name, t;
                END;
            END IF;
        END LOOP;
    END LOOP;
END;
$$ LANGUAGE plpgsql;

SELECT create_monthly_partitions();

-- Adjust the periods to your own retention policy. audit_log and stock_movements are
-- kept; to archive them, dump and detach old partitions (stock_movements only once its
-- orders can no longer be returned: costs are looked up there).
CREATE FUNCTION purge_old_data() RETURNS VOID AS $$
DECLARE
    r RECORD;
BEGIN
    PERFORM create_monthly_partitions();
    DELETE FROM otp_codes WHERE valid_until < CURRENT_TIMESTAMP - INTERVAL '1 day';
    DELETE FROM sessions WHERE expires_at < CURRENT_TIMESTAMP - INTERVAL '30 days';
    DELETE FROM carts c WHERE user_id IS NULL AND created_at < CURRENT_TIMESTAMP - INTERVAL '30 days'
        AND NOT EXISTS (SELECT 1 FROM cart_items WHERE cart_id = c.id AND added_at >= CURRENT_TIMESTAMP - INTERVAL '30 days');
    DELETE FROM notifications WHERE created_at < CURRENT_TIMESTAMP - INTERVAL '180 days';
    DELETE FROM email_keys WHERE created_at < CURRENT_TIMESTAMP - INTERVAL '1 year';
    -- Whole months are dropped, which is instant; the DELETEs catch the rest
    FOR r IN SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
             WHERE (i.inhparent = 'error_logs'::REGCLASS AND c.relname ~ '_p[0-9]{6}$'
                    AND to_date(RIGHT(c.relname, 6), 'YYYYMM') + INTERVAL '1 month' < CURRENT_TIMESTAMP - INTERVAL '91 days')
                OR (i.inhparent = 'email_logs'::REGCLASS AND c.relname ~ '_p[0-9]{6}$'
                    AND to_date(RIGHT(c.relname, 6), 'YYYYMM') + INTERVAL '1 month' < CURRENT_TIMESTAMP - INTERVAL '367 days') LOOP
        EXECUTE format('DROP TABLE %I', r.relname);
    END LOOP;
    DELETE FROM error_logs WHERE occurred_at < CURRENT_TIMESTAMP - INTERVAL '90 days';
    DELETE FROM email_logs WHERE created_at < CURRENT_TIMESTAMP - INTERVAL '1 year';
    -- Expired gift cards become income. The lock rereads a balance that is just being spent.
    INSERT INTO gift_card_transactions (gift_card_id, kind, amount)
    SELECT id, 'expire', -balance FROM gift_cards WHERE expires_at < CURRENT_TIMESTAMP AND balance > 0
    FOR NO KEY UPDATE;
END;
$$ LANGUAGE plpgsql;

-- =====================================================
-- 22. CSV / Excel export
--     \copy (SELECT * FROM v_inventory_export) TO 'inventory.csv' WITH CSV HEADER
-- =====================================================
CREATE VIEW v_inventory_export AS
SELECT
    v.sku AS "SKU",
    p.name AS "Item Name",
    v.name AS "Variant",
    c.name AS "Category",
    v.qty_on_hand AS "Quantity",
    v.reorder_level AS "Reorder Level",
    v.unit_price AS "Unit Price",
    v.sale_price AS "Sale Price",
    CASE WHEN v.status = 1 AND p.status = 1
          AND (p.category_id IS NULL OR p.category_id IN (SELECT id FROM v_visible_categories))
         THEN 'Active' ELSE 'Inactive' END AS "Status",
    to_char(v.updated_at, 'YYYY-MM-DD HH24:MI') AS "Last Updated"
FROM product_variants v
JOIN products p ON p.id = v.product_id
LEFT JOIN categories c ON c.id = p.category_id
WHERE v.deleted_at IS NULL AND (SELECT can_view('admin', 'support', 'finance', 'content'))
ORDER BY p.name, v.name;

-- =====================================================
-- 23. Seed data
-- =====================================================
INSERT INTO templates (name, subject, body) VALUES
    ('otp', 'Your verification code', 'Your code is {{otp}}. It expires in {{minutes}} minutes.'),
    ('order_confirmation', 'Order {{order_no}} confirmed', 'Thanks {{first_name}}, your total is {{total}}.'),
    ('complaint_received', 'We received your ticket {{ticket_no}}', 'We will get back to you shortly.');

-- =====================================================
-- 24. Who may do what. Keep this section last: it covers everything created above.
--     Adding a table later? Enable RLS on it, add its policy, grant what is needed.
--     Without that nobody but the owner can touch it.
-- =====================================================
-- Trigger and API functions run as the schema owner, so a customer's INSERT can still
-- move stock and post to the books although the customer has no rights on those tables.
DO $$
DECLARE f REGPROCEDURE;
BEGIN
    FOR f IN SELECT p.oid::REGPROCEDURE FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
             WHERE p.pronamespace = current_schema()::REGNAMESPACE AND p.prokind = 'f'
               AND (l.lanname = 'plpgsql' OR p.proname IN ('preview_discount_code', 'customer_credit')) LOOP
        EXECUTE format('ALTER FUNCTION %s SECURITY DEFINER SET search_path = %I, pg_temp', f, current_schema());
    END LOOP;
    EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA %I FROM PUBLIC', current_schema());
    FOR f IN SELECT p.oid::REGPROCEDURE FROM pg_proc p
             WHERE p.pronamespace = current_schema()::REGNAMESPACE
               AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e') LOOP   -- not the extension's
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', f);
    END LOOP;
    -- Functions added later by this owner too; PostgreSQL lets everybody run them by default
    ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON ROUTINES FROM PUBLIC;
    EXECUTE format('REVOKE CREATE ON SCHEMA %I FROM PUBLIC', current_schema());
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO shop_customer, shop_staff, shop_service', current_schema());
END $$;

-- Row level security on every table. The service pool sees all rows.
DO $$
DECLARE t TEXT;
BEGIN
    FOR t IN SELECT c.relname FROM pg_class c
             WHERE c.relnamespace = current_schema()::REGNAMESPACE AND c.relkind IN ('r', 'p') AND NOT c.relispartition LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('CREATE POLICY service_all ON %I TO shop_service USING (true) WITH CHECK (true)', t);
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO shop_service', t);
    END LOOP;
END $$;

-- Written by triggers and functions only, whoever is connected
REVOKE INSERT, UPDATE, DELETE ON journal_entries, journal_lines, invoice_counters, discount_redemptions,
    refund_tax_lines, return_fee_tax_lines, gift_card_transactions, order_status_history, payment_status_history, query_status_history, email_keys, audit_log FROM shop_service;

GRANT USAGE ON SEQUENCE order_no_seq, ticket_no_seq, po_no_seq, rma_no_seq TO shop_service;

-- Admin panel: table | roles that may read | roles that may write. '' = no one.
-- 'admin' is always included. Not listed (auth, sessions, otp_codes, user_totp) = no access.
DO $$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT x.t, ARRAY['admin'] || string_to_array(x.reads, ' ') AS reads,
                    CASE WHEN x.writes <> '-' THEN ARRAY['admin'] || string_to_array(x.writes, ' ') END AS writes
             FROM (VALUES
        ('users', 'support finance', ''), ('addresses', 'support', 'support'),
        ('categories', 'support finance content', 'content'), ('products', 'support finance content', 'content'),
        ('product_variants', 'support finance content', 'content'), ('product_images', 'support finance content', 'content'),
        ('related_products', 'support finance content', 'content'), ('templates', 'support content', 'content'),
        ('discount_codes', 'support finance content', 'content'), ('discount_code_targets', 'support finance content', 'content'),
        ('discount_redemptions', 'support finance', '-'),
        ('shipping_methods', 'support finance content', 'finance'), ('shipping_rates', 'support finance content', 'finance'),
        ('tax_rates', 'support finance', 'finance'), ('currency_rates', 'support finance', 'finance'),
        ('company_settings', 'support finance content', ''),
        ('orders', 'support finance', 'support'), ('order_items', 'support finance', 'support'),
        ('order_tax_lines', 'support finance', '-'), ('order_status_history', 'support finance', '-'),
        ('payment_status_history', 'support finance', '-'),
        ('payment_providers', 'support finance', 'finance'),
        ('payments', 'support finance', 'finance'), ('refunds', 'support finance', 'finance'),
        ('shipments', 'support finance', 'support'), ('invoices', 'support finance', 'support finance'),
        ('returns', 'support finance', 'support finance'), ('return_items', 'support finance', 'support'),
        ('return_refunds', 'support finance', 'support finance'), ('refund_tax_lines', 'support finance', '-'),
        ('return_fee_tax_lines', 'support finance', '-'),
        ('stock_movements', 'support finance content', 'finance'),
        ('suppliers', 'finance', 'finance'), ('purchase_orders', 'finance', 'finance'),
        ('purchase_order_items', 'finance', 'finance'), ('supplier_payments', 'finance', 'finance'),
        ('gift_cards', 'support finance', '-'), ('gift_card_transactions', 'support finance', '-'),
        ('expense_categories', 'finance', 'finance'), ('expenses', 'finance', 'finance'),
        ('tax_remittances', 'finance', 'finance'), ('accounts', 'finance', 'finance'),
        ('accounting_periods', 'finance', 'finance'), ('journal_entries', 'finance', '-'), ('journal_lines', 'finance', '-'),
        ('reviews', 'support content', 'support content'), ('review_media', 'support content', 'support content'),
        ('queries', 'support', 'support'), ('query_replies', 'support', 'support'), ('query_media', 'support', 'support'),
        ('query_status_history', 'support', '-'), ('sla_policies', 'support', ''), ('email_logs', 'support', '-'),
        ('error_logs', '', ''), ('audit_log', '', '-')
    ) AS x(t, reads, writes) LOOP
        EXECUTE format('GRANT SELECT ON %I TO shop_staff', r.t);
        EXECUTE format('CREATE POLICY staff_read ON %I FOR SELECT TO shop_staff USING ((SELECT has_role(VARIADIC %L::TEXT[])))', r.t, r.reads);
        IF r.writes IS NOT NULL THEN
            EXECUTE format('GRANT INSERT, UPDATE, DELETE ON %I TO shop_staff', r.t);
            EXECUTE format('CREATE POLICY staff_write ON %I TO shop_staff USING ((SELECT has_role(VARIADIC %L::TEXT[]))) WITH CHECK ((SELECT has_role(VARIADIC %L::TEXT[])))', r.t, r.writes, r.writes);
        END IF;
    END LOOP;
END $$;

-- A queued mail's payload can hold an OTP: not for the admin panel
REVOKE SELECT ON email_logs FROM shop_staff;
GRANT SELECT (id, template_id, user_id, entity_type, entity_id, recipient_email, subject, status, attempts,
    error_message, send_after, sent_at, created_at) ON email_logs TO shop_staff;

-- Staff only see their own notifications
CREATE POLICY staff_own_notifications ON notifications TO shop_staff
    USING (recipient_id = (SELECT current_app_user())) WITH CHECK (recipient_id = (SELECT current_app_user()));
GRANT SELECT, UPDATE (read_at) ON notifications TO shop_staff;

-- Storefront: the catalogue. Cost columns are not granted, so SELECT * fails; name the columns.
-- Same rule as checkout. The other tables follow products, whose policy applies inside them.
CREATE POLICY customer_read ON categories FOR SELECT TO shop_customer USING (id IN (SELECT id FROM v_visible_categories));
CREATE POLICY customer_read ON products FOR SELECT TO shop_customer USING (
    status = 1 AND (category_id IS NULL OR category_id IN (SELECT id FROM v_visible_categories)));
CREATE POLICY customer_read ON product_variants FOR SELECT TO shop_customer USING (
    status = 1 AND product_id IN (SELECT id FROM products));
CREATE POLICY customer_read ON product_images FOR SELECT TO shop_customer USING (product_id IN (SELECT id FROM products));
CREATE POLICY customer_read ON related_products FOR SELECT TO shop_customer USING (
    product_id IN (SELECT id FROM products) AND related_id IN (SELECT id FROM products));
CREATE POLICY customer_read ON company_settings FOR SELECT TO shop_customer USING (true);
GRANT SELECT ON categories, products, product_images, related_products, company_settings,
    v_visible_categories, v_variant_prices, v_product_rating, v_public_reviews, v_order_summary TO shop_customer;
GRANT SELECT (id, product_id, sku, name, attributes, qty_on_hand, unit_price, sale_price, sale_starts_at,
    sale_ends_at, weight_grams, status) ON product_variants TO shop_customer;

-- Storefront: my own things
CREATE POLICY customer_own ON users TO shop_customer USING (user_id = (SELECT current_app_user()));
GRANT SELECT (user_id, first_name, last_name, email, ph_no, email_verified, created_at),
    UPDATE (first_name, last_name, ph_no) ON users TO shop_customer;

CREATE POLICY customer_own ON addresses TO shop_customer USING (user_id = (SELECT current_app_user()));
CREATE POLICY customer_own ON wishlists TO shop_customer USING (user_id = (SELECT current_app_user()));
GRANT SELECT, INSERT, UPDATE, DELETE ON addresses, wishlists TO shop_customer;

-- A guest proves their cart with SET LOCAL app.cart_id = '<uuid from the cookie>'
CREATE POLICY customer_own ON carts TO shop_customer USING (
    user_id = (SELECT current_app_user())
    OR (user_id IS NULL AND id = (SELECT NULLIF(current_setting('app.cart_id', true), '')::UUID)));
CREATE POLICY customer_own ON cart_items TO shop_customer USING (cart_id IN (SELECT id FROM carts));
GRANT SELECT, INSERT, UPDATE, DELETE ON carts, cart_items TO shop_customer;

CREATE POLICY customer_own ON orders FOR SELECT TO shop_customer USING (user_id = (SELECT current_app_user()));
GRANT SELECT (id, order_no, user_id, status, payment_status, currency, subtotal, tax, shipping_fee,
    discount, total, shipping_method_id, shipping_address, billing_address, expires_at, delivered_at, created_at,
    updated_at) ON orders TO shop_customer;
CREATE POLICY customer_own ON order_items FOR SELECT TO shop_customer USING (order_id IN (SELECT id FROM orders));
CREATE POLICY customer_own ON order_tax_lines FOR SELECT TO shop_customer USING (order_id IN (SELECT id FROM orders));
CREATE POLICY customer_own ON order_status_history FOR SELECT TO shop_customer USING (order_id IN (SELECT id FROM orders));
CREATE POLICY customer_own ON invoices FOR SELECT TO shop_customer USING (order_id IN (SELECT id FROM orders));
GRANT SELECT ON order_items, order_tax_lines, invoices TO shop_customer;
GRANT SELECT (id, order_id, old_status, new_status, changed_at) ON order_status_history TO shop_customer;
CREATE POLICY customer_own ON payments FOR SELECT TO shop_customer USING (order_id IN (SELECT id FROM orders));
GRANT SELECT (id, order_id, method, amount, status, captured_at, created_at) ON payments TO shop_customer;
CREATE POLICY customer_own ON refunds FOR SELECT TO shop_customer USING (payment_id IN (SELECT id FROM payments));
GRANT SELECT (id, payment_id, amount, return_fee, status, created_at, updated_at) ON refunds TO shop_customer;
CREATE POLICY customer_own ON shipments FOR SELECT TO shop_customer USING (order_id IN (SELECT id FROM orders));
GRANT SELECT (id, order_id, courier, tracking_no, shipped_at, delivered_at, status) ON shipments TO shop_customer;

CREATE POLICY customer_own ON returns TO shop_customer USING (order_id IN (SELECT id FROM orders));
CREATE POLICY customer_own ON return_items TO shop_customer USING (return_id IN (SELECT id FROM returns));
GRANT SELECT, INSERT (order_id, reason, note) ON returns TO shop_customer;
CREATE POLICY customer_own ON return_refunds FOR SELECT TO shop_customer USING (return_id IN (SELECT id FROM returns));
GRANT SELECT ON return_refunds TO shop_customer;
GRANT SELECT (id, return_id, order_item_id, qty, disposition), INSERT (return_id, order_item_id, qty) ON return_items TO shop_customer;

-- Reviews: to change one, delete it and write it again, so that it is moderated again
CREATE POLICY customer_own ON reviews TO shop_customer USING (user_id = (SELECT current_app_user()));
CREATE POLICY customer_own ON review_media TO shop_customer USING (review_id IN (SELECT id FROM reviews));
GRANT SELECT, DELETE, INSERT (user_id, product_id, order_id, kind, rating, title, body) ON reviews TO shop_customer;
GRANT SELECT, DELETE, INSERT (review_id, file_path, mime_type) ON review_media TO shop_customer;

CREATE POLICY customer_own ON queries TO shop_customer USING (
    user_id = (SELECT current_app_user()) AND (order_id IS NULL OR order_id IN (SELECT id FROM orders)));
CREATE POLICY customer_read ON query_replies FOR SELECT TO shop_customer USING (query_id IN (SELECT id FROM queries));
CREATE POLICY customer_write ON query_replies FOR INSERT TO shop_customer
    WITH CHECK (user_id = (SELECT current_app_user()) AND query_id IN (SELECT id FROM queries));
CREATE POLICY customer_own ON query_media TO shop_customer USING (query_id IN (SELECT id FROM queries));
GRANT SELECT (id, ticket_no, user_id, order_id, kind, subject, body, status, created_at, updated_at, resolved_at),
    INSERT (user_id, order_id, kind, subject, body) ON queries TO shop_customer;
GRANT SELECT, INSERT (query_id, user_id, body) ON query_replies TO shop_customer;
GRANT SELECT, INSERT (query_id, reply_id, file_path, original_filename, mime_type, file_size) ON query_media TO shop_customer;

CREATE POLICY customer_own ON notifications TO shop_customer USING (recipient_id = (SELECT current_app_user()));
GRANT SELECT, UPDATE (read_at) ON notifications TO shop_customer;

GRANT USAGE ON SEQUENCE ticket_no_seq, rma_no_seq TO shop_customer, shop_staff;
GRANT USAGE ON SEQUENCE order_no_seq, po_no_seq TO shop_staff;

-- Views. Each one checks the role itself (can_view), as noted in its definition.
GRANT SELECT ON v_visible_categories, v_variant_prices, v_product_rating, v_public_reviews, v_order_summary, v_refunds_owed, v_returns_to_refund,
    v_inventory_export, v_monthly_pnl, v_accounts_payable, v_books_check, v_revenue_daily, v_sales_lines,
    v_revenue_by_product, v_revenue_by_category, v_revenue_by_channel, v_order_profit, v_shipping_margin, v_inventory_value,
    v_inventory_turnover, v_dead_stock, v_reorder_alerts, v_customer_value, v_repeat_rate, v_cohort_retention,
    v_acquisition_cost, v_discount_effectiveness, v_conversion_funnel, v_abandoned_carts, v_fulfillment_time,
    v_monthly_rates, v_sla_breaches TO shop_staff, shop_service;

-- Functions
GRANT EXECUTE ON FUNCTION valid_gstin(TEXT), is_restricted_login(), current_app_user(), has_role(TEXT[]), can_view(TEXT[]),
    base_currency(), biz_date(TIMESTAMPTZ), get_fx_rate(TEXT, DATE), current_price(product_variants),
    quote_shipping(TEXT, NUMERIC, BIGINT, TEXT), default_return_fee(INTEGER, TEXT), return_goods(INTEGER)
    TO shop_customer, shop_staff, shop_service;
GRANT EXECUTE ON FUNCTION place_order(UUID, UUID, TEXT, JSONB, JSONB, INTEGER, NUMERIC, TEXT, JSONB),
    preview_discount_code(UUID, TEXT, INTEGER, TEXT, NUMERIC), redeem_gift_card(INTEGER, TEXT) TO shop_customer, shop_service;
GRANT EXECUTE ON FUNCTION income_statement(DATE, DATE), balance_sheet(DATE), cash_flow(DATE, DATE), trial_balance(DATE),
    tax_report(DATE, DATE), post_manual_entry(DATE, TEXT, JSONB), receive_purchase(INTEGER, INTEGER),
    refund_for_return(INTEGER), issue_gift_card(TEXT, NUMERIC, TEXT, INTEGER, TIMESTAMPTZ) TO shop_staff, shop_service;
GRANT EXECUTE ON FUNCTION issue_otp(INTEGER, TEXT, TEXT, INTERVAL), apply_discount_code(INTEGER, TEXT),
    apply_order_tax(INTEGER), anonymise_user(INTEGER), purge_old_data(), create_monthly_partitions(INTEGER),
    refresh_reports() TO shop_service;
GRANT EXECUTE ON PROCEDURE cancel_expired_orders(INTEGER) TO shop_service;

COMMIT;
