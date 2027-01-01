import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { query, useAll, useGet } from './api.js';

// ---- Showing things ----
/** Money is a string ("1180.00") and is only ever displayed. */
export const Money = ({ value, currency = 'INR' }) => (value == null ? '–' : new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(value));
export const When = ({ value }) => (value ? new Date(value).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '–');
export const words = (s) => String(s ?? '').replace(/[_-]/g, ' ').replace(/^./, (c) => c.toUpperCase());
const TONES = {
  good: ['confirmed', 'delivered', 'paid', 'captured', 'succeeded', 'approved', 'received', 'completed', 'resolved', 'active', 'clear', 'read', 'sent'],
  warn: ['pending', 'processing', 'review', 'requested', 'open', 'in_progress', 'unpaid', 'partially_paid', 'partially_received', 'high', 'late'],
  bad: ['failed', 'rejected', 'cancelled', 'returned', 'hidden', 'blocked'],
};
export const Badge = ({ children }) => (children ? <span className={`badge ${Object.keys(TONES).find((t) => TONES[t].includes(children)) ?? ''}`}>{words(children)}</span> : '–');
/** "Chrome on Windows" from what a browser says about itself; good enough to recognise your own */
export function deviceName(agent = '') {
  const find = (list) => list.find(([, re]) => re.test(agent))?.[0];
  const browser = find([['Edge', /Edg/], ['Opera', /OPR/], ['Firefox', /Firefox|FxiOS/], ['Chrome', /Chrome|CriOS/], ['Safari', /Safari/]]);
  const system = find([['Android', /Android/], ['iPhone or iPad', /iPhone|iPad/], ['Windows', /Windows/], ['Mac', /Mac OS/], ['Linux', /Linux/]]);
  return [browser ?? 'Unknown browser', system].filter(Boolean).join(' on ');
}
export const OnOff = ({ value, off = 'hidden' }) => <Badge>{value === 1 ? 'active' : off}</Badge>;

export function ErrorBox({ error }) {
  if (!error) return null;
  const fields = Array.isArray(error.details) ? error.details : [];
  return <div className="error" role="alert">{error.message}{fields.length > 0 && <ul>{fields.map((f, i) => <li key={i}>{words(f.field)}: {f.message}</li>)}</ul>}</div>;
}
export function Loaded({ query: q, children }) {
  if (q.data !== undefined) return <>{q.error && <ErrorBox error={q.error} />}{children(q.data)}</>;
  return q.error ? <ErrorBox error={q.error} /> : <p>Loading…</p>;
}
/** A button for one change. action = useSend(...); ask = text to confirm first */
export const Do = ({ action, with: input, ask, onDone, children, className }) => (
  <button type="button" className={className} disabled={action.isPending} onClick={() => (!ask || window.confirm(ask)) && action.mutate(input, { onSuccess: onDone })}>{children}</button>
);
export const Facts = ({ items }) => <dl className="facts">{items.filter(Boolean).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v ?? '–'}</dd></div>)}</dl>;

export function Modal({ title, onClose, children }) {
  const ref = useRef();
  useEffect(() => { ref.current.showModal(); }, []);
  return (
    <dialog ref={ref} aria-label={title} onCancel={(e) => { if (e.target === ref.current) { e.preventDefault(); onClose(); } }}>
      <div className="head"><h2>{title}</h2><button type="button" aria-label="Close" onClick={onClose}>✕</button></div>
      {children}
    </dialog>
  );
}

