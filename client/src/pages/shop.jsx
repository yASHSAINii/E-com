import { useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { fileUrl } from '../api/client.js';
import { useCart, useCategories, useCreateReview, useMe, useMyReviews, useProduct, useProductReviews, useProducts, useRemoveCartItem, useSetCartItem,
  useSetWishlist, useWishlist } from '../api/hooks.js';
import { DateText, ErrorBox, Field, Form, Loaded, Money, Pager, Picture, QtyInput } from '../components/ui.jsx';

const SORTS = { newest: 'Newest', price_asc: 'Price: low to high', price_desc: 'Price: high to low', name: 'Name' };

/** The filters live in the address bar, so links and the back button work. */
export function Products() {
  const [params, setParams] = useSearchParams();
  const filters = Object.fromEntries(params);
  const products = useProducts(filters), categories = useCategories();
  const change = (patch) => setParams(Object.fromEntries(Object.entries({ ...filters, page: '', ...patch }).filter(([, v]) => v !== '')));
  return (
    <>
      <form className="row filters" key={params.toString()} onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); change(Object.fromEntries(f)); }}>
        <input name="q" placeholder="Search" aria-label="Search" defaultValue={filters.q} />
        <input name="min_price" inputMode="decimal" placeholder="Min price" aria-label="Minimum price" defaultValue={filters.min_price} />
        <input name="max_price" inputMode="decimal" placeholder="Max price" aria-label="Maximum price" defaultValue={filters.max_price} />
        <button>Search</button>
        <select aria-label="Category" value={filters.category ?? ''} onChange={(e) => change({ category: e.target.value })}>
          <option value="">All categories</option>
          {categories.data?.map((c) => <option key={c.id} value={c.slug}>{c.name}</option>)}
        </select>
        <select aria-label="Sort" value={filters.sort ?? 'newest'} onChange={(e) => change({ sort: e.target.value })}>
          {Object.entries(SORTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <label className="check"><input type="checkbox" checked={filters.in_stock === 'true'} onChange={(e) => change({ in_stock: e.target.checked ? 'true' : '' })} /> In stock</label>
      </form>
      <ErrorBox error={products.data && products.error} />
      <Loaded query={products}>{(d) => (
        <>
          {d.items.length === 0 && <p>Nothing found.</p>}
          <div className="grid">{d.items.map((p) => (
            <Link key={p.id} to={`/products/${p.slug}`} className="card">
              <Picture path={p.image} alt={p.name} />
              <strong>{p.name}</strong>
              <span>{p.price_from !== p.price_to && 'from '}<Money value={p.price_from} /> {p.on_sale && <em>Sale</em>}</span>
              <small>{!p.in_stock && 'Out of stock '}{p.rating && `★ ${p.rating} (${p.review_count})`}</small>
            </Link>
          ))}</div>
          <Pager data={d} onPage={(page) => change({ page: String(page) })} />
        </>
      )}</Loaded>
    </>
  );
}

export function Product() {
  const { slug } = useParams();
  return <Loaded query={useProduct(slug)}>{(p) => <ProductDetails key={p.id} p={p} />}</Loaded>;
}

function ProductDetails({ p }) {
  const [variantId, setVariantId] = useState((p.variants.find((v) => v.available > 0) ?? p.variants[0])?.id);
  const [qty, setQty] = useState(1);
  const { data: cart } = useCart(), add = useSetCartItem();
  const v = p.variants.find((x) => x.id === variantId);
  const inCart = cart?.items.find((i) => i.variant_id === variantId)?.qty ?? 0;
  return (
    <>
      <div className="split">
        <Gallery key={variantId} images={p.images} first={p.images.findIndex((i) => i.variant_id === variantId)} name={p.name} />
        <div>
          <h1>{p.name}</h1>
          {p.rating && <p>★ {p.rating} ({p.review_count})</p>}
          {v && (
            <>
              <p className="price"><Money value={v.price} /> {v.on_sale && <s><Money value={v.list_price} /></s>}</p>
              {p.variants.length > 1 && (
                <div className="row">{p.variants.map((x) => (
                  <button key={x.id} aria-pressed={x.id === variantId} onClick={() => { setVariantId(x.id); add.reset(); }}>{x.name}</button>
                ))}</div>
              )}
              <p>{v.available <= 0 ? 'Out of stock' : v.available < 10 ? `Only ${v.available} left` : 'In stock'}</p>
              <div className="row">
                <QtyInput value={qty} onChange={setQty} />
                <button disabled={!cart || add.isPending || inCart + qty > v.available} onClick={() => add.mutate({ variantId, qty: inCart + qty })}>Add to cart</button>
                <WishlistButton productId={p.id} />
              </div>
              {v.available > 0 && inCart + qty > v.available && <p>That is more than we have. In your cart: {inCart}.</p>}
              {add.isSuccess && <p role="status">Added. <Link to="/cart">Go to the cart</Link></p>}
              <ErrorBox error={add.error} />
            </>
          )}
        </div>
      </div>
      {p.description && <section className="description"><h2>Description</h2><Description text={p.description} images={p.images} /></section>}
      {p.related.length > 0 && <><h2>You may also like</h2><ul>{p.related.map((r) => <li key={r.id}><Link to={`/products/${r.slug}`}>{r.name}</Link> <Money value={r.price_from} /></li>)}</ul></>}
      <Reviews productId={p.id} />
    </>
  );
}

