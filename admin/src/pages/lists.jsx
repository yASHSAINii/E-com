// Simple tables: list, create, change, delete. To add one, describe it here and add a link in Layout.jsx.
import { useState } from 'react';
import { useCan, api, useAll, useGet, useSend } from '../api.js';
import { Do, ErrorBox, ListPage, Modal, Money, NameOf, OnOff, Picker, RecordForm, When, words } from '../ui.jsx';
import { RelatedName, slugOf } from './products.jsx';

const name = { name: 'name', required: true, max: 100 };
const active = { name: 'status', label: 'Active', type: 'flag' };
const country = { name: 'country_code', label: 'Country (two letters)', input: { pattern: '[A-Z]{2}', title: 'Such as IN' }, max: 2 };
const currency = { name: 'currency', required: true, value: 'INR', max: 3, input: { pattern: '[A-Z]{3}', title: 'Such as INR' } };
const amount = { name: 'amount', type: 'money', required: true };
const status = ['Status', (r) => <OnOff value={r.status} />];
const percent = (v) => `${+(Number(v) * 100).toFixed(4)}%`;

/** fields: for new records. edit: for existing ones, if different; false = cannot be changed. write: roles besides admin */
export const LISTS = {
  categories: { title: 'Categories', one: 'category', write: ['content'], remove: true, prepare: (b) => (b.name && !b.slug ? { slug: slugOf(b.name), ...b } : b),
    columns: [['Name', 'name'], ['Part of', (r) => <NameOf path="/categories" id={r.parent_id} />], ['Web address', 'slug'], status],
    fields: [name, { name: 'slug', label: 'Web address', max: 120, help: 'Left empty, it is made from the name.' }, { name: 'parent_id', label: 'Part of', from: '/categories', none: 'None' }, active],
    edit: [name, { name: 'slug', label: 'Web address', required: true, max: 120 }, { name: 'parent_id', label: 'Part of', from: '/categories', none: 'None' }, active] },
  'shipping-methods': { title: 'Shipping methods', one: 'shipping method', write: ['finance'], note: 'A method is only offered once it has a shipping rate.', columns: [['Name', 'name'], ['Description', 'description'], status], fields: [name, { name: 'description', max: 255 }, active] },
  'shipping-rates': { title: 'Shipping rates', one: 'shipping rate', write: ['finance'], remove: true,
    columns: [['Method', (r) => <NameOf path="/shipping-methods" id={r.method_id} />], ['Country', (r) => r.country_code ?? 'all others'], ['From order value', (r) => <Money value={r.min_subtotal} />, 'num'], ['Up to weight', (r) => (r.max_weight_grams ? `${r.max_weight_grams} g` : 'any'), 'num'], ['Fee', (r) => <Money value={r.fee} />, 'num']],
    fields: [{ name: 'method_id', label: 'Method', from: '/shipping-methods', required: true }, { ...country, value: 'IN', help: 'Empty: every country without a rate of its own' }, { name: 'min_subtotal', label: 'From order value', type: 'money', required: true, value: '0', help: '999 with fee 0 means free delivery from 999' }, { name: 'max_weight_grams', label: 'Up to weight in grams', type: 'number' }, { name: 'fee', type: 'money', required: true }] },
  'tax-rates': { title: 'Tax rates', one: 'tax rate', write: ['finance'], remove: true, note: 'When a rate changes, end the old one and add a new one, so that old orders stay correct.',
    columns: [['Country', 'country_code'], ['State', (r) => r.region_code ?? 'all others'], ['Tax', 'tax_name'], ['Class', 'tax_class'], ['Rate', (r) => percent(r.rate), 'num'], ['From', 'effective_from'], ['Until', 'effective_to']],
    fields: [{ ...country, required: true, value: 'IN' }, { name: 'region_code', label: 'State', max: 100, help: 'Your own state for CGST and SGST; empty for IGST' }, { name: 'tax_name', label: 'Name, such as CGST', required: true, max: 50 }, { name: 'rate', label: 'Rate in percent', type: 'percent', required: true }, { name: 'tax_class', max: 30, required: true, value: 'standard' },
      { name: 'applies_to_shipping', label: 'Also on delivery', type: 'checkbox' }, { name: 'effective_from', label: 'From', type: 'date', required: true }, { name: 'effective_to', label: 'Until', type: 'date' }] },
  'currency-rates': { title: 'Currency rates', one: 'currency rate', write: ['finance'], remove: true, columns: [['Date', 'effective_on'], ['From', 'from_currency'], ['To', 'to_currency'], ['Rate', 'rate', 'num'], ['Source', 'source']],
    fields: [{ ...currency, name: 'from_currency', value: 'USD' }, { ...currency, name: 'to_currency' }, { name: 'rate', type: 'decimal', required: true }, { name: 'effective_on', label: 'Date', type: 'date', required: true }, { name: 'source', max: 50 }] },
  'payment-providers': { title: 'Payment providers', one: 'payment provider', pk: 'code', write: ['finance'], columns: [['Code', 'code'], ['Name', 'name']], fields: [{ name: 'code', required: true, max: 30 }, name], edit: [name] },
  templates: { title: 'Email templates', one: 'template', write: ['content'], note: 'Words in double braces are filled in when the email is sent. Keep them exactly as they are.', columns: [['Name', 'name'], ['Subject', 'subject']],
    fields: [{ ...name, max: 255 }, { name: 'subject', required: true, max: 255 }, { name: 'body', type: 'textarea', rows: 12, required: true }], edit: [{ name: 'subject', required: true, max: 255 }, { name: 'body', type: 'textarea', rows: 12, required: true }] },
  suppliers: { title: 'Suppliers', one: 'supplier', write: ['finance'], columns: [['Name', 'name'], ['Email', 'email'], ['Phone', 'ph_no'], ['Tax number', 'tax_id'], status],
    fields: [{ ...name, max: 255 }, { name: 'email', type: 'email' }, { name: 'ph_no', label: 'Phone' }, { name: 'tax_id', label: 'Tax number (GSTIN)', max: 50 }, { ...country, value: 'IN' }, active] },
  'supplier-payments': { title: 'Supplier payments', one: 'supplier payment', write: ['finance'], edit: false, columns: [['Date', 'paid_on'], ['Supplier', (r) => <NameOf path="/suppliers" id={r.supplier_id} />], ['Amount', 'amount', 'num'], ['Reference', 'reference']],
    fields: [{ name: 'supplier_id', label: 'Supplier', from: '/suppliers', required: true }, { name: 'po_id', label: 'Purchase order', from: '/purchase-orders', show: 'po_no', none: 'None' }, amount, { name: 'bank_amount', label: 'Taken from the bank', type: 'money', help: 'Only if you paid in another currency' }, { name: 'paid_on', type: 'date', required: true }, { name: 'reference', max: 100 }] },
  'expense-categories': { title: 'Expense categories', one: 'expense category', write: ['finance'], edit: false, columns: [['Name', 'name'], ['Account', 'account_code'], ['Section', (r) => words(r.section)]],
    fields: [name, { name: 'account_code', label: 'Account number', required: true, max: 10, help: 'See Accounts' }, { name: 'section', required: true, options: ['cogs', 'opex', 'fixed', 'other', 'tax'] }] },
  expenses: { title: 'Expenses', one: 'expense', write: ['finance'], note: 'Amounts are in the books at once. To correct one, void it and enter it again.',
    columns: [['Date', 'incurred_on'], ['Category', (r) => <NameOf path="/expense-categories" id={r.category_id} />], ['Vendor', 'vendor'], ['Description', 'description'], ['Amount', (r) => <Money value={r.amount} currency={r.currency} />, 'num'], ['Paid', 'paid_on'], ['Voided', (r) => (r.voided_at ? <When value={r.voided_at} /> : '–')]],
    fields: [{ name: 'category_id', label: 'Category', from: '/expense-categories', required: true }, amount, { name: 'recoverable_tax', label: 'GST in it that you can claim back', type: 'money' }, currency, { name: 'vendor', max: 255 }, { name: 'description', max: 2000 }, { name: 'invoice_ref', label: 'Invoice number', max: 100 }, { name: 'channel', max: 100, help: 'For advertising, such as google' },
      { name: 'incurred_on', label: 'Date of the invoice', type: 'date', required: true }, { name: 'paid_on', label: 'Paid on', type: 'date', help: 'Empty: still to be paid' }, { name: 'paid_from', options: ['bank', 'cash'] }],
    edit: [{ name: 'vendor', max: 255 }, { name: 'description', max: 2000 }, { name: 'invoice_ref', label: 'Invoice number', max: 100 }, { name: 'channel', max: 100 }, { name: 'paid_on', label: 'Paid on', type: 'date' }, { name: 'paid_from', options: ['bank', 'cash'] }],
    canEdit: (r) => !r.voided_at, row: (r, send) => !r.voided_at && <Do action={send} with={{ id: r.id, voided_at: new Date().toISOString() }} ask="Void this expense? This cannot be undone.">Void</Do> },
  'tax-remittances': { title: 'Tax payments', one: 'tax payment', write: ['finance'], edit: false, note: 'GST that was paid to the government.', columns: [['Paid on', 'paid_on'], ['Country', 'country_code'], ['State', 'region_code'], ['From', 'period_start'], ['To', 'period_end'], ['Amount', (r) => <Money value={r.amount} />, 'num'], ['Reference', 'reference']],
    fields: [{ ...country, required: true, value: 'IN' }, { name: 'region_code', label: 'State', max: 100 }, { name: 'period_start', label: 'Period from', type: 'date', required: true }, { name: 'period_end', label: 'Period to', type: 'date', required: true }, amount, { name: 'paid_on', type: 'date', required: true }, { name: 'reference', max: 100 }] },
  accounts: { title: 'Accounts', one: 'account', pk: 'code', write: ['finance'], columns: [['Number', 'code'], ['Name', 'name'], ['Type', (r) => words(r.type)], ['Section', (r) => words(r.section)]], edit: [name],
    fields: [{ name: 'code', label: 'Number', required: true, max: 10 }, name, { name: 'type', required: true, options: ['asset', 'liability', 'equity', 'income', 'expense'] }, { name: 'section', required: true, options: ['cash', 'current', 'fixed', 'long_term', 'equity', 'revenue', 'cogs', 'opex', 'other', 'tax'] }, { name: 'cash_flow', options: ['operating', 'investing', 'financing'] }] },
  'accounting-periods': { title: 'Accounting periods', one: 'period', write: ['finance'], note: 'Nothing can be booked into a closed period. Locked is final.', columns: [['From', 'period_start'], ['To', 'period_end'], ['Status', (r) => words(r.status)]],
    fields: [{ name: 'period_start', label: 'From', type: 'date', required: true }, { name: 'period_end', label: 'To', type: 'date', required: true }], edit: [{ name: 'status', required: true, options: ['open', 'closed', 'locked'] }], canEdit: (r) => r.status !== 'locked' },
  'discount-codes': { title: 'Discount codes', one: 'discount code', write: ['content'], extra: Targets, filters: { status: [['1', 'Active'], ['0', 'Off']], code: 'Exact code' },
    columns: [['Code', 'code'], ['Discount', (r) => (r.kind === 'percent' ? `${+r.value}%` : r.kind === 'fixed' ? <Money value={r.value} currency={r.currency} /> : 'Free delivery')], ['From', (r) => <When value={r.starts_at} />], ['Until', (r) => <When value={r.ends_at} />], ['Limit', (r) => r.max_uses ?? 'none', 'num'], ['Status', (r) => <OnOff value={r.status} off="off" />]],
    prepare: (b) => (b.code ? { ...b, code: b.code.toUpperCase() } : b),
    fields: [{ name: 'code', required: true, max: 50 }, { name: 'description', max: 255 }, { name: 'kind', required: true, options: [['percent', 'Percent'], ['fixed', 'Fixed amount'], ['free_shipping', 'Free delivery']] }, { name: 'value', label: 'Percent or amount', type: 'money', help: 'Empty for free delivery' }, currency,
      { name: 'max_discount', label: 'At most this much off', type: 'money' }, { name: 'min_subtotal', label: 'From order value', type: 'money' }, { name: 'max_uses', label: 'How often in total', type: 'number' }, { name: 'max_uses_per_user', label: 'How often per customer', type: 'number' }, { name: 'first_order_only', type: 'checkbox' }, { name: 'exclude_sale_items', label: 'Not for sale items', type: 'checkbox' },
      { name: 'starts_at', type: 'datetime', required: true, value: new Date() }, { name: 'ends_at', type: 'datetime' }, active] },
};