// ---- Tables ----
/** columns: [title, key or (row) => content, 'num' to align right] */
export function Table({ columns, rows, rowKey = 'id', empty = 'Nothing here.' }) {
  if (!rows.length) return <p className="muted">{empty}</p>;
  return (
    <div className="scroll"><table>
      <thead><tr>{columns.map(([title, , cls]) => <th key={title} className={cls}>{title}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => (
        <tr key={r[rowKey] ?? i}>{columns.map(([title, get, cls]) => <td key={title} className={cls}>{typeof get === 'function' ? get(r) : r[get] ?? '–'}</td>)}</tr>
      ))}</tbody>
    </table></div>
  );
}
export function Pager({ data, onPage }) {
  const { page, limit, total, items } = data, last = total === undefined ? null : Math.ceil(total / limit);
  if (page === 1 && (last === null ? items.length < limit : last <= 1)) return null;
  return (
    <div className="row">
      <button disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
      <span>Page {page}{last !== null && ` of ${last}`}</span>
      <button disabled={last === null ? items.length < limit : page >= last} onClick={() => onPage(page + 1)}>Next</button>
    </div>
  );
}
/** A page with a filtered list. Filters live in the address bar. filters: { status: ['a', 'b'], q: 'Search text' } */
export function ListPage({ title, path, columns, filters = {}, actions, note, rowKey, fixed = {}, children }) {
  const [params, setParams] = useSearchParams();
  const values = Object.fromEntries([...params].filter(([k]) => k === 'page' || k in filters));
  const list = useGet(path + query({ ...values, ...fixed }), { placeholderData: (previous) => previous });
  const change = (patch) => setParams(Object.fromEntries(Object.entries({ ...values, page: '', ...patch }).filter(([, v]) => v !== '')));
  return (
    <>
      <div className="head"><h1>{title}</h1><div className="row">{actions}</div></div>
      {note && <p className="muted">{note}</p>}
      {Object.keys(filters).length > 0 && (
        <form className="row" key={params.toString()} onSubmit={(e) => { e.preventDefault(); change(Object.fromEntries(new FormData(e.currentTarget))); }}>
          {Object.entries(filters).map(([name, f]) => (Array.isArray(f)
            ? <select key={name} name={name} aria-label={words(name)} defaultValue={values[name] ?? ''} onChange={(e) => e.currentTarget.form.requestSubmit()}>
                <option value="">{words(name)}: all</option>{f.map((o) => { const [v, l] = Array.isArray(o) ? o : [o, words(o)]; return <option key={v} value={v}>{l}</option>; })}
              </select>
            : <input key={name} name={name} placeholder={f} aria-label={f} defaultValue={values[name] ?? ''} />))}
          <button>Search</button>
        </form>
      )}
      <Loaded query={list}>{(d) => <><Table columns={columns} rows={d.items} rowKey={rowKey} /><Pager data={d} onPage={(page) => change({ page: String(page) })} /></>}</Loaded>
      {children}
    </>
  );
}

