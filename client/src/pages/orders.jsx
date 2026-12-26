import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useAddresses, useCancelOrder, useCart, useCreateReturn, useInvoice, useOrder, useOrders, usePayOrder, usePlaceOrder, usePreviewDiscount, useRedeemGiftCard,
  useReturnFee, useReturns, useShippingQuotes, useVerifyPayment } from '../api/hooks.js';
import { AddressForm, AddressText } from '../components/AddressForm.jsx';
import { Badge, DateText, ErrorBox, Field, Form, Loaded, Money, Pager } from '../components/ui.jsx';

export function Checkout() {
  const cart = useCart(), addresses = useAddresses();
  const [picked, setPicked] = useState({}); // { address, method }
  const [adding, setAdding] = useState(false);
  const address = addresses.data?.find((a) => a.id === picked.address) ?? addresses.data?.[0]; // the default one comes first
  const quotes = useShippingQuotes(address?.country_code);
  const method = quotes.data?.find((m) => m.method_id === picked.method) ?? quotes.data?.[0];
  const preview = usePreviewDiscount(), place = usePlaceOrder(), navigate = useNavigate();
  const pick = (p) => { setPicked({ ...picked, ...p }); preview.reset(); }; // the discount depends on both

  // Worked out for the cart as it was then; the cart may have changed in another tab
  const discount = preview.data?.subtotal === cart.data?.subtotal && preview.data?.shipping_fee === method?.fee ? preview.data : undefined;
  const order = (b) => place.mutate({
    shipping_address_id: address.id, shipping_method_id: method.method_id, expected_subtotal: cart.data.subtotal,
    discount_code: discount && preview.variables.code, gstin: b.gstin,
  }, { onSuccess: (o) => navigate(`/orders/${o.id}`, { replace: true }) });

  return (
    <>
      <h1>Checkout</h1>
      <Loaded query={cart}>{(c) => (!c.can_checkout && !place.isPending && !place.isSuccess ? <p>Please <Link to="/cart">check your cart</Link> first.</p> : (
        <Loaded query={addresses}>{(list) => (
          <>
            <h2>Deliver to</h2>
            {list.map((a) => (
              <label key={a.id} className="check box"><input type="radio" name="address" checked={a.id === address?.id} onChange={() => pick({ address: a.id })} /> <span><AddressText a={a} /></span></label>
            ))}
            {adding || list.length === 0 ? <AddressForm onDone={(a) => { setAdding(false); pick({ address: a.id }); }} /> : <button onClick={() => setAdding(true)}>Add an address</button>}

            {address && (
              <>
                <h2>Delivery</h2>
                <Loaded query={quotes}>{(q) => (q.length === 0 ? <p>We cannot deliver this order to this address.</p> : q.map((m) => (
                  <label key={m.method_id} className="check box"><input type="radio" name="method" checked={m.method_id === method?.method_id} onChange={() => pick({ method: m.method_id })} /> {m.name}: <Money value={m.fee} /></label>
                )))}</Loaded>
              </>
            )}

            {method && (
              <>
                <h2>Your order</h2>
                <Form action={preview} submit="Apply code" onSubmit={(b) => b.code && preview.mutate({ code: b.code, country: address.country_code, shipping_method_id: method.method_id })}>
                  <Field label="Discount code" name="code" maxLength={50} />
                </Form>
                <table><tbody>
                  <tr><td>Items</td><td><Money value={c.subtotal} /></td></tr>
                  <tr><td>Delivery</td><td><Money value={method.fee} /></td></tr>
                  {discount && <tr><td>Discount</td><td>−<Money value={discount.discount} /></td></tr>}
                  {discount && <tr><th>Total</th><th><Money value={discount.total} /></th></tr>}
                </tbody></table>
                <p><small>Prices include GST.</small></p>
                <Form action={place} submit="Place order" onSubmit={order}><Field label="GSTIN (only for businesses)" name="gstin" minLength={15} maxLength={15} /></Form>
                {['PRICE_CHANGED', 'OUT_OF_STOCK'].includes(place.error?.code) && <p>The cart has been updated: <Link to="/cart">have a look</Link>.</p>}
              </>
            )}
          </>
        )}</Loaded>
      ))}</Loaded>
    </>
  );
}

