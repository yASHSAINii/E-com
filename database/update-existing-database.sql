-- Brings a database that already holds a shop up to date, keeping its data. Safe to repeat: it runs only what is
-- missing. Make a backup first, and stop the server and the worker. Run with psql, as the schema owner:
--   psql -U postgres -d your_db -v ON_ERROR_STOP=1 -f database/update-existing-database.sql
\set ON_ERROR_STOP 1
SELECT NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = '0002_cashfree_whatsapp') AS need_0002,
       NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = '0003_payments_and_monitoring') AS need_0003,
       NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = '0004_order_emails') AS need_0004,
       NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = '0005_invoice_pdf') AS need_0005 \gset
\if :need_0002
  \ir ../server/db/0002_cashfree_whatsapp.sql
\endif
\if :need_0003
  \ir ../server/db/0003_payments_and_monitoring.sql
\endif
\if :need_0004
  \ir ../server/db/0004_order_emails.sql
\endif
\if :need_0005
  \ir ../server/db/0005_invoice_pdf.sql
\endif
\echo The database is up to date.
