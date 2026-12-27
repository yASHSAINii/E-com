import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { adminUrl, api, useCan, useGet, useSend } from '../api.js';
import { Badge, Do, ErrorBox, Facts, ListPage, Loaded, localTime, Modal, Money, RecordForm, Table, UserLink, When, words } from '../ui.jsx';

const address = (a) => [a.recipient_name, a.line1, a.line2, a.city, a.state, a.postal_code, a.country_code, a.ph_no].filter(Boolean).join(', ');

export const Orders = () => (
  <ListPage title="Orders" path="/orders"
    filters={{ q: 'Exact order number or email', status: ['pending', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled', 'returned'],
      payment_status: ['unpaid', 'partially_paid', 'paid', 'partially_refunded', 'refunded', 'not_required'], risk_status: ['clear', 'review', 'approved', 'rejected'], invoice: [['missing', 'Shipped without an invoice']] }}
    columns={[['Order', (o) => <Link to={`/orders/${o.id}`}>{o.order_no}</Link>], ['Date', (o) => <When value={o.created_at} />], ['Customer', (o) => <UserLink id={o.user_id}>{o.customer}</UserLink>],
      ['Status', (o) => <Badge>{o.status}</Badge>], ['Payment', (o) => <Badge>{o.payment_status}</Badge>], ['Fraud check', (o) => (o.risk_status === 'clear' ? '–' : <Badge>{o.risk_status}</Badge>)],
      ['Total', (o) => <Money value={o.total} currency={o.currency} />, 'num']]} />
);

export function Order() {
  const { id } = useParams();
  return <Loaded query={useGet(`/orders/${id}`)}>{(o) => <OrderDetails o={o} />}</Loaded>;
}
function OrderDetails({ o }) {
  const can = useCan(), navigate = useNavigate(), support = can('support'), finance = can('finance');
  const [open, setOpen] = useState(null); // which window
  const close = () => setOpen(null);
  const status = useSend((s) => api.post(`/orders/${o.id}/status`, { status: s })), risk = useSend((s) => api.post(`/orders/${o.id}/risk`, { risk_status: s }));
  const invoice = useSend(() => api.post(`/orders/${o.id}/invoice`)), retry = useSend((id) => api.post(`/refunds/${id}/retry`)), drop = useSend((id) => api.delete(`/shipments/${id}`));
  const money = (v) => <Money value={v} currency={o.currency} />;
  const paid = o.payments.filter((p) => p.status === 'captured'), byHand = (r) => !['cashfree', 'internal'].includes(paid.find((p) => p.id === r.payment_id)?.provider);
  const isPaid = !['unpaid', 'partially_paid'].includes(o.payment_status);
  return (
    <>
      <div className="head"><h1>{o.order_no} <Badge>{o.status}</Badge> <Badge>{o.payment_status}</Badge></h1></div>
      <div className="row">
        {support && o.status === 'confirmed' && <Do className="primary" action={status} with="processing">Start packing</Do>}
        {support && o.status === 'processing' && <button className="primary" onClick={() => setOpen({ parcel: {} })}>Add a parcel</button>}
        {support && ['pending', 'confirmed', 'processing'].includes(o.status) && <Do action={status} with="cancelled" ask={`Cancel ${o.order_no}? The stock is given back.${paid.length ? ' Then refund the payment.' : ''}`}>Cancel order</Do>}
        {support && o.status === 'shipped' && <Do action={status} with="returned" ask="Did all of it come back without being delivered? This cannot be undone.">Came back undelivered</Do>}
        {o.invoice_no ? <Link className="button" to={`/orders/${o.id}/invoice`}>Invoice {o.invoice_no}</Link>
          : isPaid && o.status !== 'cancelled' && o.status !== 'pending' && <Do action={invoice} ask="Issue the invoice? It cannot be changed afterwards." onDone={() => navigate(`/orders/${o.id}/invoice`)}>Issue invoice</Do>}
        {finance && o.status === 'pending' && <button onClick={() => setOpen({ transfer: true })}>Record a bank transfer</button>}
        {finance && paid.length > 0 && <button onClick={() => setOpen({ refund: true })}>Refund</button>}
      </div>
      <ErrorBox error={status.error ?? invoice.error ?? risk.error ?? retry.error ?? drop.error} />
      {o.risk_status !== 'clear' && (
        <div className="box row"><span className="grow">Fraud check: <Badge>{o.risk_status}</Badge> {o.risk_score != null && `score ${o.risk_score}`}</span>
          {support && o.risk_status === 'review' && <><Do action={risk} with="approved">Approve</Do><Do action={risk} with="rejected">Reject</Do></>}</div>
      )}
      <Facts items={[['Customer', <UserLink key="u" id={o.user_id}>{o.first_name} {o.last_name}</UserLink>], ['Email', o.email], ['Phone', o.ph_no], ['Ordered', <When key="w" value={o.created_at} />],
        o.status === 'pending' && ['Pay before', <When key="e" value={o.expires_at} />], ['Deliver to', address(o.shipping_address)], ['Bill to', address(o.billing_address)], o.billing_address.gstin && ['GSTIN', o.billing_address.gstin]]} />

      <h2>Items</h2>
      <Table rows={o.items} columns={[['SKU', 'sku'], ['Product', 'product_name'], ['Quantity', 'qty', 'num'], ['Price', (i) => money(i.unit_price), 'num'], ['Amount', (i) => money(i.line_total), 'num']]} />
      <Facts items={[['Items', money(o.subtotal)], ['Delivery', money(o.shipping_fee)], ['Discount', money(o.discount)], ['Total', <b key="t">{money(o.total)}</b>], ['of which GST', money(o.tax)]]} />

      <h2>Parcels</h2>
      <Table rows={o.shipments} empty="No parcels yet." columns={[['Courier', 'courier'], ['Tracking number', 'tracking_no'], ['Status', (s) => <Badge>{s.status}</Badge>], ['Handed over', (s) => <When value={s.shipped_at} />], ['Delivered', (s) => <When value={s.delivered_at} />],
        ['Cost', (s) => money(s.cost), 'num'], ['', (s) => support && <span className="row"><button onClick={() => setOpen({ parcel: s })}>Change</button>
          {!s.shipped_at && <Do action={drop} with={s.id} ask="Delete this parcel?">Delete</Do>}</span>]]} />

      <h2>Payments</h2>
      <Table rows={o.payments} empty="Nothing paid yet." columns={[['Date', (p) => <When value={p.captured_at ?? p.created_at} />], ['Method', (p) => `${words(p.method)} (${p.provider})`], ['Reference', 'provider_payment_id'], ['Status', (p) => <><Badge>{p.status}</Badge> {p.failure_reason}</>],
        ['Amount', (p) => money(p.amount), 'num'], ['Fee', (p) => money(p.gateway_fee), 'num'], ['', (p) => finance && p.status === 'captured' && p.provider !== 'internal' && !p.settled_at && <button onClick={() => setOpen({ settle: p })}>Settlement</button>]]} />
      {o.refunds.length > 0 && <><h2>Refunds</h2><Table rows={o.refunds} columns={[['Date', (r) => <When value={r.created_at} />], ['Reason', 'reason'], ['Status', (r) => <Badge>{r.status}</Badge>], ['Amount', (r) => money(r.amount), 'num'],
        ['', (r) => finance && r.status === 'pending' && (byHand(r) ? <button onClick={() => setOpen({ complete: r })}>Paid out?</button> : <Do action={retry} with={r.id}>Try again</Do>)]]} /></>}
      {o.returns.length > 0 && <><h2>Returns</h2><Table rows={o.returns} columns={[['Return', (r) => <Link to={`/returns/${r.id}`}>{r.rma_no}</Link>], ['Reason', (r) => words(r.reason)], ['Status', (r) => <Badge>{r.status}</Badge>]]} /></>}
      <h2>History</h2>
      <Table rows={o.history} rowKey="changed_at" columns={[['When', (h) => <When value={h.changed_at} />], ['Status', (h) => <Badge>{h.new_status}</Badge>], ['By', (h) => (h.changed_by ? <UserLink id={h.changed_by} /> : 'automatic')]]} />

      {open?.parcel && <Modal title="Parcel" onClose={close}><Parcel order={o} s={open.parcel.id ? open.parcel : undefined} onDone={close} /></Modal>}
      {open?.refund && <Modal title="Refund" onClose={close}><RefundForm order={o} onDone={close} /></Modal>}
      {open?.transfer && <Modal title="Bank transfer" onClose={close}><Transfer order={o} onDone={close} /></Modal>}
      {open?.settle && <Modal title="Settlement" onClose={close}><Settle p={open.settle} onDone={close} /></Modal>}
      {open?.complete && <Modal title="Refund by bank transfer" onClose={close}><Complete r={open.complete} onDone={close} /></Modal>}
    </>
  );
}
function Parcel({ order, s, onDone }) {
  const save = useSend((b) => (s ? api.patch(`/shipments/${s.id}`, b) : api.post(`/orders/${order.id}/shipments`, b)));
  return <RecordForm record={s} action={save} onDone={onDone} fields={[
    { name: 'courier', required: true, max: 100 }, { name: 'tracking_no', label: 'Tracking number', max: 100 },
    { name: 'shipped_at', label: 'Handed to the courier', type: 'datetime', value: new Date(), help: 'Leave empty while it is still here. With a time, the customer is told that it is on its way.' },
    s?.shipped_at && { name: 'delivered_at', label: 'Delivered', type: 'datetime' },
    { name: 'cost', label: 'What the courier charges us', type: 'money' }, { name: 'weight_grams', label: 'Weight in grams', type: 'number' },
    { name: 'label_url', label: 'Link to the label', input: { type: 'url' } }].filter(Boolean)} />;
}
function Transfer({ order, onDone }) {
  const save = useSend((b) => api.post(`/orders/${order.id}/bank-transfer`, b));
  return <><p>Only once the money is in the bank account. The order total is <Money value={order.total} currency={order.currency} />.</p>
    <RecordForm action={save} onDone={onDone} fields={[{ name: 'amount', type: 'money', required: true }, { name: 'reference', label: 'Reference on the bank statement (UTR)', required: true, max: 255 }]} /></>;
}
function Settle({ p, onDone }) {
  const save = useSend((b) => api.patch(`/payments/${p.id}/settlement`, b));
  return <><p>From the payout report of {p.provider}. Can be entered only once.</p>
    <RecordForm action={save} onDone={onDone} fields={[{ name: 'gateway_fee', label: 'Fee', type: 'money', required: true }, { name: 'settled_amount', label: 'Amount that arrived', type: 'money', required: true },
      { name: 'settled_at', label: 'Arrived on', type: 'datetime', required: true }, { name: 'settlement_ref', label: 'Reference', max: 255 }]} /></>;
}
function Complete({ r, onDone }) {
  const save = useSend((b) => api.post(`/refunds/${r.id}/complete`, b));
  return <RecordForm action={save} onDone={onDone} fields={[{ name: 'status', label: 'Result', required: true, options: [['succeeded', 'The money was sent'], ['failed', 'It did not work']] }, { name: 'reference', label: 'Bank reference', max: 255 }]} />;
}
/** Also used by a return: then with returnId and the amount that is due. */
function RefundForm({ order, returnId, amount, onDone }) {
  const save = useSend((b) => api.post('/refunds', b)), owed = useGet(returnId ? null : '/reports/refunds-owed?limit=1000');
  const paid = order.payments.filter((p) => p.status === 'captured'), money = (v) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: order.currency }).format(v);
  if (!returnId && owed.isPending) return <p>Loading…</p>;
  const due = amount ?? owed.data?.items.find((r) => r.order_id === order.id)?.amount_owed;
  return (
    <>
      <p>{due ? <>Still to refund: <b>{money(due)}</b>.</> : 'Nothing is owed on this order. For goods sent back, refund from the return instead.'} Cashfree and gift card refunds are sent at once.</p>
      <RecordForm action={save} submit="Send refund" onDone={onDone}
        onSubmit={(b, options) => window.confirm(`Refund ${money(b.amount)}?`) && save.mutate({ ...b, return_id: returnId }, options)}
        fields={[{ name: 'payment_id', label: 'Back to', required: true, number: true, value: paid.length === 1 ? paid[0].id : undefined, options: paid.map((p) => [p.id, `${words(p.method)}, paid ${money(p.amount)}`]) },
          { name: 'amount', type: 'money', required: true, value: due }, { name: 'reason', required: true, max: 1000, value: returnId ? 'Return' : undefined },
          { name: 'override_reason', label: 'Why more than is owed', max: 1000, help: 'Only if you give back more than the goods are worth, for example as goodwill.' }]} />
    </>
  );
}