export function Orders() {
  const [page, setPage] = useState(1);
  return (
    <>
      <h1>Your orders</h1>
      <Loaded query={useOrders(page)}>{(d) => (
        <>
          {d.items.length === 0 && <p>No orders yet.</p>}
          {d.items.map((o) => (
            <Link key={o.id} to={`/orders/${o.id}`} className="row box">
              <strong className="grow">{o.order_no}</strong><DateText value={o.created_at} /><span>{o.units} item(s)</span><Money value={o.total} currency={o.currency} /><Badge>{o.customer_state === 'confirmed' ? o.status : o.customer_state}</Badge>
            </Link>
          ))}
          <Pager data={d} onPage={setPage} />
        </>
      )}</Loaded>
    </>
  );
}

export function Order() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const [wasPaying, setWasPaying] = useState(false);
  const order = useOrder(id, { poll: wasPaying });
  const verify = useVerifyPayment(id);
  // Cashfree sent the customer back to this page (some banks redirect even from the window)
  const returned = params.get('cashfree_order_id');
  const { mutate } = verify;
  useEffect(() => {
    if (!returned) return;
    setWasPaying(true);
    mutate(returned);
    setParams({}, { replace: true });
  }, [returned, mutate, setParams]);

  return (
    <Loaded query={order}>{(o) => (
      <>
        <h1>{o.order_no} <Badge>{o.customer_state === 'confirmed' ? o.status : o.customer_state}</Badge></h1>
        <p>Ordered on <DateText value={o.created_at} />. Payment: <Badge>{o.payment_status}</Badge></p>
        {o.show_confirmation && o.status === 'confirmed' && <p role="status" className="ok">Thank you! Your order is confirmed.</p>}
        <ErrorBox error={verify.error} />
        {o.status === 'pending' && <Pay order={o} wasPaying={wasPaying} onPaying={() => setWasPaying(true)} />}
        <table>
          <tbody>
            {o.items.map((i) => <tr key={i.id}><td>{i.qty} × {i.product_name}</td><td><Money value={i.line_total} currency={o.currency} /></td></tr>)}
            <tr><td>Delivery</td><td><Money value={o.shipping_fee} currency={o.currency} /></td></tr>
            {Number(o.discount) > 0 && <tr><td>Discount</td><td>−<Money value={o.discount} currency={o.currency} /></td></tr>}
            <tr><th>Total</th><th><Money value={o.total} currency={o.currency} /></th></tr>
            <tr><td>of which GST</td><td><Money value={o.tax} currency={o.currency} /></td></tr>
          </tbody>
        </table>
        <p>Delivery to: <AddressText a={o.shipping_address} /></p>
        {o.shipments.map((s) => <p key={s.id}>Parcel with {s.courier} {s.tracking_no}: <Badge>{s.status}</Badge> <DateText value={s.delivered_at ?? s.shipped_at} /></p>)}
        {o.refunds.map((r) => <p key={r.id}>Refund of <Money value={r.amount} currency={o.currency} />: <Badge>{r.status}</Badge></p>)}
        {o.invoice_no && <p><Link to={`/orders/${o.id}/invoice`}>Invoice {o.invoice_no}</Link></p>}
        {['shipped', 'delivered', 'returned'].includes(o.status) && <Returns order={o} />}
        <p><Link to={`/account/tickets?order=${o.id}`}>Get help with this order</Link></p>
      </>
    )}</Loaded>
  );
}

function Pay({ order, wasPaying, onPaying }) {
  const pay = usePayOrder(order.id), gift = useRedeemGiftCard(order.id), cancel = useCancelOrder(order.id);
  return (
    <section className="box">
      <p>Please pay before <DateText value={order.expires_at} />, or the order is cancelled.{Number(order.amount_received) > 0 && <> Already paid: <Money value={order.amount_received} currency={order.currency} />.</>}</p>
      <div className="row">
        <button disabled={pay.isPending} onClick={() => pay.mutate(undefined, { onSettled: onPaying })}>{pay.isPending ? 'Please wait…' : 'Pay now'}</button>
        {order.payment_status === 'unpaid' && <button disabled={cancel.isPending || pay.isPending} onClick={() => window.confirm('Cancel this order?') && cancel.mutate()}>Cancel order</button>}
      </div>
      <ErrorBox error={pay.error ?? cancel.error} />
      {pay.error?.code === 'PHONE_NEEDED' && <Link to="/account">Add your mobile number</Link>}
      {wasPaying && !pay.isPending && <p role="status">We have not received a payment yet. If you did pay, this page updates by itself in a moment; please do not pay twice.</p>}
      <Form action={gift} submit="Use gift card" onSubmit={(b) => gift.mutate(b.code)}><Field label="Gift card code" name="code" required autoComplete="off" /></Form>
    </section>
  );
}

