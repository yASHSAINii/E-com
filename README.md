# E-commerce shop

| Folder | |
|---|---|
| `database` | the SQL files, ready to load |
| `server` | the API and the worker (Express) |
| `client` | the storefront (React), http://localhost:5173 |
| `admin` | the admin panel (React), http://localhost:5174 |

Needs Node 20.19 or newer (22.12 or newer if you use 22) and PostgreSQL 13 or newer.

## 1. Database

**New, empty database** (replace the three passwords with your own):

```bash
createdb -U postgres shop
psql -U postgres -d shop -v ON_ERROR_STOP=1 -f database/1-full-database.sql
psql -U postgres -d shop -v ON_ERROR_STOP=1 -v customer_pw=CHANGE1 -v staff_pw=CHANGE2 -v service_pw=CHANGE3 -f database/2-create-logins.sql
psql -U postgres -d shop -v ON_ERROR_STOP=1 -f database/3-demo-products.sql
```

The last line is optional: demo products, delivery fees and example GST rates.

**You already have a shop database, and downloaded a newer version?** Then do not load file 1. Make a backup, stop the server and the
worker, and run this instead. It keeps your data, adds only what is missing, and is safe to repeat:

```bash
psql -U postgres -d your_db -v ON_ERROR_STOP=1 -f database/update-existing-database.sql
```

## 2. Server

In `server`: `npm install`, copy `.env.example` to `.env` and fill it in. Use the database name and the three passwords from step 1.
Then, once: `npm run create-admin -- you@example.com First Last`

Start both, in two terminals: `npm run dev` and `npm run worker`

## 3. Shop and admin panel

In `client` and in `admin`, each in its own terminal: `npm install`, then `npm run dev`

Codes for signing up and signing in appear in the worker's terminal until Amazon SES is set up.
On Windows, `start-all.bat` starts all four programs at once.
[GUIDE.md](GUIDE.md) explains how everything works, the settings, backups and common problems. Each folder has its own README with the details. The first two files in `database` load the SQL in `server/db`, so keep both folders.
