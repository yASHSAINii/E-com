# Admin panel (React + Vite)

For staff. A separate app from the storefront in `../client`, talking to the same API in `../server`.

## Start

1. The API and the worker must be running (see `../server/README.md`), and `CORS_ORIGINS` in the server's `.env` must contain
   `http://localhost:5174`. Otherwise every change is refused with "This origin is not allowed".
2. The first admin, once, in `../server`: `npm run create-admin -- you@example.com First Last`
3. Here: `npm install`, `npm run dev`, then open http://localhost:5174

Signing in needs a code by email. Until SES is set up it appears in the worker's terminal. An authenticator app (click your name,
top right) replaces these codes. Invite everybody else under *Users and staff*.

## Who can do what

| Role | |
|---|---|
| Support | orders, parcels, returns, tickets, reviews |
| Finance | refunds, bank transfers, stock, purchase orders, expenses, tax and shipping rates, reports |
| Content | products, categories, discount codes, reviews, email templates |
| Admin | everything, plus staff, company details and the audit log |

The menu hides what a role cannot use, but the API and the database are what enforce it.

## An order, step by step

Paid (confirmed) → *Start packing* → *Add a parcel* with the time it was handed over (shipped) → *Issue invoice*, *Download PDF* → *Change* the
parcel, with the time of delivery (delivered). A return: *Approve* → *The goods arrived* → *Restock* or *Scrap* each item → *Finish* → *Refund*.

## Files

- `src/api.js`: the connection. `useGet(path)` reads, `useSend(fn)` changes something and then loads the screen again.
- `src/ui.jsx`: tables, filters, windows and forms. `src/styles.css`: the look, with all colours at the top. `src/icons.jsx`: the icons.
- `src/pages/lists.jsx`: the simple tables, each described in a few lines. `src/Layout.jsx`: the menu.

## Going live

`npm run build` makes `dist/`. Serve it on its own address, such as admin.example.com, send unknown addresses to `index.html`, and pass
`/api` on to the API. Add the address to `CORS_ORIGINS`.