export function CrudPage({ path }) {
  const d = LISTS[path], pk = d.pk ?? 'id', write = useCan()(...d.write), [open, setOpen] = useState(null); // {} = new
  const isNew = open && open[pk] === undefined, prepare = (b) => (isNew && d.prepare ? d.prepare(b) : b);
  const save = useSend((b) => (isNew ? api.post(`/${path}`, prepare(b)) : api.patch(`/${path}/${open[pk]}`, b)));
  const remove = useSend((id) => api.delete(`/${path}/${id}`)), change = useSend(({ id, ...b }) => api.patch(`/${path}/${id}`, b));
  const Extra = d.extra, show = (r) => { save.reset(); setOpen(r); };
  const buttons = ['', (r) => <span className="row">{d.edit !== false && (d.canEdit?.(r) ?? true) && <button onClick={() => show(r)}>Edit</button>}{d.row?.(r, change)}
    {d.remove && <Do action={remove} with={r[pk]} ask={`Delete this ${d.one}?`}>Delete</Do>}</span>];
  return (
    <ListPage title={d.title} path={`/${path}`} rowKey={pk} note={d.note} filters={d.filters} columns={write ? [...d.columns, buttons] : d.columns} actions={write && <button className="primary" onClick={() => show({})}>New {d.one}</button>}>
      <ErrorBox error={remove.error ?? change.error} />
      {open && <Modal title={isNew ? `New ${d.one}` : `Edit ${d.one}`} onClose={() => setOpen(null)}>
        <RecordForm record={isNew ? undefined : open} fields={isNew ? d.fields : d.edit ?? d.fields} action={save} onDone={() => setOpen(null)} />
        {Extra && !isNew && <Extra record={open} />}
      </Modal>}
    </ListPage>
  );
}

