// Puts the newest products of the shop on the cards. A group without products, or a shop that cannot be reached, keeps the cards of index.html.
(() => {
  const SHOP = 'https://shop.prahardrones.in', API = '/api/v1'; // the web server passes these two addresses on to the shop, see deploy/Caddyfile
  const rupees = (v) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(v).replace(/\.00$/, '');
  const make = (tag, props = {}, ...children) => { const el = Object.assign(document.createElement(tag), props); el.append(...children); return el; };

  function card(p) {
    const img = p.image ? make('img', { src: `${API}/files/${p.image}`, alt: '', loading: 'lazy' }) : make('img', { src: 'logo.png', alt: '', className: 'logo' });
    const price = make('span', { className: 'price' }, (p.price_from !== p.price_to ? 'from ' : '') + rupees(p.price_from));
    if (p.on_sale && p.price_from === p.price_to && Number(p.list_price_from) > Number(p.price_from)) price.append(make('s', {}, rupees(p.list_price_from)));
    return make('li', {}, make('a', { className: 'card', href: `${SHOP}/products/${encodeURIComponent(p.slug)}` },
      make('span', { className: 'picture' }, img),
      make('span', { className: 'about' }, make('strong', {}, p.name), ...(p.in_stock ? [] : [make('small', {}, 'Out of stock')]), price)));
  }

  document.querySelectorAll('[data-category]').forEach(async (list) => {
    try {
      const res = await fetch(`${API}/products?limit=6&category=${list.dataset.category}`, { credentials: 'omit' });
      if (!res.ok) return;
      const { items } = await res.json();
      if (items?.length) list.replaceChildren(...items.map(card));
    } catch { /* keep the cards that are there */ }
  });
})();
