-- The whole database: tables, rules, reports, and all later additions.
-- For a NEW, empty database. Run with psql, as the schema owner; keep the server folder next to this one:
--   psql -U postgres -d shop -v ON_ERROR_STOP=1 -f database/1-full-database.sql
\set ON_ERROR_STOP 1
\ir ../server/db/schema.sql
\ir ../server/db/0002_cashfree_whatsapp.sql
\ir ../server/db/0003_payments_and_monitoring.sql
\ir ../server/db/0004_order_emails.sql
\ir ../server/db/0005_invoice_pdf.sql
