import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { adminUrl, api, upload, useAll, useCan, useGet, useMe, useSend } from '../api.js';
import { Badge, Do, ErrorBox, Facts, FileButton, ListPage, Loaded, Modal, OnOff, RecordForm, UserLink, When, words } from '../ui.jsx';

// ---- Users and staff ----
const ROLES = ['customer', 'admin', 'support', 'finance', 'content'];
export function Users() {
  const can = useCan(), [inviting, setInviting] = useState(false), invite = useSend((b) => api.post('/staff', b));
  return (
    <ListPage title="Users and staff" path="/users" rowKey="user_id" filters={{ q: 'Name, email or phone', role: ROLES }} actions={can() && <button className="primary" onClick={() => { invite.reset(); setInviting(true); }}>Invite staff</button>}
      columns={[['Name', (u) => <UserLink id={u.user_id}>{u.first_name} {u.last_name}</UserLink>], ['Email', 'email'], ['Phone', 'ph_no'], ['Role', (u) => words(u.role)], ['Status', (u) => <OnOff value={u.status} off="blocked" />], ['Since', (u) => <When value={u.created_at} />]]}>
      {inviting && <Modal title="Invite staff" onClose={() => setInviting(false)}>
        {invite.data ? <p role="status">We mailed a code to {invite.data.email}. It is valid for a day. On the sign-in page they choose “I was invited”.</p>
          : <RecordForm action={invite} submit="Send invitation" fields={[{ name: 'first_name', required: true, max: 50 }, { name: 'last_name', required: true, max: 50 }, { name: 'email', type: 'email', required: true },
              { name: 'role', required: true, options: [['support', 'Support: orders, returns, tickets'], ['finance', 'Finance: refunds, stock, books'], ['content', 'Content: products, discounts, reviews'], ['admin', 'Admin: everything']], help: 'For a new code, send the same invitation again.' }]} />}
      </Modal>}
    </ListPage>
  );
}
export function User() {
  const { id } = useParams();
  return <Loaded query={useGet(`/users/${id}`)}>{(u) => <UserDetails u={u} />}</Loaded>;
}
function UserDetails({ u }) {
  const can = useCan(), { data: me } = useMe(), self = me.user_id === u.user_id, [editing, setEditing] = useState(false);
  const save = useSend((b) => api.patch(`/users/${u.user_id}`, b)), erase = useSend(() => api.post(`/users/${u.user_id}/anonymise`));
  return (
    <>
      <h1>{u.first_name} {u.last_name} {u.anonymised_at ? <Badge>erased</Badge> : <OnOff value={u.status} off="blocked" />}</h1>
      <div className="row">
        {u.role === 'customer' && <Link className="button" to={`/orders?q=${encodeURIComponent(u.email)}`}>Orders</Link>}
        {can() && !u.anonymised_at && <button onClick={() => setEditing(true)}>Edit</button>}
        {can() && !u.anonymised_at && !self && <Do action={erase} ask={`Erase the personal data of ${u.email}? This CANNOT be undone. Orders and invoices stay, as tax law requires.`}>Erase personal data</Do>}
      </div>
      <ErrorBox error={erase.error} />
      <Facts items={[['Email', <>{u.email} {!u.email_verified && '(not confirmed)'}</>], ['Phone', u.ph_no], ['Role', words(u.role)], ['Since', <When key="w" value={u.created_at} />], ['Legal hold', u.legal_hold ? 'yes: data may not be erased' : 'no']]} />
      {editing && <Modal title="Edit user" onClose={() => setEditing(false)}><RecordForm record={u} action={save} onDone={() => setEditing(false)} fields={[{ name: 'first_name', required: true, max: 50 }, { name: 'last_name', required: true, max: 50 }, { name: 'ph_no', label: 'Phone' },
        ...(self ? [] : [{ name: 'role', required: true, options: ROLES }, { name: 'status', label: 'May sign in', type: 'flag' }]), { name: 'legal_hold', label: 'Legal hold: data may not be erased', type: 'checkbox' }]} /></Modal>}
    </>
  );
}

// ---- Reviews ----
export function Reviews() {
  const change = useSend(({ id, ...b }) => api.patch(`/reviews/${id}`, b)), [replying, setReplying] = useState(null);
  return (
    <ListPage title="Reviews" path="/reviews" filters={{ status: ['pending', 'approved', 'rejected'] }} columns={[
      ['Review', (r) => <><strong>{r.rating && '★'.repeat(r.rating)} {r.title}</strong> <small><When value={r.created_at} /> {r.order_id && '· verified purchase'}</small><p className="pre">{r.body}</p>
        <div className="row">{r.media.map((m) => { const url = adminUrl(`/reviews/${r.id}/media/${m.id}`); return m.mime_type.startsWith('video/') ? <video key={m.id} className="thumb" src={url} controls /> : <a key={m.id} href={url} target="_blank" rel="noreferrer"><img className="thumb" src={url} alt="From the review" /></a>; })}</div>
        {r.reply_body && <p className="pre"><b>Our answer:</b> {r.reply_body}</p>}</>],
      ['Product', (r) => (r.product_id ? <Link to={`/products/${r.product_id}`}>{r.product}</Link> : '–')], ['Status', (r) => <Badge>{r.status}</Badge>],
      ['', (r) => <span className="row">{r.status !== 'approved' && <Do action={change} with={{ id: r.id, status: 'approved' }}>Approve</Do>}{r.status !== 'rejected' && <Do action={change} with={{ id: r.id, status: 'rejected' }}>Reject</Do>}<button onClick={() => { change.reset(); setReplying(r); }}>Answer</button></span>]]}>
      {!replying && <ErrorBox error={change.error} />}
      {replying && <Modal title="Answer publicly" onClose={() => setReplying(null)}><RecordForm record={replying} action={change} onSubmit={(b, o) => change.mutate({ ...b, id: replying.id }, o)} onDone={() => setReplying(null)} fields={[{ name: 'reply_body', label: 'Answer', type: 'textarea', required: true, max: 5000 }]} /></Modal>}
    </ListPage>
  );
}

