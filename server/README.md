# E-commerce API (Express + PostgreSQL)

The backend of the PERN app. Needs Node 20.12+ and PostgreSQL 13+ with `db/schema.sql` already loaded.
`db/schema.sql` is an unchanged copy, used by the tests.

## Setup

1. `npm install`
2. Create the three database logins, once, as the schema owner:
   `psql -U postgres -d your_db -v customer_pw=... -v staff_pw=... -v service_pw=... -f db/create-logins.sql`
3. Update the database, now and after every new version: `psql -U postgres -d your_db -v ON_ERROR_STOP=1 -f ../database/update-existing-database.sql`
4. Copy `.env.example` to `.env` and fill it in.
5. First admin: `npm run create-admin -- you@example.com First Last`
6. Start **both**, in two terminals: `npm run dev` (API, port 4000) and `npm run worker` (mails and scheduled jobs).

Without `SES_REGION` the worker prints mails, login codes included, in its terminal. The same goes for WhatsApp.

To try things out, `db/seed-demo.sql` adds demo products, tax and delivery fees. The React storefront is in `../client`, the admin panel in `../admin`.

Before the first order, set up in the admin API: tax rates, a shipping method with a rate, a product with variants, and its
opening stock. Before the first invoice: `PATCH /admin/company-settings`.

## How it works

| Pool (`src/db.js`) | Login | Used for |
|---|---|---|
| `asCustomer(req, fn)` | `web_customer` | storefront; the database shows only the signed-in customer's rows |
| `asStaff(req, fn)` | `web_admin` | admin panel; the database checks the role |
| `asService(fn)` | `web_service` | login, webhooks, jobs. **Sees everything: check ownership yourself** |

Each runs `fn` in one transaction. Prefer the first two. The server refuses to start with a superuser or the schema owner, because
those silently skip row level security. Stock, tax, totals, order status and the books are kept by database triggers: never write them.

- Money is a string (`"1180.00"`), in JSON too. Do not calculate with it as a float.
- Errors: `{ "error": { "code", "message", "details" } }`. `BUSINESS_RULE` messages come from the schema and can be shown to the user.
- Lists: `?page=1&limit=20` gives `{ items, page, limit, total }`.
- Sessions are httpOnly cookies. In React: `fetch(url, { credentials: 'include' })`, and add its origin to `CORS_ORIGINS`.

## Cashfree, SES and WhatsApp

**Cashfree.** Put the sandbox keys in `.env`. In the dashboard add the webhook `https://<api>/api/v1/webhooks/cashfree`
for payment and refund events. In React:

```js
import { load } from '@cashfreepayments/cashfree-js';
const s = await post(`/orders/${id}/cashfree`);               // { payment_session_id, cashfree_order_id, mode }
const cashfree = await load({ mode: s.mode });
await cashfree.checkout({ paymentSessionId: s.payment_session_id, redirectTarget: '_modal' });
const order = await post(`/orders/${id}/cashfree/verify`, { cashfree_order_id: s.cashfree_order_id });
```

Show the result from `order.status`, never from what the checkout window says. With a redirect instead of `_modal` the customer
returns to `SHOP_URL/orders/<id>?cashfree_order_id=...`; call `verify` there. A mobile number is needed: error `PHONE_NEEDED`.

**SES.** Verify your domain in SES, and ask AWS to take the account out of the SES sandbox: until then it only sends to
verified addresses. `MAIL_FROM` must use that domain. The IAM user or role needs `ses:SendEmail`.

**WhatsApp.** Only customers who sent `whatsapp_opt_in: true` (at sign-up or `PATCH /me`) get messages; replying STOP ends them.
Webhook: `https://<api>/api/v1/webhooks/whatsapp`, field `messages`. Submit these templates in WhatsApp Manager,
category Utility, with exactly these names and numbers of variables:

| Name | Body |
|---|---|
| `order_confirmed` | Hi {{1}}, your order {{2}} for {{3}} is confirmed. We will tell you when it ships. |
| `order_shipped` | Hi {{1}}, your order {{2}} is on its way with {{3}}. Tracking number: {{4}}. Thank you for shopping with us. |
| `order_delivered` | Hi {{1}}, your order {{2}} was delivered. We hope you like it. |
| `refund_sent` | Hi {{1}}, we have refunded {{2}} for your order {{3}}. It can take a few days to reach your account. |

