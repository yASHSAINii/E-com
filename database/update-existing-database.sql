-- Cashfree and WhatsApp. Run once, as the schema owner, after schema.sql:
--   psql -U postgres -d your_db -v ON_ERROR_STOP=1 -f database/update-existing-database.sql
BEGIN;
INSERT INTO schema_migrations (version) VALUES ('0002_cashfree_whatsapp');   -- fails here if it already ran

INSERT INTO payment_providers (code, name) VALUES ('cashfree', 'Cashfree') ON CONFLICT DO NOTHING;
-- Cashfree refunds are addressed by its order id, not only by the payment id
ALTER TABLE payments ADD COLUMN provider_order_id VARCHAR(50);

-- Consent, and since when. NULL = no WhatsApp messages.
ALTER TABLE users ADD COLUMN whatsapp_opt_in_at TIMESTAMPTZ;
GRANT SELECT (whatsapp_opt_in_at), UPDATE (whatsapp_opt_in_at) ON users TO shop_customer;

-- The outbox, like email_logs. No phone number here: it is looked up when sending, so
-- anonymise_user() needs no change.
CREATE TABLE whatsapp_messages (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    template VARCHAR(100) NOT NULL,                      -- name of a template approved by Meta
    params JSONB,                                        -- its {{1}}, {{2}} ...; wiped once no longer pending
    entity_type VARCHAR(30),
    entity_id BIGINT,
    dedup_key VARCHAR(200) UNIQUE NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'sent', 'delivered', 'read', 'failed')),
    attempts SMALLINT NOT NULL DEFAULT 0,
    provider_message_id VARCHAR(255) UNIQUE,
    error_message TEXT,
    send_after TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    sent_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_whatsapp_messages_pending ON whatsapp_messages(send_after) WHERE status = 'pending';
CREATE INDEX idx_whatsapp_messages_user_id ON whatsapp_messages(user_id);

ALTER TABLE whatsapp_messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY service_all ON whatsapp_messages TO shop_service USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON whatsapp_messages TO shop_service;
CREATE POLICY staff_read ON whatsapp_messages FOR SELECT TO shop_staff USING ((SELECT has_role('admin', 'support')));
GRANT SELECT (id, user_id, template, entity_type, entity_id, status, attempts, error_message, sent_at, created_at)
    ON whatsapp_messages TO shop_staff;
COMMIT;
