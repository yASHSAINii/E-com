# The front page, prahardrones.in

One page in plain HTML, CSS and JavaScript. It links to the shop at shop.prahardrones.in.

- **See it:** open `public/index.html` in a browser.
- **Put it online:** upload everything in `public/`. It needs no build step. For the live product cards the web server
  passes two addresses on to the shop, see `../deploy/Caddyfile`.
- **Change words:** `public/index.html`.
- **Product cards:** each group shows the six newest products of its category in the shop, with picture and price. The category's slug
  in the admin panel must be `drones`, `batteries` or `parts`. While a category has no products, or when the page is opened as a file,
  the cards written in `index.html` are shown: kinds of products, without prices. Their pictures are in `public/products/`.
- **Particles:** `public/scene.js` moves and lights them, `public/models.js` holds the 3D models they form. A section says which
  model it wants with `<div class="stage" data-model="...">`.
- **Instagram and LinkedIn cards:** in the contact section of `public/index.html`, one `<iframe>` per post. The comment there says where
  the address comes from. Several posts in one card can be swiped sideways. The LinkedIn post
  stays empty when the page is opened as a file: it needs a web address.
