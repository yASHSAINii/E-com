-- Payment windows, background jobs, overpaid orders. Run once, as the schema owner, after 0002;
-- database/update-existing-database.sql does that for you.
BEGIN;
INSERT INTO schema_migrations (version) VALUES ('0003_payments_and_monitoring');   -- fails here if it already ran

-- Every payment window opened at Cashfree. One order can have several: a gift card changes the rest to pay.
-- closed_at = nobody can pay in it any more, and its payments were copied.
CREATE TABLE cashfree_orders (
    id VARCHAR(50) PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    closed_at TIMESTAMPTZ
);
CREATE INDEX idx_cashfree_orders_order_id ON cashfree_orders(order_id);
CREATE INDEX idx_cashfree_orders_open ON cashfree_orders(created_at) WHERE closed_at IS NULL;
ALTER TABLE cashfree_orders ENABLE ROW LEVEL SECURITY;
CREATE POLICY service_all ON cashfree_orders TO shop_service USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON cashfree_orders TO shop_service;

-- The worker's jobs: when each last ran, and what went wrong
CREATE TABLE job_runs (
    name VARCHAR(50) PRIMARY KEY,
    every_seconds INTEGER NOT NULL CHECK (every_seconds > 0),
    last_run_at TIMESTAMPTZ NOT NULL,
    last_ok_at TIMESTAMPTZ,
    last_error TEXT,
    last_error_at TIMESTAMPTZ
);
ALTER TABLE job_runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY service_all ON job_runs TO shop_service USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON job_runs TO shop_service;
CREATE POLICY staff_read ON job_runs FOR SELECT TO shop_staff USING ((SELECT has_role('admin', 'support', 'finance', 'content')));
GRANT SELECT ON job_runs TO shop_staff;

-- Also lists orders that were paid twice, not only cancelled ones
CREATE OR REPLACE VIEW v_refunds_owed AS
SELECT o.id AS order_id, o.order_no, o.user_id, o.currency,
       SUM(p.amount - COALESCE(r.refunded, 0))
         - CASE WHEN o.status = 'cancelled' OR (o.status = 'returned' AND o.delivered_at IS NULL) THEN 0 ELSE o.total END AS amount_owed
FROM orders o
JOIN payments p ON p.order_id = o.id AND p.status = 'captured'
LEFT JOIN (SELECT payment_id, SUM(amount) AS refunded FROM refunds
           WHERE status = 'succeeded' GROUP BY payment_id) r ON r.payment_id = p.id
WHERE (SELECT can_view('admin', 'support', 'finance'))
GROUP BY o.id
HAVING SUM(p.amount - COALESCE(r.refunded, 0))
         > CASE WHEN o.status = 'cancelled' OR (o.status = 'returned' AND o.delivered_at IS NULL) THEN 0 ELSE o.total END;
COMMIT;