// ---- Tickets ----
export function Tickets() {
  const { data: me } = useMe();
  return <ListPage title="Tickets" path="/tickets" filters={{ status: ['open', 'in_progress', 'resolved', 'closed'], priority: ['high', 'medium', 'low'], assigned_to: [[me.user_id, 'Mine']] }}
    columns={[['Ticket', (t) => <Link to={`/tickets/${t.id}`}>{t.ticket_no}</Link>], ['Subject', 'subject'], ['Customer', (t) => <UserLink id={t.user_id}>{t.customer}</UserLink>], ['Status', (t) => <Badge>{t.status}</Badge>], ['Priority', (t) => <Badge>{t.priority}</Badge>],
      ['Since', (t) => <When value={t.created_at} />], ['Answer before', (t) => (t.first_response_at ? 'answered' : <When value={t.first_response_due} />)]]} />;
}
export function Ticket() {
  const { id } = useParams();
  return <Loaded query={useGet(`/tickets/${id}`)}>{(t) => <TicketDetails t={t} />}</Loaded>;
}
function TicketDetails({ t }) {
  const change = useSend((b) => api.patch(`/tickets/${t.id}`, b)), reply = useSend((b) => api.post(`/tickets/${t.id}/replies`, b)), attach = useSend((f) => upload(`/tickets/${t.id}/media`, f));
  const support = useAll('/users?role=support'), admins = useAll('/users?role=admin'), staff = [...support.data ?? [], ...admins.data ?? []].filter((u) => u.status === 1);
  const pick = (name, options, none) => (
    <label className="field"><span>{words(name)}</span><select value={t[name] ?? ''} disabled={change.isPending} onChange={(e) => change.mutate({ [name]: e.target.value === '' ? null : name === 'assigned_to' ? Number(e.target.value) : e.target.value })}>
      {none && <option value="">{none}</option>}{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
  );
  return (
    <>
      <h1>{t.subject}</h1>
      <div className="row">
        {pick('status', ['open', 'in_progress', 'resolved', 'closed'].map((s) => [s, words(s)]))}{pick('priority', ['low', 'medium', 'high'].map((s) => [s, words(s)]))}
        {pick('assigned_to', [...staff.map((u) => [u.user_id, `${u.first_name} ${u.last_name}`]), ...(t.assigned_to && !staff.some((u) => u.user_id === t.assigned_to) ? [[t.assigned_to, `#${t.assigned_to}`]] : [])], 'Nobody')}
      </div>
      <ErrorBox error={change.error} />
      <Facts items={[['Ticket', t.ticket_no], ['Customer', <UserLink key="u" id={t.user_id}>{t.customer}</UserLink>], ['Email', t.email], ['Order', t.order_id && <Link key="o" to={`/orders/${t.order_id}`}>Open the order</Link>], ['Since', <When key="w" value={t.created_at} />]]} />
      <p className="box pre">{t.body}</p>
      {t.replies.map((r) => <div key={r.id} className={`box ${r.role === 'customer' ? '' : 'ours'}`}><b>{r.author}</b> <small><When value={r.created_at} /></small><p className="pre">{r.body}</p></div>)}
      {t.media.length > 0 && <ul>{t.media.map((m) => <li key={m.id}><a href={adminUrl(`/tickets/${t.id}/media/${m.id}`)} target="_blank" rel="noreferrer">{m.original_filename}</a></li>)}</ul>}
      {t.status !== 'closed' && <><RecordForm action={reply} submit="Send answer" fields={[{ name: 'body', label: 'Answer', type: 'textarea', required: true, max: 10000 }]} />
        <FileButton label="Attach a file (picture, video or PDF)" accept="image/jpeg,image/png,image/webp,video/mp4,application/pdf" action={attach} onFile={(f) => attach.mutate(f)} /></>}
    </>
  );
}

export const WhatsApp = () => (
  <ListPage title="WhatsApp log" path="/whatsapp-messages" filters={{ status: ['pending', 'sent', 'delivered', 'read', 'failed'] }}
    columns={[['Created', (m) => <When value={m.created_at} />], ['Customer', (m) => <UserLink id={m.user_id} />], ['Message', (m) => words(m.template)], ['Order', (m) => (m.entity_type === 'order' ? <Link to={`/orders/${m.entity_id}`}>Open</Link> : '–')], ['Status', (m) => <Badge>{m.status}</Badge>], ['Problem', 'error_message']]} />
);