const REASONS = { damaged: 'It is damaged', defective: 'It does not work', wrong_item: 'You sent the wrong item', not_as_described: 'It is not as described', changed_mind: 'I changed my mind', other: 'Something else' };

function Returns({ order }) {
  const returns = useReturns(order.id), create = useCreateReturn(order.id);
  const [open, setOpen] = useState(false), [reason, setReason] = useState('');
  const fee = useReturnFee(order.id, reason);
  // How many of each line are not in a return yet
  const taken = (itemId) => (returns.data ?? []).filter((r) => !['rejected', 'cancelled'].includes(r.status))
    .flatMap((r) => r.items ?? []).filter((i) => i.order_item_id === itemId).reduce((n, i) => n + i.qty, 0);
  const left = order.items.map((i) => ({ ...i, left: i.qty - taken(i.id) })).filter((i) => i.left > 0);
  const send = (b) => create.mutate({
    reason, note: b.note, items: left.map((i) => ({ order_item_id: i.id, qty: Number(b[`qty_${i.id}`] ?? 0) })).filter((i) => i.qty > 0),
  }, { onSuccess: () => { setOpen(false); setReason(''); } });
  return (
    <section>
      <h2>Returns</h2>
      <Loaded query={returns}>{(list) => (
        <>
          {list.map((r) => <p key={r.id}>{r.rma_no}: <Badge>{r.status}</Badge> {REASONS[r.reason]}, return fee <Money value={r.return_fee} currency={order.currency} /></p>)}
          {!open && left.length > 0 && <button onClick={() => setOpen(true)}>Return something</button>}
          {open && (
            <Form action={create} submit="Request return" onSubmit={send}>
              {left.map((i) => <Field key={i.id} label={`${i.product_name}: how many? (up to ${i.left})`} name={`qty_${i.id}`} type="number" min="0" max={i.left} defaultValue={left.length === 1 ? 1 : 0} />)}
              <Field label="Reason" as="select" required value={reason} onChange={(e) => setReason(e.target.value)}>
                <option value="">Choose…</option>{Object.entries(REASONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </Field>
              {fee.data != null && <p>Return fee, taken off your refund: <Money value={fee.data} currency={order.currency} /></p>}
              <Field label="Anything we should know? (optional)" as="textarea" name="note" maxLength={2000} />
            </Form>
          )}
        </>
      )}</Loaded>
    </section>
  );
}

export function Invoice() {
  const { id } = useParams();
  return (
    <Loaded query={useInvoice(id)}>{(v) => (
      <article>
        <button className="no-print" onClick={() => window.print()}>Print or save as PDF</button>
        <h1>Tax invoice {v.invoice_no}</h1>
        <p><DateText value={v.issued_at} /></p>
        <p><b>{v.seller_name}</b><br />{v.seller_address}<br />GSTIN: {v.seller_gstin}</p>
        <p>Billed to: <AddressText a={v.billing_address} />{v.billing_address.gstin && <> GSTIN: {v.billing_address.gstin}</>}</p>
        <p>Delivered to: <AddressText a={v.shipping_address} />. Place of supply: {v.place_of_supply}</p>
        <table>
          <thead><tr><th>Item</th><th>HSN</th><th>Qty</th><th>Price</th><th>Discount</th><th>Taxable</th><th>GST</th><th>Amount</th></tr></thead>
          <tbody>{v.lines.map((l, i) => (
            <tr key={i}><td>{l.name}</td><td>{l.hsn}</td><td>{l.qty}</td>{[l.price, l.discount, l.taxable].map((x, k) => <td key={k}><Money value={x} currency={v.currency} /></td>)}
              <td><Money value={l.tax} currency={v.currency} /> ({l.tax_rate}%)</td><td><Money value={l.amount} currency={v.currency} /></td></tr>
          ))}</tbody>
        </table>
        {v.tax_breakdown.map((t, i) => <p key={i}>{t.name} {t.rate}% on <Money value={t.taxable} currency={v.currency} />: <Money value={t.amount} currency={v.currency} /></p>)}
        <p className="price">Total: <Money value={v.total} currency={v.currency} />, of which GST <Money value={v.tax} currency={v.currency} /></p>
      </article>
    )}</Loaded>
  );
}
