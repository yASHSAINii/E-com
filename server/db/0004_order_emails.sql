-- Emails when an order is shipped, delivered or refunded. Run once, as the schema owner, after 0003;
-- database/update-existing-database.sql does that for you. Only what happens after this moment is mailed.
BEGIN;
INSERT INTO schema_migrations (version) VALUES ('0004_order_emails');   -- fails here if it already ran

INSERT INTO templates (name, subject, body) VALUES
    ('order_shipped', 'Your order {{order_no}} is on its way',
     E'Hi {{first_name}},\n\nyour order {{order_no}} is on its way with {{courier}}.\nTracking number: {{tracking_no}}\n\n{{order_link}}\n\nThank you for shopping with us.'),
    ('order_delivered', 'Your order {{order_no}} was delivered',
     E'Hi {{first_name}},\n\nyour order {{order_no}} was delivered. We hope you like it.\nIs something wrong? You can ask for a return or for help on the page of your order.\n\n{{order_link}}'),
    ('refund_sent', 'Refund for your order {{order_no}}',
     E'Hi {{first_name}},\n\nwe have refunded {{amount}} for your order {{order_no}}.\n{{refund_note}}\n\n{{order_link}}')
ON CONFLICT (name) DO NOTHING;
COMMIT;
