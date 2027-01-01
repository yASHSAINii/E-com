# My e-commerce shop

An online shop with a storefront, an admin panel, an API and a PostgreSQL database (the "PERN" stack).

**Contents**

1. [Start it again](#1-start-it-again)
2. [Mind map](#2-mind-map)
3. [How it works](#3-how-it-works)
4. [What happens to an order](#4-what-happens-to-an-order)
5. [Every folder and file](#5-every-folder-and-file)
6. [The database](#6-the-database)
7. [Security](#7-security)
8. [How it was built, step by step](#8-how-it-was-built-step-by-step)
9. [Settings: the .env file](#9-settings-the-env-file)
10. [Changing things](#10-changing-things)
11. [Backup and restore](#11-backup-and-restore)
12. [Problems and solutions](#12-problems-and-solutions)
13. [What is not finished](#13-what-is-not-finished)
14. [Setting it up on another computer](#14-setting-it-up-on-another-computer)

---

## 1. Start it again

First time on this computer? Do [section 14](#14-setting-it-up-on-another-computer) first.

### The quick way

Double-click **`start-all.bat`** in the project folder. It opens four windows and then the shop and the admin panel in your browser.

### With commands

Open four **Command Prompt** windows (Start, type `cmd`). Go to the project folder in each (`cd /d` and its path), then run one
command in each and leave them all open.

**Window 1: server.** Ready when it says `API on http://localhost:4000/api/v1`

```
cd server && npm run dev
```

**Window 2: worker.** Ready when it says `Worker started`. Sign-in codes and emails appear here.

```
cd server && npm run worker
```

**Window 3: shop**

```
cd client && npm run dev
```

**Window 4: admin panel**

```
cd admin && npm run dev
```

### Addresses

| What | Address | Who |
|---|---|---|
| Shop | http://localhost:5173 | customers |
| Admin panel | http://localhost:5174 | you and your staff |
| API | http://localhost:4000/api/v1 | used by the other two |
| API check | http://localhost:4000/health | shows `{"status":"ok"}` when server and database work |

### Stop it

Press `Ctrl + C` in each window, or close the windows. Your data stays in PostgreSQL.

PostgreSQL normally starts together with Windows. If it does not: Start, type `services`, find `postgresql-x64-18`, click *Start*.

---

## 2. Mind map

```
                                   E-COMMERCE SHOP
                                          |
     +-----------------+------------------+------------------+------------------+
     |                 |                  |                  |                  |
  CUSTOMERS          STAFF             SERVER             DATABASE       OTHER SERVICES
  client/            admin/            server/            database/
  port 5173          port 5174         port 4000          port 5432
     |                 |                  |                  |                  |
     +- Browse         +- Start page      +- API             +- Users           +- Cashfree
     |  +- search      |  +- to do list   |  +- sign-in      |  +- roles        |  +- payments
     |  +- filter      |                  |  +- products     |  +- sessions     |  +- refunds
     |  +- reviews     +- Sales           |  +- cart         |                  |
     |                 |  +- orders       |  +- orders       +- Catalogue       +- Amazon SES
     +- Cart           |  +- returns      |  +- account      |  +- products     |  +- codes
     |  +- guest       |  +- discounts    |  +- admin        |  +- variants     |  +- confirmations
     |  +- signed in   |  +- gift cards   |  +- files        |  +- stock        |
     |                 |                  |  +- webhooks     |                  +- WhatsApp
     +- Checkout       +- Catalogue       |                  +- Orders             +- order news
     |  +- address     |  +- products     +- Worker          |  +- payments        +- STOP
     |  +- delivery    |  +- categories   |  +- emails       |  +- parcels
     |  +- discount    |  +- reviews      |  +- WhatsApp     |  +- invoices
     |  +- payment     |                  |  +- unpaid       |  +- returns
     |                 +- Stock           |  |  orders       |
     +- Orders         |  +- suppliers    |  +- refunds      +- Rules
     |  +- tracking    |  +- purchases    |  +- clean-up     |  +- tax
     |  +- invoice     |                  |                  |  +- totals
     |  +- return      +- People          +- Protection      |  +- who sees what
     |                 |  +- customers       +- passwords    |
     +- Account        |  +- staff           +- roles        +- Books
        +- profile     |  +- tickets         +- limits          +- journal
        +- addresses   |                                        +- statements
        +- saved       +- Money                                 +- reports
        +- help        |  +- reports
                       |  +- expenses
                       |
                       +- Settings
                          +- company
                          +- tax, delivery
                          +- audit log
```

---

## 3. How it works

```
  Browser: shop                Browser: admin panel
  localhost:5173               localhost:5174
        |                             |
        +------------+----------------+
                     |  asks for data (JSON), sends a sign-in cookie
                     v
               SERVER (Express)  localhost:4000 <------ Cashfree, WhatsApp
               1. who is this?                          (webhooks: "something happened")
               2. is the request valid?
               3. ask the database
                     |
     three separate database logins
     web_customer / web_admin / web_service
                     |
                     v
              POSTGRESQL (database "shop")  <------ WORKER ------> Amazon SES
              rules, stock, tax, totals, books      every few       WhatsApp
              shows each person only their own      seconds         Cashfree
```

**The four programs**

| Program | Job | If it is not running |
|---|---|---|
| Server | Answers the shop and the admin panel | Nothing works |
| Worker | Sends emails and WhatsApp messages, cancels unpaid orders | Nobody gets a code, unpaid orders keep their stock |
| Shop (`client`) | Pages for customers | No shop; the admin panel still works |
| Admin panel (`admin`) | Pages for staff | No admin panel; the shop still works |

**One example: "Add to cart"**

1. The page calls `useSetCartItem()` in `client/src/api/hooks.js`.
2. `client/src/api/client.js` sends `PUT /api/v1/cart/items/2` with `{ "qty": 1 }`.
3. During development Vite (port 5173) passes everything under `/api` on to port 4000.
4. `server/src/app.js` checks where the request comes from, how many there were, and who is signed in.
5. `server/src/routes/cart.js` checks that the quantity is a sensible number and stores it as `web_customer`.
6. PostgreSQL lets this login touch only the customer's own cart.
7. The new cart goes back, and the page shows it.

**What it is made with**

| Part | Tools |
|---|---|
| Shop and admin panel | React 19, React Router (pages), TanStack Query (loading data), Vite (runs and builds it) |
| Server | Node.js, Express 5, `pg` (PostgreSQL), zod (checks input), argon2 (passwords), helmet and express-rate-limit (protection), multer and sharp (uploads) |
| Database | PostgreSQL 13 or newer; tested with 16 and 18 |
| Services | Cashfree, Amazon SES, WhatsApp Cloud API |

---

## 4. What happens to an order

```
 Customer places the order          Staff
          |
          v
      [pending] --not paid in time--> [cancelled]  stock goes back
          |                                ^
          | paid (Cashfree, gift           |
          | card or bank transfer)         |
          v                                |
     [confirmed] ----------cancel----------+
          |                                |
          | "Start packing"                |
          v                                |
     [processing] ---------cancel----------+
          |
          | "Add a parcel" with the time it was handed over
          v
      [shipped] ----came back undelivered----> [returned]
          |
          | delivery time entered in the parcel
          v
     [delivered]
          |
          | customer asks for a return
          v
  [requested] -> [approved] -> [received] -> [completed] -> refund
```

- Stock is taken when the order is placed, so two people cannot buy the last item.
- An unpaid order is cancelled after 30 minutes. Starting a payment late gives the customer some more time.
- "Paid" is never believed from the browser. The server always asks Cashfree itself.
- After a cancelled paid order, somebody with the finance or admin role must send the refund.
- An invoice is issued by staff with *Issue invoice*. It cannot be changed afterwards. *Download PDF* makes the file, as often as needed.
- Invoice numbers go on after the *last invoice number already used* in Settings, Company.

---

## 5. Every folder and file

```
ecommerce/
|-- README.md                 the short version: setup and start
|-- GUIDE.md                  this file
|-- start-all.bat             starts everything
|
|-- database/                 SQL files, used once during setup
|   |-- 1-full-database.sql       all tables, rules and reports
|   |-- 2-create-logins.sql       the three logins of the server
|   |-- 3-demo-products.sql       demo products, delivery fees, example GST
|   `-- update-existing-database.sql   after downloading a new version: adds what the database is missing
|
|-- website/                  the front page, prahardrones.in. See website/README.md
|   `-- public/                   what goes online; open index.html to see it
|
|-- server/                   the API and the worker
|   |-- .env                      passwords and keys. PRIVATE, never share it
|   |-- .env.example              the same without values
|   |-- src/
|   |   |-- server.js             starts the API
|   |   |-- app.js                puts all parts of the API together
|   |   |-- worker.js             list of the background jobs
|   |   |-- config.js             reads and checks .env
|   |   |-- db.js                 the three database connections
|   |   |-- middleware/index.js   sign-in cookie, roles, request limits, errors
|   |   |-- lib/                  helpers: errors, input checks, encryption, phone numbers, Indian states
|   |   |-- routes/               one file per subject
|   |   |   |-- auth.js               sign-up, sign-in, passwords
|   |   |   |-- catalog.js            products, categories, reviews
|   |   |   |-- cart.js               cart, delivery fees, discount preview
|   |   |   |-- orders.js             checkout, paying, returns
|   |   |   |-- account.js            profile, addresses, saved products, tickets
|   |   |   |-- files.js              pictures
|   |   |   `-- admin/                everything for staff
|   |   `-- services/             the longer work
|   |       |-- auth.js               codes, sessions, authenticator app
|   |       |-- cashfree.js           payments and refunds
|   |       |-- email.js              Amazon SES
|   |       |-- whatsapp.js           WhatsApp messages
|   |       `-- files.js              checks and stores uploads
|   |-- scripts/create-admin.js   creates the first admin
|   |-- db/                       the same SQL in parts, used by the tests
|   |-- test/                     automatic tests
|   `-- uploads/                  uploaded pictures (appears by itself)
|
|-- client/                   the shop
|   `-- src/
|       |-- main.jsx              list of all pages and their addresses
|       |-- api/                  the connection to the server. KEEP when you redesign
|       |   |-- client.js             the only file that sends requests
|       |   |-- hooks.js              one ready-made function per action
|       |   `-- cashfree.js           opens the payment window
|       |-- pages/                shop, auth, orders, account
|       |-- components/           menu, address form, buttons, tables
|       `-- styles.css            the whole look
|
`-- admin/                    the admin panel
    `-- src/
        |-- main.jsx              list of all pages
        |-- api.js                the connection to the server
        |-- Layout.jsx            menu, and which role sees what
        |-- ui.jsx                tables, filters, forms, windows
        |-- pages/                home, orders, products, people, money, lists, auth
        `-- styles.css            the whole look
```

`node_modules` folders are downloaded by `npm install`. You can delete them and run it again at any time.

---

## 6. The database

The database is the heart of this project. It has 69 tables, and it does the important work itself, so a mistake in the server
cannot easily damage orders, stock or money.

| Area | Holds |
|---|---|
| Users and login | customers, staff, passwords (scrambled), sessions, codes |
| Catalogue | categories, products, variants (size, colour), pictures |
| Carts | what customers want to buy; does not touch the stock |
| Delivery and tax | shipping methods, fees, GST rates by state |
| Orders | orders, their items, tax lines, status history |
| Money | payments, refunds, gift cards, discount codes |
| After the order | parcels, invoices, returns |
| Stock | every single movement, suppliers, purchase orders |
| Contact | reviews, support tickets, emails, WhatsApp messages, notifications |
| Books | double-entry journal, expenses, financial statements, reports |
| Logs | who changed what (audit log), errors |

**Rules the database enforces**

- Stock changes only through stock movements, so there is always a reason for every change.
- An order can only go through its steps in the right order.
- GST is worked out from the customer's state: CGST and SGST in your own state, IGST elsewhere. Prices include GST.
- A refund cannot be larger than allowed without a written reason.
- Invoices and captured payments cannot be changed.
- A customer sees only their own rows, even if the server asked for more ("row level security").

**Look inside** (asks for your postgres password):

```
"C:\Program Files\PostgreSQL\18\bin\psql" -U postgres -d shop
```

Then for example `\dt` (all tables), `SELECT order_no, status, total FROM orders;` and `\q` to leave. The program *pgAdmin 4*, usually
installed with PostgreSQL, shows the same with a mouse. Only look: make changes in the admin panel.

---

## 7. Security

- Passwords are stored scrambled with argon2. Nobody can read them, not even you.
- Staff need a second step at every sign-in: a code by email or from an authenticator app.
- After repeated wrong passwords an account is locked for 15 minutes.
- The sign-in cookie cannot be read by scripts on the page. Other websites cannot send changes in your customers' name.
- Each staff role reaches only its own area; this is checked in the server and again in the database.
- Uploads are checked by their real content. Pictures are made anew, which also removes the place where they were taken.
- Messages from Cashfree and WhatsApp are only accepted with a valid signature.
- Card numbers never reach this server; customers type them at Cashfree.

| Role | Can do |
|---|---|
| Support | orders, parcels, returns, tickets, reviews |
| Finance | refunds, bank transfers, stock, purchases, expenses, reports |
| Content | products, categories, discounts, reviews, email texts |
| Admin | everything, plus staff and company details |

---

## 8. How it was built, step by step

The code was written by Claude (an AI assistant) from your database schema and your requests, in this order:

1. **Reading the schema.** You supplied a 4,880-line PostgreSQL schema. It already contained rules for stock, tax, orders and
   bookkeeping, so the server was planned around it instead of doing the same work twice.
2. **The backend.** Three database logins with different rights, then sign-in, products, cart, checkout, orders, returns and the staff
   functions. The worker does what must not keep a customer waiting.
3. **File uploads.** Product pictures, photos in reviews and files in support tickets.
4. **Your services.** Cashfree replaced the first payment provider (Razorpay), Amazon SES sends the emails, WhatsApp sends order news
   to customers who agreed. This needed one small addition to your schema: one table and two columns.
5. **The shop.** You said that you will change the look later. So everything that talks to the server is in one folder
   (`client/src/api`), and the pages are plain on purpose.
6. **The admin panel.** A separate app, so that a new shop design cannot break it.
7. **Setup on your computer.** All database files loaded into PostgreSQL 18, with logins and demo products.

**Why it is made this way**

| Decision | Reason |
|---|---|
| Rules live in the database | They hold no matter which program makes the change |
| Three database logins | A mistake in the shop part cannot reach staff data |
| A separate worker | Slow or failing emails do not hold up the shop, and are tried again |
| Amounts are sent as text (`"1180.00"`) | Computers make small rounding errors with decimal numbers |
| Each checkout has its own key | Clicking twice does not order twice |
| Refunds are saved before the money is sent | If the connection breaks, a retry does not pay twice |

**How it was tested**

- 23 automatic tests of the server against a real PostgreSQL, versions 16 and 18.
- Both apps were operated in a real browser: 13 steps in the shop and 17 in the admin panel, from sign-up to a refund.
- Cashfree, WhatsApp and Amazon SES were replaced by imitations in these tests. **They have not been tried with real accounts yet.**

---

## 9. Settings: the .env file

It must be at `server\.env`. After a change, restart windows 1 and 2.

| Setting | Meaning | Without it |
|---|---|---|
| `DATABASE_URL_...` (three) | database logins | the server does not start |
| `JWT_SECRET`, `OTP_SECRET` | protect sessions and codes | the server does not start |
| `TOTP_ENCRYPTION_KEY` | protects authenticator apps. Do not change it, or they stop working | the server does not start |
| `CORS_ORIGINS` | addresses of shop and admin panel | "This origin is not allowed" |
| `CASHFREE_CLIENT_ID`, `..._SECRET` | online payments | "Pay now" does not work |
| `CASHFREE_MODE` | `sandbox` for testing, `production` for real money | sandbox |
| `SES_REGION`, `AWS_...`, `MAIL_FROM` | emails | emails appear in window 2 |
| `WHATSAPP_...` | WhatsApp messages | messages appear in window 2 |

How to get the Cashfree, SES and WhatsApp keys ready, with the message templates for Meta, is in `server/README.md`.

---

## 10. Changing things

Saved changes in `client` and `admin` show in the browser at once. The server restarts by itself; restart the worker by hand.

| I want to | Go to |
|---|---|
| change colours and fonts of the shop | `client/src/styles.css` |
| change a shop page | `client/src/pages/` |
| change the name "My Shop" | `client/src/components/Layout.jsx` and `client/index.html` |
| add products, prices, pictures | admin panel, Products |
| put pictures inside a description | admin panel, Products, Edit, Insert picture |
| change GST or delivery fees | admin panel, Settings |
| change email texts | admin panel, Settings, Email templates: sign-in code, order confirmed, shipped, delivered, refunded |
| set company name and GSTIN | admin panel, Settings, Company |
| add staff | admin panel, Users and staff |

For a completely new design keep `client/src/api` and replace the rest. `client/README.md` has the few rules to follow.

---

## 11. Backup and restore

Two things matter: the database and the folder `server\uploads`. Keep a copy of `server\.env` in a safe place too.

**Backup** (creates `shop-backup.dump` in the current folder):

```
"C:\Program Files\PostgreSQL\18\bin\pg_dump" -U postgres -d shop -Fc -f shop-backup.dump
```

**Restore on this computer into a new, empty database**, so that the present one stays untouched:

```
"C:\Program Files\PostgreSQL\18\bin\createdb" -U postgres shop_restored
```

```
"C:\Program Files\PostgreSQL\18\bin\pg_restore" -U postgres -d shop_restored shop-backup.dump
```

On another computer, first create the database roles there with section 14 (files 1 and 2), because a backup does not contain them.

---

## 12. Problems and solutions

| You see | Do this |
|---|---|
| `password authentication failed for user "postgres"` | Wrong PostgreSQL password. Nothing shows while you type; check Caps Lock |
| `password authentication failed for user "web_..."` | The passwords in `server\.env` and in the database differ |
| `ECONNREFUSED` with port 5432 | PostgreSQL is not running, see section 1 |
| `ECONNREFUSED` with port 4000, or "cannot be reached" | Window 1 is not running |
| Port 5173, 5174 or 4000 is already in use | An older window is still open. Close it |
| "The database needs an update" | See *Updating to a newer version* in section 14 |
| "The worker is not running" in the admin panel | Start window 2. *Settings, Background jobs* shows what each job did last |
| "Something went wrong" | *Settings, Errors* in the admin panel shows the details |
| No code arrives | Is window 2 running? The code is printed there |
| "This origin is not allowed" | `CORS_ORIGINS` must contain `http://localhost:5173,http://localhost:5174` |
| "Too many attempts" | Wait 15 minutes, or restart window 1 |
| "Pay now" does not work | No Cashfree keys yet. Test with *Record a bank transfer* in the admin panel |
| "Issue invoice" is refused | Fill in Settings, Company first |
| `npm` is blocked in PowerShell | Use Command Prompt instead |
| Forgot the admin password | *Forgot your password?* on the sign-in page; the code appears in window 2 |

---

## 13. What is not finished

- Cashfree, Amazon SES and WhatsApp must be tried with your own keys. Make one sandbox payment and one refund.
- It runs only on your computer until you put it on a server: see `deploy/README.md`.
- The GST rates are examples. Ask your accountant.
- Invoices are printed or saved as PDF from the browser; no PDF is sent by email.
- The shop sells in one currency (INR).
- Phone numbers are not checked with a code.
- The shop has a plain look until you design your own.

---

## 14. Setting it up on another computer

Needs Node.js 22.12 or newer (or 20.19 and later in version 20) and PostgreSQL. In Command Prompt, in the project folder. Change `18` to the
installed version and use your own three passwords, made of letters and digits only:

```
set "PATH=%PATH%;C:\Program Files\PostgreSQL\18\bin"
set PGCLIENTENCODING=UTF8
createdb -U postgres shop
psql -U postgres -d shop -v ON_ERROR_STOP=1 -f database/1-full-database.sql
psql -U postgres -d shop -v ON_ERROR_STOP=1 -v customer_pw=PASSWORD1 -v staff_pw=PASSWORD2 -v service_pw=PASSWORD3 -f database/2-create-logins.sql
psql -U postgres -d shop -v ON_ERROR_STOP=1 -f database/3-demo-products.sql
```

Copy `server\.env.example` to `server\.env` and fill in the database name, the same three passwords and the three secrets. Then run
`npm install` in `server`, in `client` and in `admin`, and in `server` once:

```
npm run create-admin -- you@example.com First Last
```

### Updating to a newer version

Your data is kept. Stop all windows, make a backup (section 11), and copy the new files over the old ones, except `server\.env` and
`server\uploads`. Then, in the project folder:

```
psql -U postgres -d shop -v ON_ERROR_STOP=1 -f database/update-existing-database.sql
```

It adds only what is missing, so it does no harm to run it twice. Run `npm install` again in `server`, `client` and `admin`, and start.
Never run file 1 on a database that already holds your shop.
