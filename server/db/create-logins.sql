-- One login per connection pool, see section 0 of schema.sql. Run with psql, as a superuser, after schema.sql:
--   psql -U postgres -d your_db -v customer_pw=... -v staff_pw=... -v service_pw=... -f db/create-logins.sql
-- The passwords come from the command line: never write them in this file. Letters and digits only,
-- because they also go into the DATABASE_URL_... addresses in .env.
-- Safe to repeat: existing logins get the new passwords.
\set ON_ERROR_STOP 1
BEGIN;
SELECT format('CREATE ROLE %I', r) FROM unnest(ARRAY['web_customer', 'web_admin', 'web_service']) r
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) \gexec

ALTER ROLE web_customer LOGIN INHERIT NOSUPERUSER NOBYPASSRLS PASSWORD :'customer_pw';
ALTER ROLE web_admin    LOGIN INHERIT NOSUPERUSER NOBYPASSRLS PASSWORD :'staff_pw';
ALTER ROLE web_service  LOGIN INHERIT NOSUPERUSER NOBYPASSRLS PASSWORD :'service_pw';

-- Exactly one group each: the server refuses to start otherwise
GRANT shop_customer TO web_customer;
GRANT shop_staff    TO web_admin;
GRANT shop_service  TO web_service;
COMMIT;
