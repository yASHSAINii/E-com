# The front page, prahardrones.in

One page with a 3D drone. It links to the shop at shop.prahardrones.in.

- **See it:** open `public/index.html` in a browser.
- **Put it online:** upload everything in `public/`. It needs no server and no database.
- **Change words and products:** `public/index.html`. A product group links to `?category=` and the slug of the category in the admin panel.
- **When the shop is online:** in `public/index.html`, change `data-shop="soon"` to `data-shop="open"`. Until then the shop links lead to the contact details.
- **Change the drone or the cursor:** `src/scene.js`, then `npm install` and `npm run build` in this folder.
