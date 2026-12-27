import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { api, query, useAll, useCan, useGet, useSend } from '../api.js';
import { ErrorBox, Facts, ListPage, Loaded, Modal, Money, OnOff, Pager, Picker, RecordForm, Table, today, UserLink, When, words } from '../ui.jsx';

export function GiftCards() {
  const can = useCan(), [open, setOpen] = useState(false), [owner, setOwner] = useState(null), issue = useSend((b) => api.post('/gift-cards', { ...b, issued_to: owner?.user_id }));
  return (
    <ListPage title="Gift cards" path="/gift-cards" actions={can('finance') && <button className="primary" onClick={() => { issue.reset(); setOwner(null); setOpen(true); }}>New gift card</button>}
      columns={[['Card', (c) => `… ${c.last4}`], ['Kind', (c) => words(c.source)], ['Balance', (c) => <Money value={c.balance} />, 'num'], ['For', (c) => <UserLink id={c.issued_to} />], ['Valid until', (c) => <When value={c.expires_at} />], ['Status', (c) => <OnOff value={c.status} off="blocked" />], ['Created', (c) => <When value={c.created_at} />]]}>
      {open && <Modal title="New gift card" onClose={() => setOpen(false)}>
        {issue.data ? <><p>The code, shown only this once. Copy it now:</p><p className="code"><code>{issue.data.code}</code></p></> : (
          <>
            {owner ? <p>For {owner.email} <button className="link" onClick={() => setOwner(null)}>remove</button></p> : <Picker path="/users" label="For a certain customer (optional)" text={(u) => u.email} onPick={setOwner} />}
            <RecordForm action={issue} submit="Create" fields={[{ name: 'amount', type: 'money', required: true }, { name: 'source', label: 'Kind', required: true, options: [['sold', 'Sold'], ['promotion', 'Promotion'], ['store_credit', 'Store credit']] }, { name: 'expires_at', label: 'Valid until', type: 'datetime' }]} />
          </>
        )}
      </Modal>}
    </ListPage>
  );
}