`/admin/whatsapp-messages?status=failed` shows what did not arrive and why.

## Files

Upload with `multipart/form-data`, the file in the field `file`. Kept in `UPLOAD_DIR`; back it up with the database.

| Upload | Types, size | Who can see it |
|---|---|---|
| `POST /admin/products/:id/images` (+ `alt_text`, `variant_id`, `sort_order`) | jpg png webp, 10 MB | everybody |
| `POST /me/reviews/:id/media`, 5 at most, before moderation | also mp4, 25 MB | its author; everybody once approved |
| `POST /me/tickets/:id/media`, `POST /admin/tickets/:id/media` (+ `reply_id`), 20 at most | also pdf, 25 MB | the customer and support |

Show product and review files with `<img src={API + '/files/' + file_path}>`, where `API` ends in `/api/v1`. Ticket files:
`GET /me/tickets/:id/media/:mediaId` (admin: same under `/admin`); moderators: `GET /admin/reviews/:id/media/:mediaId`.
Pictures are turned upright, shrunk to 2000 px and stripped of metadata such as GPS. Videos and PDFs are stored as sent.
With several API servers, or a host without a permanent disk, move `src/services/files.js` to object storage first.

## Storefront: `/api/v1`

| | |
|---|---|
| Auth | `POST /auth/` `register` `verify-email` `resend-code` `login` `logout` `forgot-password` `reset-password` `change-password`; `GET /auth/sessions`, `DELETE /auth/sessions/:id`, `POST /auth/sessions/sign-out-others` (same under `/admin`) |
| Catalogue | `GET /categories`, `/products` (`q category min_price max_price in_stock on_sale attributes sort`), `/products/:slug`, `/products/:id/reviews`, `/regions/IN` |
| Cart (guests too) | `GET /cart`, `PUT` `DELETE /cart/items/:variantId`, `GET /cart/shipping?country=IN`, `POST /cart/discount` |
| Orders | `GET /orders`, `GET /orders/:id`, `POST /orders` (header `Idempotency-Key: <uuid>`), `POST /orders/:id/cancel`, `GET /orders/:id/invoice` |
| Paying | `POST /orders/:id/cashfree`, `/orders/:id/cashfree/verify`, `/orders/:id/gift-card` |
| Returns | `GET` `POST /orders/:id/returns`, `GET /orders/:id/return-fee?reason=` |
| Account | `GET` `PATCH /me`; `/me/addresses` `/me/wishlist` `/me/reviews` `/me/tickets` `/me/notifications` |


## Admin: `/api/v1/admin`

Sign in: `POST /auth/login`, then `POST /auth/verify` with the mailed code (or the authenticator app: `POST /auth/totp`, `/auth/totp/confirm`).

| | |
|---|---|
| People | `/users`, `POST /staff` (invite), `POST /auth/accept-invite`, `POST /users/:id/anonymise`, `/reviews`, `/tickets`, `/whatsapp-messages` |
| Catalogue | `/categories`, `/products`, `/variants?q=`, `/variants/:id`, `/products/:id/images`, `/products/:id/related`, `/discount-codes`, `/templates` |
| Stock | `/variants/:id/stock-movements`, `/suppliers`, `/purchase-orders` (`/:id/status`, `/:id/receive`) |
| Orders | `/orders`, `/orders/:id/status` `/risk` `/invoice` `/invoice.pdf` `/shipments` `/bank-transfer`, `/shipments/:id`, `/returns`, `/return-items/:id` |
| Money | `/refunds` (`/:id/retry`, `/:id/complete`), `/payments/:id/settlement`, `/gift-cards`, `/supplier-payments`, `/expenses`, `/tax-remittances`, `/journal-entries`, `/accounts`, `/accounting-periods` |
| Settings | `/company-settings`, `/shipping-methods`, `/shipping-rates`, `/tax-rates`, `/currency-rates`, `/payment-providers` |
| Reports | `GET /reports` lists them all (`?dir=desc` for the newest first); `/audit-log`; `/system` (is the worker running?), `/error-logs` (`/:id/resolve`), `/email-logs` |

## Tests

`TEST_ADMIN_URL=postgres://postgres:postgres@localhost:5432/postgres npm test`

Creates and drops the database `ecommerce_api_test` and three `test_*` logins. Use a local server, never production.