export function Invoice() {
  const { id } = useParams();
  return (
    <Loaded query={useGet(`/orders/${id}/invoice`)}>{(v) => {
      const money = (x) => <Money value={x} currency={v.currency} />;
      return (
        <article>
          <div className="row no-print"><a className="button primary" href={adminUrl(`/orders/${id}/invoice.pdf`)} download>Download PDF</a><Link to={`/orders/${id}`}>Back to the order</Link></div>
          <h1>Tax invoice {v.invoice_no}</h1><p><When value={v.issued_at} /></p>
          <p><b>{v.seller_name}</b><br />{v.seller_address}<br />GSTIN: {v.seller_gstin}</p>
          <p>Billed to: {address(v.billing_address)}{v.billing_address.gstin && `, GSTIN: ${v.billing_address.gstin}`}</p>
          <p>Delivered to: {address(v.shipping_address)}. Place of supply: {v.place_of_supply}</p>
          <Table rows={v.lines} columns={[['Item', 'name'], ['HSN', 'hsn'], ['Quantity', 'qty', 'num'], ['Price', (l) => money(l.price), 'num'], ['Discount', (l) => money(l.discount), 'num'], ['Taxable', (l) => money(l.taxable), 'num'],
            ['GST', (l) => <>{money(l.tax)} ({l.tax_rate}%)</>, 'num'], ['Amount', (l) => money(l.amount), 'num']]} />
          {v.tax_breakdown.map((t, i) => <p key={i}>{t.name} {t.rate}% on {money(t.taxable)}: {money(t.amount)}</p>)}
          <p><b>Total: {money(v.total)}</b>, of which GST {money(v.tax)}</p>
        </article>
      );
    }}</Loaded>
  );
}

