import { useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { api, fileUrl, upload, useCan, useGet, useSend } from '../api.js';
import { Badge, Do, ErrorBox, Facts, FileButton, ListPage, Loaded, Modal, Money, NameOf, OnOff, Pager, Picker, PICTURE_TYPES, RecordForm, Table, UserLink, When, words } from '../ui.jsx';

export const slugOf = (name) => name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const PRODUCT = [
  { name: 'name', required: true, max: 255 }, { name: 'slug', label: 'Web address', max: 280, help: 'Such as cotton-shirt. Left empty, it is made from the name.' },
  { name: 'category_id', label: 'Category', from: '/categories', none: 'None' }, { name: 'description', type: 'textarea', max: 50000 },
  { name: 'hsn_code', label: 'HSN code', input: { pattern: '\\d{4}|\\d{6}|\\d{8}', title: '4, 6 or 8 digits' } }, { name: 'tax_class', max: 30, help: 'Only if it is not taxed at the standard rate' },
  { name: 'meta_title', label: 'Title for search engines', max: 255 }, { name: 'meta_description', label: 'Description for search engines', type: 'textarea', rows: 2, max: 500 },
  { name: 'status', label: 'Visible in the shop', type: 'flag' },
];
// ---- The description: plain text in which a line "[picture 12]" stands for the product's picture 12 ----
const pictureIds = (text) => [...(text ?? '').matchAll(/\[picture (\d+)\]/gi)].map((m) => Number(m[1]));
/** The same as in the shop: client/src/pages/shop.jsx */
function Description({ text, images }) {
  return (text ?? '').split(/\s*\[picture (\d+)\]\s*/i).map((part, i) => {
    if (i % 2 === 0) return part && <p key={i} className="pre">{part}</p>;
    const image = images.find((x) => x.id === Number(part));
    return image ? <img key={i} className="inline" src={fileUrl(image.file_path)} alt={image.alt_text ?? ''} />
      : <p key={i} className="muted">Picture {part} does not exist. Customers see nothing here.</p>;
  });
}
function DescriptionField({ p, label, input }) {
  const ref = useRef(), [text, setText] = useState(input.defaultValue), [choose, setChoose] = useState(false);
  const add = useSend((file) => upload(`/products/${p.id}/images`, file, { alt_text: p.name, sort_order: String(p.images.length) }));
  const insert = ({ id }) => {
    const el = ref.current, before = el.value.slice(0, el.selectionStart), after = el.value.slice(el.selectionEnd);
    const start = before && !before.endsWith('\n') ? '\n' : '', end = after.startsWith('\n') ? '' : '\n';
    el.setRangeText(`${start}[picture ${id}]${end}`, el.selectionStart, el.selectionEnd, 'end');
    setText(el.value); setChoose(false); el.focus();
  };
  return (
    <div className="field">
      <label className="field"><span>{label}<small> (optional)</small></span><textarea ref={ref} {...input} rows={9} onInput={(e) => setText(e.target.value)} /></label>
      <div className="row"><button type="button" aria-expanded={choose} onClick={() => setChoose(!choose)}>Insert picture</button><small>It goes where your cursor is.</small></div>
      {choose && <div className="box">
        {p.images.length > 0 && <div className="row">{p.images.map((i) => <button type="button" key={i.id} className="choice" onClick={() => insert(i)}><img className="thumb" src={fileUrl(i.file_path)} alt="" />Picture {i.id}</button>)}</div>}
        <FileButton label="Upload a new one (JPG, PNG or WebP, up to 10 MB)" accept={PICTURE_TYPES} action={add} onFile={(f) => add.mutate(f, { onSuccess: insert })} />
      </div>}
      {pictureIds(text).length > 0 && <details className="box"><summary>Preview</summary><Description text={text} images={p.images} /></details>}
    </div>
  );
}

const VARIANT = [
  { name: 'sku', label: 'SKU', required: true, max: 50 }, { name: 'name', label: 'Variant name', max: 100, help: 'Such as M or Blue. Leave empty when there is only one.' },
  { name: 'attributes', type: 'attributes', help: 'For filters: size=M, colour=blue' }, { name: 'unit_price', label: 'Price with GST', type: 'money', required: true },
  { name: 'sale_price', type: 'money' }, { name: 'sale_starts_at', label: 'Sale starts', type: 'datetime' }, { name: 'sale_ends_at', label: 'Sale ends', type: 'datetime' },
  { name: 'weight_grams', label: 'Weight in grams', type: 'number' }, { name: 'reorder_level', label: 'Warn when stock falls to', type: 'number' },
];
const VISIBLE = { name: 'status', label: 'For sale', type: 'flag' };

export function Products() {
  const can = useCan();
  return <ListPage title="Products" path="/products" actions={can('content') && <Link className="button primary" to="/products/new">New product</Link>}
    filters={{ q: 'Name or exact SKU', status: [['1', 'Visible'], ['0', 'Hidden']] }}
    columns={[['Product', (p) => <Link to={`/products/${p.id}`}>{p.name}</Link>], ['Category', 'category'], ['Variants', 'variants', 'num'], ['In stock', 'stock', 'num'], ['Price from', (p) => <Money value={p.price_from} />, 'num'], ['Status', (p) => <OnOff value={p.status} />]]} />;
}
export function NewProduct() {
  const navigate = useNavigate(), names = VARIANT.map((f) => f.name);
  // The variant's own name would collide with the product's
  const first = VARIANT.map((f) => ({ ...f, name: `v_${f.name}`, label: f.label ?? words(f.name) }));
  const pictures = [{ name: 'main_picture', type: 'pictures', help: 'Shown on the product card and large on the product page. JPG, PNG or WebP, up to 10 MB.' },
    { name: 'more_pictures', type: 'pictures', many: true, help: 'The small ones below it. You can choose several at once.' }];
  const save = useSend(async ({ files, ...b }) => {
    const p = await api.post('/products', b), failed = [];
    for (const [i, file] of files.entries()) { // one by one, so they keep their order
      await upload(`/products/${p.id}/images`, file, { alt_text: p.name, sort_order: String(i) }).catch((err) => failed.push(`${file.name}: ${err.message}`));
    }
    return { id: p.id, failed };
  });
  return (
    <>
      <h1>New product</h1>
      <RecordForm fields={[PRODUCT[0], ...pictures, ...PRODUCT.slice(1), ...first]} action={save} submit="Create" onSubmit={({ main_picture = [], more_pictures = [], ...b }) => {
        const variant = Object.fromEntries(names.filter((n) => `v_${n}` in b).map((n) => [n, b[`v_${n}`]]));
        const product = Object.fromEntries(Object.entries(b).filter(([k]) => !k.startsWith('v_')));
        save.mutate({ slug: slugOf(b.name), ...product, variants: [variant], files: [...main_picture, ...more_pictures] }, { onSuccess: ({ id, failed }) => navigate(`/products/${id}`, { state: { failed } }) });
      }} />
      <p className="muted">Next you can put pictures inside the description, and add more variants and the opening stock.</p>
    </>
  );
}

export function Product() {
  const { id } = useParams();
  return <Loaded query={useGet(`/products/${id}`)}>{(p) => <ProductDetails p={p} />}</Loaded>;
}
function ProductDetails({ p }) {
  const can = useCan(), write = can('content') && !p.deleted_at, finance = can('finance'), navigate = useNavigate(), failed = useLocation().state?.failed;
  const [open, setOpen] = useState(null), close = () => setOpen(null);
  const save = useSend((b) => api.patch(`/products/${p.id}`, b)), remove = useSend(() => api.delete(`/products/${p.id}`)), dropVariant = useSend((id) => api.delete(`/variants/${id}`));
  const [forVariant, setForVariant] = useState('');
  const productFields = PRODUCT.map((f) => (f.name === 'slug' || f.name === 'tax_class' ? { ...f, required: true, help: undefined } : f.name === 'description' ? { ...f, Field: DescriptionField, p } : f));
  const addImage = useSend((file) => upload(`/products/${p.id}/images`, file, { alt_text: p.name, variant_id: forVariant, sort_order: String(p.images.length) })), dropImage = useSend((id) => api.delete(`/images/${id}`));
  return (
    <>
      <div className="head"><h1>{p.name} {p.deleted_at ? <Badge>discontinued</Badge> : <OnOff value={p.status} />}</h1>
        {write && <div className="row"><button onClick={() => setOpen({ product: true })}>Edit</button><Do action={remove} ask={`Discontinue ${p.name}? It disappears from the shop for good.`} onDone={() => navigate('/products')}>Discontinue</Do></div>}</div>
      {failed?.length > 0 && <div className="error" role="alert">The product was created, but these pictures could not be added: <ul>{failed.map((x) => <li key={x}>{x}</li>)}</ul></div>}
      <ErrorBox error={remove.error ?? dropVariant.error ?? dropImage.error} />
      <Facts items={[['Category', <NameOf key="c" path="/categories" id={p.category_id} />], ['Web address', p.slug], ['HSN code', p.hsn_code], ['Tax class', p.tax_class]]} />
      <Description text={p.description} images={p.images} />

      <div className="head"><h2>Variants</h2>{write && <button onClick={() => setOpen({ variant: {} })}>Add a variant</button>}</div>
      <Table rows={p.variants} columns={[['SKU', 'sku'], ['Name', 'name'], ['Price', (v) => <Money value={v.unit_price} />, 'num'], ['Sale price', (v) => <Money value={v.sale_price} />, 'num'], ['Cost', (v) => <Money value={v.cost_price} />, 'num'], ['In stock', 'qty_on_hand', 'num'], ['Status', (v) => <OnOff value={v.status} />],
        ['', (v) => <span className="row"><button onClick={() => setOpen({ stock: v })}>Stock</button>{write && <><button onClick={() => setOpen({ variant: v })}>Edit</button><Do action={dropVariant} with={v.id} ask={`Discontinue ${v.sku}?`}>Discontinue</Do></>}</span>]]} />

      <h2>Pictures</h2>
      <div className="row">{p.images.map((i) => <figure key={i.id}><img className="thumb" src={fileUrl(i.file_path)} alt={i.alt_text ?? ''} />
        <figcaption>Picture {i.id} {p.variants.find((v) => v.id === i.variant_id)?.name} {write && <Do action={dropImage} with={i.id} ask={pictureIds(p.description).includes(i.id) ? 'Delete this picture? It is also in the description and disappears there too.' : 'Delete this picture?'}>Delete</Do>}</figcaption></figure>)}</div>
      {write && <div className="row">
        {p.variants.length > 1 && <label className="field"><span>The next picture shows</span><select value={forVariant} onChange={(e) => setForVariant(e.target.value)}><option value="">All variants</option>{p.variants.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label>}
        <FileButton label="Add a picture (JPG, PNG or WebP, up to 10 MB)" accept={PICTURE_TYPES} action={addImage} onFile={(f) => addImage.mutate(f)} /></div>}

      <Related p={p} write={write} />

      {open?.product && <Modal title="Edit product" onClose={close}><RecordForm record={p} fields={productFields} action={save} onDone={close} /></Modal>}
      {open?.variant && <Modal title="Variant" onClose={close}><VariantForm productId={p.id} v={open.variant.id ? open.variant : undefined} onDone={close} /></Modal>}
      {open?.stock && <Modal title={`Stock of ${open.stock.sku}`} onClose={close}><Stock id={open.stock.id} finance={finance && !p.deleted_at} /></Modal>}
    </>
  );
}
function VariantForm({ productId, v, onDone }) {
  const save = useSend((b) => (v ? api.patch(`/variants/${v.id}`, b) : api.post(`/products/${productId}/variants`, b)));
  const required = ['name', 'reorder_level']; // stored values that cannot be emptied
  return <RecordForm record={v} fields={[...VARIANT.map((f) => (v && required.includes(f.name) ? { ...f, required: true } : f)), VISIBLE]} action={save} onDone={onDone} />;
}
function Stock({ id, finance }) {
  const [page, setPage] = useState(1), list = useGet(`/variants/${id}/stock-movements?page=${page}`), add = useSend((b) => api.post(`/variants/${id}/stock-movements`, b));
  return (
    <>
      {add.data && <p role="status">Now in stock: <b>{add.data.qty_on_hand}</b></p>}
      <Loaded query={list}>{(d) => <><Table rows={d.items} empty="No stock yet." columns={[['When', (m) => <When value={m.created_at} />], ['Change', (m) => (m.delta > 0 ? `+${m.delta}` : m.delta), 'num'], ['Why', (m) => (m.order_id ? <Link to={`/orders/${m.order_id}`}>{words(m.reason)}</Link> : words(m.reason))], ['Cost each', (m) => <Money value={m.unit_cost} />, 'num'], ['By', (m) => <UserLink id={m.user_id} />]]} /><Pager data={d} onPage={setPage} /></>}</Loaded>
      {finance && <><h3>Change the stock</h3><p className="muted">Goods from a supplier come in through a purchase order.</p>
        <RecordForm action={add} submit="Save" onSubmit={(b, o) => add.mutate({ ...b, delta: b.reason === 'damage' ? -Math.abs(b.delta) : b.delta }, o)}
          fields={[{ name: 'reason', required: true, options: [['opening', 'Opening stock'], ['adjustment', 'Correction after counting'], ['damage', 'Damaged or lost']] }, { name: 'delta', label: 'How many', type: 'number', required: true, help: 'For a correction, -2 means two fewer.' }, { name: 'unit_cost', label: 'What one cost us, without GST', type: 'decimal', help: 'Needed for opening stock' }]} /></>}
    </>
  );
}
function Related({ p, write }) {
  const save = useSend((related) => api.put(`/products/${p.id}/related`, { related }));
  const list = p.related.map(({ related_id, kind }) => ({ related_id, kind }));
  if (!list.length && !write) return null;
  return (
    <>
      <h2>Related products</h2>
      {list.map((r) => <div key={r.related_id} className="row"><RelatedName id={r.related_id} /> <Badge>{r.kind}</Badge>{write && <Do action={save} with={list.filter((x) => x !== r)}>Remove</Do>}</div>)}
      {write && <Picker path="/products" label="Add a product (search by name)" text={(x) => x.name} onPick={(x) => x.id !== p.id && !list.some((r) => r.related_id === x.id) && save.mutate([...list, { related_id: x.id }])} />}
      <ErrorBox error={save.error} />
    </>
  );
}
export const RelatedName = ({ id }) => <Link to={`/products/${id}`}>{useGet(`/products/${id}`).data?.name ?? `#${id}`}</Link>;

// ---- Purchase orders ----
export const PurchaseOrders = () => (
  <ListPage title="Purchase orders" path="/purchase-orders" actions={<Link className="button primary" to="/purchase-orders/new">New purchase order</Link>}
    filters={{ status: ['draft', 'ordered', 'partially_received', 'received', 'cancelled'] }}
    columns={[['Number', (o) => <Link to={`/purchase-orders/${o.id}`}>{o.po_no}</Link>], ['Supplier', 'supplier'], ['Status', (o) => <Badge>{o.status}</Badge>], ['Expected', 'expected_on'], ['Created', (o) => <When value={o.created_at} />]]} />
);
export function NewPurchaseOrder() {
  const navigate = useNavigate(), save = useSend((b) => api.post('/purchase-orders', b));
  const [items, setItems] = useState([]); // { variant_id, name, qty, unit_cost }
  const set = (id, patch) => setItems(items.map((i) => (i.variant_id === id ? { ...i, ...patch } : i)));
  return (
    <>
      <h1>New purchase order</h1>
      <Picker path="/variants" label="Add an item (SKU or name)" text={(v) => `${v.product} ${v.name} (${v.sku}), ${v.qty_on_hand} in stock`}
        onPick={(v) => !items.some((i) => i.variant_id === v.id) && setItems([...items, { variant_id: v.id, name: `${v.product} ${v.name} (${v.sku})`, qty: '1', unit_cost: v.cost_price ?? '' }])} />
      <Table rows={items} rowKey="variant_id" empty="No items yet." columns={[['Item', 'name'],
        ['Quantity', (i) => <input type="number" min="1" aria-label={`Quantity of ${i.name}`} value={i.qty} onChange={(e) => set(i.variant_id, { qty: e.target.value })} />],
        ['Cost each, without GST', (i) => <input inputMode="decimal" aria-label={`Cost of ${i.name}`} value={i.unit_cost} onChange={(e) => set(i.variant_id, { unit_cost: e.target.value })} />],
        ['', (i) => <button onClick={() => setItems(items.filter((x) => x !== i))}>Remove</button>]]} />
      <RecordForm action={save} submit="Save as draft" onSubmit={(b) => save.mutate({ ...b, items: items.map(({ variant_id, qty, unit_cost }) => ({ variant_id, qty: Number(qty), unit_cost: String(unit_cost).trim() })) }, { onSuccess: (o) => navigate(`/purchase-orders/${o.id}`) })}
        fields={[{ name: 'supplier_id', label: 'Supplier', from: '/suppliers', required: true }, { name: 'currency', required: true, value: 'INR', max: 3 }, { name: 'recoverable_tax', label: 'GST on it that you can claim back', type: 'money' }, { name: 'expected_on', label: 'Expected on', type: 'date' }]} />
    </>
  );
}
export function PurchaseOrder() {
  const { id } = useParams();
  return <Loaded query={useGet(`/purchase-orders/${id}`)}>{(o) => <PoDetails o={o} />}</Loaded>;
}
function PoDetails({ o }) {
  const status = useSend((s) => api.post(`/purchase-orders/${o.id}/status`, { status: s })), receive = useSend((items) => api.post(`/purchase-orders/${o.id}/receive`, { items }));
  const [counts, setCounts] = useState({}); // item id -> what arrived now; the rest of the order if not typed
  const coming = ['ordered', 'partially_received'].includes(o.status), money = (v) => <Money value={v} currency={o.currency} />;
  const now = (i) => counts[i.id] ?? String(i.qty - i.received_qty);
  const arrived = o.items.map((i) => ({ item_id: i.id, qty: Number(now(i)) })).filter((i) => i.qty > 0);
  return (
    <>
      <h1>{o.po_no} <Badge>{o.status}</Badge></h1>
      <div className="row">
        {o.status === 'draft' && <Do className="primary" action={status} with="ordered">Mark as ordered</Do>}
        {['draft', 'ordered'].includes(o.status) && <Do action={status} with="cancelled" ask="Cancel this purchase order?">Cancel</Do>}
        {o.status === 'partially_received' && <Do action={status} with="received" ask="Close it? The missing goods can then no longer be received.">The rest will not come</Do>}
      </div>
      <Facts items={[['Supplier', o.supplier], ['Expected', o.expected_on], ['Ordered', <When key="o" value={o.ordered_at} />], ['GST to claim back', money(o.recoverable_tax)]]} />
      <Table rows={o.items} columns={[['SKU', 'sku'], ['Ordered', 'qty', 'num'], ['Received', 'received_qty', 'num'], ['Cost each', (i) => money(i.unit_cost), 'num'],
        ...(coming ? [['Arrived now', (i) => (i.received_qty < i.qty ? <input type="number" min="0" max={i.qty - i.received_qty} aria-label={`Arrived of ${i.sku}`} value={now(i)} onChange={(e) => setCounts({ ...counts, [i.id]: e.target.value })} /> : 'complete')]] : [])]} />
      {coming && arrived.length > 0 && <Do className="primary" action={receive} with={arrived} onDone={() => setCounts({})}>Add to stock</Do>}
      <ErrorBox error={status.error ?? receive.error} />
    </>
  );
}
