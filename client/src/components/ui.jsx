// Small building blocks. Plain on purpose: restyle or replace them freely.
import { useState } from 'react';
import { fileUrl } from '../api/client.js';

/** Money arrives as a string ("1180.00") and is only ever displayed. Intl takes strings as they are. */
export const Money = ({ value, currency = 'INR' }) => (value == null ? null : new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(value));
export const DateText = ({ value }) => (value ? new Date(value).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : null);
export const Badge = ({ children }) => <span className="badge">{String(children).replaceAll('_', ' ')}</span>;
export const Picture = ({ path, alt = '' }) => (path ? <img className="picture" src={fileUrl(path)} alt={alt} /> : <div className="picture empty">No picture</div>);

export function ErrorBox({ error }) {
  if (!error) return null;
  const fields = Array.isArray(error.details) ? error.details : [];
  return (
    <div className="error" role="alert">
      {error.message}
      {fields.length > 0 && <ul>{fields.map((f, i) => <li key={i}>{f.field}: {f.message}</li>)}</ul>}
    </div>
  );
}

/** Shows loading and errors of a query; children(data) once it is there. */
export function Loaded({ query, children }) {
  if (query.data !== undefined) return children(query.data);
  if (query.error) return <ErrorBox error={query.error} />;
  return <p>Loading…</p>;
}

export const Field = ({ label, as: Tag = 'input', children, ...props }) => (
  <label className="field"><span>{label}</span><Tag {...props}>{children}</Tag></label>
);

/** onSubmit gets the fields as an object, empty ones left out and checkboxes as true/false. action = a hook from api/hooks.js */
export function Form({ onSubmit, action, submit = 'Save', children }) {
  const send = (e) => {
    e.preventDefault();
    const data = {};
    for (const el of e.currentTarget.elements) {
      if (!el.name) continue;
      if (el.type === 'checkbox') data[el.name] = el.checked;
      else if (el.type === 'password') data[el.name] = el.value; // never trimmed
      else if (el.type !== 'radio' || el.checked) { if (el.value.trim() !== '') data[el.name] = el.value.trim(); }
    }
    onSubmit(data, e.currentTarget);
  };
  return (
    <form className="form" onSubmit={send}>
      {children}
      <ErrorBox error={action?.error} />
      <button disabled={action?.isPending}>{action?.isPending ? 'Please wait…' : submit}</button>
    </form>
  );
}

export function FileButton({ label, accept, action, onFile }) {
  return (
    <div>
      <label className="field"><span>{action.isPending ? 'Uploading…' : label}</span>
        <input type="file" accept={accept} disabled={action.isPending} onChange={(e) => { const [f] = e.target.files; e.target.value = ''; if (f) onFile(f); }} />
      </label>
      <ErrorBox error={action.error} />
    </div>
  );
}

export function Pager({ data, onPage }) {
  const pages = Math.ceil(data.total / data.limit);
  if (pages <= 1) return null;
  return (
    <div className="row">
      <button disabled={data.page <= 1} onClick={() => onPage(data.page - 1)}>Previous</button>
      <span>Page {data.page} of {pages}</span>
      <button disabled={data.page >= pages} onClick={() => onPage(data.page + 1)}>Next</button>
    </div>
  );
}

export function QtyInput({ value, onChange, disabled }) {
  const [text, setText] = useState(null); // while typing; sent on leaving the field
  const done = () => {
    const n = Number(text);
    if (text !== null && Number.isInteger(n) && n >= 1 && n <= 999 && n !== value) onChange(n);
    setText(null);
  };
  return <input className="qty" type="number" min="1" max="999" aria-label="Quantity" disabled={disabled} value={text ?? value}
    onChange={(e) => setText(e.target.value)} onBlur={done} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />;
}

/** "Chrome on Windows" from what a browser says about itself; good enough to recognise your own */
export function deviceName(agent = '') {
  const find = (list) => list.find(([, re]) => re.test(agent))?.[0];
  const browser = find([['Edge', /Edg/], ['Opera', /OPR/], ['Firefox', /Firefox|FxiOS/], ['Chrome', /Chrome|CriOS/], ['Safari', /Safari/]]);
  const system = find([['Android', /Android/], ['iPhone or iPad', /iPhone|iPad/], ['Windows', /Windows/], ['Mac', /Mac OS/], ['Linux', /Linux/]]);
  return [browser ?? 'Unknown browser', system].filter(Boolean).join(' on ');
}