export const Returns = () => (
  <ListPage title="Returns" path="/returns" filters={{ status: ['requested', 'approved', 'received', 'completed', 'rejected', 'cancelled'] }}
    columns={[['Return', (r) => <Link to={`/returns/${r.id}`}>{r.rma_no}</Link>], ['Order', (r) => <Link to={`/orders/${r.order_id}`}>{r.order_no}</Link>], ['Date', (r) => <When value={r.created_at} />],
      ['Reason', (r) => words(r.reason)], ['Status', (r) => <Badge>{r.status}</Badge>]]} />
);
export function Return() {
  const { id } = useParams();
  return <Loaded query={useGet(`/returns/${id}`)}>{(r) => <ReturnDetails r={r} />}</Loaded>;
}
const REASONS = ['damaged', 'defective', 'wrong_item', 'not_as_described', 'changed_mind', 'undelivered', 'other'];
function ReturnDetails({ r }) {
  const can = useCan(), support = can('support'), [open, setOpen] = useState(null);
  const change = useSend((b) => api.patch(`/returns/${r.id}`, b)), inspect = useSend(({ id, ...b }) => api.patch(`/return-items/${id}`, b));
  const due = useGet('/reports/returns-to-refund?limit=1000').data?.items.find((x) => x.return_id === r.id)?.amount_due;
  const money = (v) => <Money value={v} currency={r.currency} />;
  const editable = ['requested', 'approved', 'received'].includes(r.status);
  return (
    <>
      <h1>{r.rma_no} <Badge>{r.status}</Badge></h1>
      <div className="row">
        {support && r.status === 'requested' && <><Do className="primary" action={change} with={{ status: 'approved' }}>Approve</Do><Do action={change} with={{ status: 'rejected' }} ask="Reject this return?">Reject</Do></>}
        {support && r.status === 'approved' && <><Do className="primary" action={change} with={{ status: 'received' }}>The goods arrived</Do><Do action={change} with={{ status: 'cancelled' }} ask="Cancel this return?">Cancel</Do></>}
        {support && r.status === 'received' && <Do className="primary" action={change} with={{ status: 'completed' }}>Finish</Do>}
        {support && editable && <button onClick={() => setOpen('edit')}>Change reason or fee</button>}
        {can('finance') && due && <button className="primary" onClick={() => setOpen('refund')}>Refund {money(due)}</button>}
      </div>
      <ErrorBox error={change.error ?? inspect.error} />
      {r.status === 'received' && <p className="muted">Look at every item and choose restock or scrap, then finish. After that it can be refunded.</p>}
      <Facts items={[['Order', <Link key="o" to={`/orders/${r.order_id}`}>{r.order_no}</Link>], ['Reason', words(r.reason)], ['Note', r.note], ['Return fee', money(r.return_fee)], ['Still to refund', money(r.refund_due)], ['Requested', <When key="w" value={r.created_at} />]]} />
      <Table rows={r.items} columns={[['SKU', 'sku'], ['Product', 'product_name'], ['Quantity', 'qty', 'num'], ['Price', (i) => money(i.unit_price), 'num'], ['Decision', (i) => (i.disposition ? words(i.disposition) : '–')],
        ['', (i) => support && r.status === 'received' && !['restock', 'scrap'].includes(i.disposition) && <span className="row">
          <Do action={inspect} with={{ id: i.id, disposition: 'restock' }} ask="Put it back into stock? This is final.">Restock</Do><Do action={inspect} with={{ id: i.id, disposition: 'scrap' }} ask="Throw it away? This is final.">Scrap</Do>
          {!i.disposition && <Do action={inspect} with={{ id: i.id, disposition: 'refurbish' }}>Decide later</Do>}</span>]]} />
      {r.refunds.length > 0 && <><h2>Refunds</h2><Table rows={r.refunds} columns={[['Date', (f) => <When value={f.created_at} />], ['Amount', (f) => money(f.amount), 'num'], ['Status', (f) => <Badge>{f.status}</Badge>]]} /></>}
      {open === 'edit' && <Modal title="Change the return" onClose={() => setOpen(null)}><RecordForm record={r} action={change} onDone={() => setOpen(null)} fields={[{ name: 'reason', required: true, options: REASONS }, { name: 'return_fee', type: 'money', required: true }, { name: 'note', type: 'textarea', required: true, max: 2000 }].filter((f) => f.name !== 'note' || r.note)} /></Modal>}
      {open === 'refund' && <Modal title="Refund" onClose={() => setOpen(null)}><ReturnRefund r={r} due={due} onDone={() => setOpen(null)} /></Modal>}
    </>
  );
}
const ReturnRefund = ({ r, due, onDone }) => <Loaded query={useGet(`/orders/${r.order_id}`)}>{(o) => <RefundForm order={o} returnId={r.id} amount={due} onDone={onDone} />}</Loaded>;