// ---- Forms ----
const pad = (n) => String(n).padStart(2, '0');
/** What <input type="datetime-local"> wants, in the time of this computer */
export const localTime = (v = new Date()) => { const d = new Date(v); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
export const today = () => localTime().slice(0, 10);
const plain = (n) => n.toFixed(8).replace(/\.?0+$/, '');

const TYPES = { // how a stored value is shown, and what is sent for the text in the field
  text: { show: String, send: (s) => s }, textarea: { show: String, send: (s) => s },
  number: { show: String, send: Number, input: { type: 'number', step: 1 } },
  money: { show: String, send: (s) => s, input: { inputMode: 'decimal', pattern: '\\d+(\\.\\d{1,2})?', title: 'An amount such as 1180.50' } },
  decimal: { show: String, send: (s) => s, input: { inputMode: 'decimal' } },
  percent: { show: (v) => plain(Number(v) * 100), send: (s) => plain(Number(s) / 100), input: { type: 'number', step: 'any', min: 0, max: 100 } },
  date: { show: String, send: (s) => s, input: { type: 'date' } },
  datetime: { show: localTime, send: (s) => new Date(s).toISOString(), input: { type: 'datetime-local' } },
  email: { show: String, send: (s) => s, input: { type: 'email' } },
  password: { show: String, send: (s) => s, input: { type: 'password' } },
  code: { show: String, send: (s) => s, input: { inputMode: 'numeric', pattern: '\\d{6}', autoComplete: 'one-time-code', title: '6 digits' } },
  attributes: { // {"size":"M"} <-> size=M, colour=blue
    show: (v) => Object.entries(v).map(([k, x]) => `${k}=${x}`).join(', '),
    send: (s) => Object.fromEntries(s.split(',').map((p) => p.split('=').map((x) => x.trim())).filter(([k, v]) => k && v)), empty: {},
  },
};
const typeOf = (f) => TYPES[f.type] ?? TYPES.text;
const shown = (f, record) => { const v = record ? record[f.name] : f.value; return v == null ? '' : typeOf(f).show(v); };

/**
 * One form for new and existing records. With a record, only what was changed is sent, and an emptied field becomes null.
 * field: { name, label, type, required, options: [value | [value, label]], from: '/path' (a list to choose an id from), help, value (at first) }
 * More types: checkbox (true/false), flag (1/0), pictures (a list of files; many: more than one). Field: a component of its own, which renders an input with the props in `input`.
 */
export function RecordForm({ fields, record, action, onSubmit, onDone, submit = 'Save', children }) {
  const [unchanged, setUnchanged] = useState(false);
  const send = (e) => {
    e.preventDefault();
    const form = e.currentTarget, data = {};
    for (const f of fields) {
      const el = form.elements[f.name];
      if (f.type === 'checkbox' || f.type === 'flag') {
        const v = f.type === 'flag' ? Number(el.checked) : el.checked;
        if (!record || v !== record[f.name]) data[f.name] = v;
        continue;
      }
      if (f.type === 'pictures') { if (el.files.length) data[f.name] = [...el.files]; continue; }
      const s = f.type === 'password' ? el.value : el.value.trim();
      if (s === (record ? shown(f, record) : '')) continue;
      data[f.name] = s === '' ? typeOf(f).empty ?? null : f.from || f.number ? Number(s) : typeOf(f).send(s);
    }
    setUnchanged(!!record && !Object.keys(data).length);
    if (record && !Object.keys(data).length) return;
    const options = { onSuccess: (r) => { if (!record) form.reset(); onDone?.(r); } };
    if (onSubmit) onSubmit(data, options); else action.mutate(data, options);
  };
  return (
    <form className="form" onSubmit={send}>
      {fields.map((f) => <FormField key={f.name} f={f} record={record} />)}
      {children}
      <ErrorBox error={action.error} />
      <button className="primary" disabled={action.isPending}>{action.isPending ? 'Please wait…' : submit}</button>
      {unchanged && <p className="muted" role="status">Nothing was changed.</p>}
    </form>
  );
}
function FormField({ f, record }) {
  const from = useAll(f.from);
  const initial = shown(f, record), label = f.label ?? words(f.name);
  if (f.type === 'checkbox' || f.type === 'flag') {
    const on = record ? !!record[f.name] : !!(f.value ?? f.type === 'flag');
    return <label className="check"><input type="checkbox" name={f.name} defaultChecked={on} /> {label}</label>;
  }
  if (f.type === 'pictures') return <PicturesField f={f} label={label} />;
  if (f.from && from.isPending) return <p>Loading…</p>; // the choice cannot be set before the options exist
  const options = f.from ? from.data?.map((r) => [r.id, r.name ?? r[f.show]]) : f.options;
  const common = { name: f.name, required: f.required, defaultValue: initial };
  if (f.Field) return <f.Field {...f} label={label} input={{ rows: f.rows ?? 4, maxLength: f.max, ...common }} />;
  return (
    <label className="field">
      <span>{label}{!f.required && <small> (optional)</small>}</span>
      {options ? <select {...common}><option value="">{f.none ?? 'Choose…'}</option>{options.map((o) => { const [v, l] = Array.isArray(o) ? o : [o, words(o)]; return <option key={v} value={v}>{l}</option>; })}</select>
        : f.type === 'textarea' ? <textarea rows={f.rows ?? 4} maxLength={f.max} {...common} />
        : <input {...typeOf(f).input} maxLength={f.max} minLength={f.min} {...f.input} {...common} />}
      {f.help && <small>{f.help}</small>}
      <ErrorBox error={from.error} />
    </label>
  );
}

export const PICTURE_TYPES = 'image/jpeg,image/png,image/webp';
function PicturesField({ f, label }) {
  const [urls, setUrls] = useState([]);
  useEffect(() => () => urls.forEach((u) => URL.revokeObjectURL(u)), [urls]);
  return (
    <label className="field">
      <span>{label}<small> (optional)</small></span>
      <input type="file" name={f.name} accept={PICTURE_TYPES} multiple={f.many} onChange={(e) => setUrls([...e.target.files].map((x) => URL.createObjectURL(x)))} />
      {f.help && <small>{f.help}</small>}
      {urls.length > 0 && <span className="row">{urls.map((u) => <img key={u} className="thumb" src={u} alt="" />)}</span>}
    </label>
  );
}

/** Search and choose. path answers ?q= with items. */
export function Picker({ path, label, text, onPick }) {
  const [typed, setTyped] = useState(''), [q, setQ] = useState('');
  const found = useGet(q && `${path}${query({ q, limit: 10 })}`);
  useEffect(() => { const t = setTimeout(() => setQ(typed.trim()), 300); return () => clearTimeout(t); }, [typed]);
  return (
    <div className="field">
      <label className="field"><span>{label}</span><input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} /></label>
      {q && <Loaded query={found}>{(d) => (d.items.length === 0 ? <small>Nothing found.</small>
        : <div className="picks">{d.items.map((r) => <button type="button" key={r.id ?? r.user_id} onClick={() => { onPick(r); setTyped(''); setQ(''); }}>{text(r)}</button>)}</div>)}</Loaded>}
    </div>
  );
}
export function FileButton({ label, accept, action, onFile }) {
  return (
    <div><label className="field"><span>{action.isPending ? 'Uploading…' : label}</span>
      <input type="file" accept={accept} disabled={action.isPending} onChange={(e) => { const [f] = e.target.files; e.target.value = ''; if (f) onFile(f); }} /></label>
    <ErrorBox error={action.error} /></div>
  );
}
/** The name behind an id */
export function NameOf({ path, id }) {
  const all = useAll(id == null ? null : path);
  return id == null ? '–' : all.data?.find((r) => r.id === id)?.name ?? `#${id}`;
}
export const UserLink = ({ id, children }) => (id ? <Link to={`/users/${id}`}>{children ?? `#${id}`}</Link> : '–');