/** One big picture and the others to choose from. A click on the big one opens it in full. */
function Gallery({ images, first, name }) {
  const [at, setAt] = useState(Math.max(first, 0)), full = useRef();
  const image = images[at] ?? images[0]; // a picture can be deleted while the page is open
  if (!image) return <Picture alt={name} />;
  const alt = image.alt_text ?? name;
  return (
    <div>
      <button type="button" className="zoom" aria-label="Enlarge the picture" onClick={() => full.current.showModal()}><Picture path={image.file_path} alt={alt} /></button>
      {images.length > 1 && <div className="thumbs">{images.map((i, n) => (
        <button type="button" key={i.id} aria-label={`Picture ${n + 1} of ${images.length}`} aria-current={i === image} onClick={() => setAt(n)}><img src={fileUrl(i.file_path)} alt="" loading="lazy" /></button>
      ))}</div>}
      <dialog ref={full} className="full" aria-label={alt} onClick={() => full.current.close()}><button type="button" aria-label="Close">✕</button><img src={fileUrl(image.file_path)} alt={alt} loading="lazy" /></dialog>
    </div>
  );
}

/** Plain text in which "[picture 12]" stands for the product's picture 12. Written in admin/src/pages/products.jsx. */
function Description({ text, images }) {
  return text.split(/\s*\[picture (\d+)\]\s*/i).map((part, i) => {
    if (i % 2 === 0) return part && <p key={i} className="pre">{part}</p>;
    const image = images.find((x) => x.id === Number(part)); // none: it was deleted
    return image && <img key={i} src={fileUrl(image.file_path)} alt={image.alt_text ?? ''} loading="lazy" />;
  });
}

function WishlistButton({ productId }) {
  const { data: me } = useMe(), { data: list } = useWishlist(!!me), set = useSetWishlist(), navigate = useNavigate();
  const on = !!me && !!list?.some((p) => p.id === productId);
  return <button disabled={set.isPending} aria-pressed={on} onClick={() => (me ? set.mutate({ productId, on: !on }) : navigate('/login', { state: { from: window.location.pathname } }))}>{on ? '♥ Saved' : '♡ Save'}</button>;
}

function Reviews({ productId }) {
  const [page, setPage] = useState(1);
  const { data: me } = useMe(), mine = useMyReviews(!!me), create = useCreateReview();
  return (
    <section>
      <h2>Reviews</h2>
      <Loaded query={useProductReviews(productId, page)}>{(d) => (
        <>
          {d.items.length === 0 && <p>No reviews yet.</p>}
          {d.items.map((r) => (
            <article key={r.id} className="box">
              <strong>{'★'.repeat(r.rating)} {r.title}</strong> <small>{r.reviewer}, <DateText value={r.created_at} /> {r.verified_purchase && '· verified purchase'}</small>
              <p className="pre">{r.body}</p>
              <div className="row">{r.media.map((m) => (m.endsWith('.mp4') ? <video key={m} className="thumb" src={fileUrl(m)} controls /> : <img key={m} className="thumb" src={fileUrl(m)} alt="" />))}</div>
              {r.reply_body && <p className="pre"><b>Our answer:</b> {r.reply_body}</p>}
            </article>
          ))}
          <Pager data={d} onPage={setPage} />
        </>
      )}</Loaded>
      {me && mine.data && (mine.data.some((r) => r.product_id === productId)
        ? <p>You reviewed this product. <Link to="/account/reviews">See your reviews</Link></p>
        : (
          <Form action={create} submit="Send review" onSubmit={(b) => create.mutate({ ...b, rating: Number(b.rating), product_id: productId })}>
            <h3>Write a review</h3>
            <Field label="Rating" as="select" name="rating" defaultValue="5">{[5, 4, 3, 2, 1].map((n) => <option key={n}>{n}</option>)}</Field>
            <Field label="Title (optional)" name="title" maxLength={150} />
            <Field label="Your review" as="textarea" name="body" required maxLength={5000} />
          </Form>
        ))}
    </section>
  );
}

export function Cart() {
  const cart = useCart(), set = useSetCartItem(), remove = useRemoveCartItem();
  const busy = set.isPending || remove.isPending;
  return (
    <>
      <h1>Your cart</h1>
      <Loaded query={cart}>{(c) => (c.items.length === 0 ? <p>Your cart is empty. <Link to="/">Keep shopping</Link></p> : (
        <>
          {c.items.map((i) => (
            <div key={i.variant_id} className="row box">
              <span className="grow">
                {i.for_sale ? <Link to={`/products/${i.slug}`}>{i.product_name}{i.variant_name !== 'Default' && ` (${i.variant_name})`}</Link> : 'No longer available: please remove this item'}
                {i.for_sale && !i.enough_stock && <b> Not enough in stock</b>}
              </span>
              {i.for_sale && <><QtyInput value={i.qty} disabled={busy} onChange={(qty) => set.mutate({ variantId: i.variant_id, qty })} /><Money value={i.line_total} currency={c.currency} /></>}
              <button disabled={busy} onClick={() => remove.mutate(i.variant_id)}>Remove</button>
            </div>
          ))}
          <ErrorBox error={set.error ?? remove.error} />
          <p className="price">Subtotal: <Money value={c.subtotal} currency={c.currency} /></p>
          {c.can_checkout ? <Link className="button" to="/checkout">Checkout</Link> : <p>Please change the items marked above before you continue.</p>}
        </>
      ))}</Loaded>
    </>
  );
}