// ---- Reports ----
export function Reports() {
  return (
    <><h1>Reports</h1><Loaded query={useGet('/reports')}>{(d) => <Links d={d} />}</Loaded></>
  );
}
function Links({ d }) {
  const statements = useCan()('finance') ? [...d.statements_from_to, ...d.statements_as_of] : [];
  const links = (names) => <div className="tiles">{names.map((n) => <Link key={n} className="tile" to={`/reports/${n}`}>{words(n)}</Link>)}</div>;
  return <>{statements.length > 0 && <><h2>Statements</h2>{links(statements)}<h2>Lists</h2></>}{links(d.lists)}</>;
}
const LINKS = { order_id: '/orders/', return_id: '/returns/', user_id: '/users/', product_id: '/products/' };
const isNumber = (v) => v != null && v !== '' && typeof v !== 'boolean' && !Number.isNaN(Number(v));
const cell = (name, v) => {
  if (v == null) return '–';
  if (LINKS[name]) return <Link to={LINKS[name] + v}>{v}</Link>;
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (/_at$/.test(name)) return <When value={v} />;
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
};
/** For Excel. Text that starts like a formula gets an apostrophe, because customers choose some of it. */
function csv(rows) {
  const names = Object.keys(rows[0]);
  const one = (v) => {
    let s = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    if (/^[=+\-@\t\r]/.test(s) && !isNumber(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return `\ufeff${[names, ...rows.map((r) => names.map((n) => r[n]))].map((r) => r.map(one).join(',')).join('\r\n')}`;
}
function download(name, rows) {
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([csv(rows)], { type: 'text/csv' })), download: `${name}-${today()}.csv` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
export function Report() {
  const { name } = useParams(), index = useGet('/reports');
  return <Loaded query={index}>{(d) => <ReportTable key={name} name={name} period={d.statements_from_to.includes(name)} asOf={d.statements_as_of.includes(name)} />}</Loaded>;
}
function ReportTable({ name, period, asOf }) {
  const [params, setParams] = useSearchParams(), p = Object.fromEntries(params);
  const paged = !period && !asOf;
  const wanted = period ? { from: p.from ?? `${today().slice(0, 8)}01`, to: p.to ?? today() } : asOf ? { as_of: p.as_of ?? today() }
    : { page: p.page ?? 1, dir: p.dir ?? (/daily|monthly|cohort/.test(name) ? 'desc' : 'asc') };
  const report = useGet(`/reports/${name}${query(wanted)}`);
  const field = (n) => <label key={n} className="field"><span>{words(n)}</span><input type="date" value={wanted[n]} onChange={(e) => e.target.value && setParams({ ...wanted, [n]: e.target.value })} /></label>;
  return (
    <>
      <div className="head"><h1>{words(name)}</h1><Link to="/reports">All reports</Link></div>
      <div className="row">
        {period && ['from', 'to'].map(field)}{asOf && field('as_of')}
        {paged && <button onClick={() => setParams({ dir: wanted.dir === 'asc' ? 'desc' : 'asc' })}>Turn the order around</button>}
        <button disabled={!report.data?.items.length} onClick={() => download(name, report.data.items)}>Download for Excel{paged && ' (this page)'}</button>
      </div>
      <Loaded query={report}>{(d) => (d.items.length === 0 ? <p className="muted">Nothing here. Some reports are only worked out once a day.</p> : (
        <><Table rows={d.items} rowKey="" columns={Object.keys(d.items[0]).map((n) => {
          const numeric = !LINKS[n] && d.items.every((r) => r[n] == null || isNumber(r[n])) && d.items.some((r) => r[n] != null);
          return [words(n), (r) => (r.is_total ? <b>{cell(n, r[n])}</b> : cell(n, r[n])), numeric ? 'num' : undefined];
        }).filter(([title]) => title !== 'Is total' && title !== 'Line')} />{paged && <Pager data={d} onPage={(page) => setParams({ ...wanted, page })} />}</>
      ))}</Loaded>
    </>
  );
}

const LINE = { account: '', debit: '', credit: '' };
export function Journal() {
  const accounts = useAll('/accounts'), [lines, setLines] = useState([LINE, LINE]);
  const save = useSend((b) => api.post('/journal-entries', { ...b, lines: lines.filter((l) => l.account).map((l) => Object.fromEntries(Object.entries(l).filter(([, v]) => v !== '').map(([k, v]) => [k, v.trim()]))) }));
  const set = (i, patch) => setLines(lines.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  return (
    <>
      <h1>Journal entry</h1>
      <p className="muted">Only for what the shop does not book by itself, such as money from the owners or depreciation. Both sides must add up to the same amount. An entry cannot be changed: correct it with a second one.</p>
      <Loaded query={accounts}>{(all) => <Table rows={lines.map((l, i) => ({ ...l, i }))} rowKey="i" columns={[
        ['Account', (l) => <select aria-label={`Account ${l.i + 1}`} value={l.account} onChange={(e) => set(l.i, { account: e.target.value })}><option value="">Choose…</option>{all.map((a) => <option key={a.code} value={a.code}>{a.code} {a.name}</option>)}</select>],
        ...['debit', 'credit'].map((side) => [words(side), (l) => <input inputMode="decimal" aria-label={`${words(side)} ${l.i + 1}`} value={l[side]} onChange={(e) => set(l.i, { [side]: e.target.value })} />])]} />}</Loaded>
      <button onClick={() => setLines([...lines, LINE])}>Add a line</button>
      <RecordForm action={save} submit="Post" onDone={() => setLines([LINE, LINE])} fields={[{ name: 'date', type: 'date', required: true, value: today() }, { name: 'description', required: true, max: 500 }]} />
      {save.isSuccess && <p role="status">Posted.</p>}
    </>
  );
}

export function Company() {
  const can = useCan(), save = useSend((b) => api.patch('/company-settings', b));
  return (
    <>
      <h1>Company</h1><p className="muted">Printed on every invoice. Invoices already issued keep the old details.</p>
      <Loaded query={useGet('/company-settings')}>{(c) => (can() ? <RecordForm key={JSON.stringify(c)} record={c} action={save} fields={[{ name: 'legal_name', required: true, max: 255 }, { name: 'address', type: 'textarea', required: true, max: 1000 }, { name: 'gstin', label: 'GSTIN', required: true, max: 15, min: 15 },
        { name: 'last_invoice_no', label: 'Last invoice number already used', required: true, max: 15, input: { pattern: 'PHR/20[0-9]{2}/[0-9]{1,6}', title: 'Such as PHR/2026/111' }, help: 'From your own invoices, such as PHR/2026/111. The shop goes on after it. None yet this year: PHR/2026/0. From then on, issue invoices only here.' },
        { name: 'trade_name', label: 'Shop name on the invoice', max: 100, help: 'The heading. Empty: the legal name' }, { name: 'phone', max: 20 }, { name: 'email', type: 'email', max: 255 },
        { name: 'bank_name', max: 100 }, { name: 'bank_branch', max: 100 }, { name: 'bank_account_no', label: 'Bank account number', max: 20 }, { name: 'bank_ifsc', label: 'IFSC', max: 11 },
        { name: 'delivery_sac', label: 'SAC code for delivery' }, { name: 'timezone', required: true, max: 50, help: 'Decides on which day a sale counts, such as Asia/Kolkata' }]} />
        : <Facts items={[['Legal name', c.legal_name], ['Address', c.address], ['GSTIN', c.gstin], ['Time zone', c.timezone]]} />)}</Loaded>
      {save.isSuccess && <p role="status">Saved.</p>}
    </>
  );
}

export const AuditLog = () => (
  <ListPage title="Audit log" path="/audit-log" filters={{ table_name: 'Table, such as orders', record_id: 'Record id' }} columns={[['When', (a) => <When value={a.created_at} />], ['Who', (a) => <UserLink id={a.user_id} />], ['What', (a) => `${a.action} ${a.table_name} ${a.record_id ?? ''}`],
    ['Details', (a) => <details><summary>Show</summary><pre>{JSON.stringify({ before: a.old_value, after: a.new_value }, null, 1)}</pre></details>]]} />
);
