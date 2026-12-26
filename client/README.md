# Storefront (React + Vite)

Connects to the API in `../server`. The look is a placeholder; the connection is meant to stay.

## Start

1. Set up `../server` as its README says. For something to look at, load the demo products there:
   `psql -U postgres -d your_db -v ON_ERROR_STOP=1 -f db/seed-demo.sql`
2. Run the API and the worker (`npm run dev` and `npm run worker` in `../server`).
3. Here: `npm install`, `npm run dev`, then open http://localhost:5173

Sign-up codes appear in the worker's terminal until SES is set up.

## Changing the UI

| Keep | Free to replace |
|---|---|
| `src/api/client.js`: the only file that calls `fetch` | `src/pages/*`, `src/components/*`: plain screens that show how the hooks are used |
| `src/api/hooks.js`: one hook for everything the API offers customers | `src/styles.css`: all of the styling |
| `src/api/cashfree.js`: opens the payment window | |

```jsx
const { data: cart, isPending, error } = useCart();
const add = useSetCartItem();
<button disabled={add.isPending} onClick={() => add.mutate({ variantId: 2, qty: 1 })}>Add</button>
```

Keep in a new design:

- Money is a string: show it with `<Money>`, never calculate with it. The server works out all totals.
- After paying, trust `order.status`, not the payment window.
- The address `/orders/:id` must stay: Cashfree sends customers back to it, and the page then calls `useVerifyPayment`.
- States come from `useRegions`: the tax depends on their exact spelling.
- Show `error.message` (`<ErrorBox>`): the server's messages are written for customers.

## Going live

`npm run build` makes `dist/`. The web server should send unknown addresses to `index.html` and pass `/api` on to the API. Then no
settings are needed. If the API has its own address, see `.env.example`. On the server, set `SHOP_URL` and `CORS_ORIGINS` to the shop's address.