/** What a discount code is limited to */
function Targets({ record }) {
  const path = `/discount-codes/${record.id}/targets`, list = useGet(path), categories = useAll('/categories'), save = useSend((targets) => api.put(path, { targets }));
  if (!list.data) return <ErrorBox error={list.error} />;
  const now = list.data.items.map((t) => (t.product_id ? { product_id: t.product_id } : { category_id: t.category_id }));
  const add = (t) => !now.some((x) => JSON.stringify(x) === JSON.stringify(t)) && save.mutate([...now, t]);
  return (
    <>
      <h3>Only for</h3>
      {now.length === 0 && <p className="muted">Everything. Add a category or a product to limit it.</p>}
      {now.map((t) => <div key={JSON.stringify(t)} className="row">{t.product_id ? <RelatedName id={t.product_id} /> : <NameOf path="/categories" id={t.category_id} />}<Do action={save} with={now.filter((x) => x !== t)}>Remove</Do></div>)}
      <label className="field"><span>Add a category</span><select value="" onChange={(e) => add({ category_id: Number(e.target.value) })}><option value="">Choose…</option>{categories.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      <Picker path="/products" label="Add a product (search by name)" text={(p) => p.name} onPick={(p) => add({ product_id: p.id })} />
      <ErrorBox error={save.error} />
    </>
  );
}
