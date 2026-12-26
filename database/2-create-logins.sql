-- The three logins of the server. Run with psql, after file 1; use your own passwords (letters and digits only):
--   psql -U postgres -d shop -v ON_ERROR_STOP=1 -v customer_pw=CHANGE1 -v staff_pw=CHANGE2 -v service_pw=CHANGE3 -f database/2-create-logins.sql
\set ON_ERROR_STOP 1
\ir ../server/db/create-logins.sql
