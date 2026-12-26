import { useState } from 'react';
import { Link, NavLink, Outlet, useNavigate, useParams, useSearchParams } from 'react-router';
import { fileUrl, ticketFileUrl } from '../api/client.js';
import { useAddresses, useChangePassword, useCreateTicket, useDeleteAddress, useDeleteReview, useDevices, useMe, useMyReviews, useNotifications, useReadNotification, useReplyTicket,
  useSetWishlist, useSignOutDevice, useSignOutOthers, useTicket, useTickets, useUpdateMe, useUploadReviewFile, useUploadTicketFile, useWishlist } from '../api/hooks.js';
import { AddressForm, AddressText } from '../components/AddressForm.jsx';
import { Badge, DateText, deviceName, ErrorBox, Field, FileButton, Form, Loaded, Money, Pager } from '../components/ui.jsx';

const IMAGES = 'image/jpeg,image/png,image/webp';

export const AccountLayout = () => (
  <>
    <nav className="row">
      <NavLink to="/account" end>Profile</NavLink><NavLink to="/account/addresses">Addresses</NavLink><NavLink to="/account/wishlist">Saved</NavLink>
      <NavLink to="/account/reviews">Reviews</NavLink><NavLink to="/account/tickets">Help</NavLink><NavLink to="/account/notifications">Notifications</NavLink>
    </nav>
    <Outlet />
  </>
);

export function Profile() {
  const { data: me } = useMe(), save = useUpdateMe(), password = useChangePassword();
  return (
    <>
      <h1>Your profile</h1>
      <Form action={save} onSubmit={(b) => save.mutate({ ...b, ph_no: b.ph_no ?? null })}>
        <p>{me.email}</p>
        <Field label="First name" name="first_name" required maxLength={50} defaultValue={me.first_name} />
        <Field label="Last name" name="last_name" required maxLength={50} defaultValue={me.last_name} />
        <Field label="Mobile number" name="ph_no" type="tel" defaultValue={me.ph_no ?? ''} />
        <label className="check"><input type="checkbox" name="whatsapp_opt_in" defaultChecked={me.whatsapp_opt_in} /> Send me order updates on WhatsApp</label>
      </Form>
      {save.isSuccess && <p role="status">Saved.</p>}
      <h2>Change password</h2>
      <Form action={password} submit="Change password" onSubmit={(b, form) => password.mutate(b, { onSuccess: () => form.reset() })}>
        <Field label="Current password" name="current_password" type="password" required autoComplete="current-password" />
        <Field label="New password (at least 10 characters)" name="new_password" type="password" required minLength={10} maxLength={128} autoComplete="new-password" />
      </Form>
      <p role="status">{password.data?.message}</p>
      <Devices />
    </>
  );
}

function Devices() {
  const end = useSignOutDevice(), others = useSignOutOthers(), busy = end.isPending || others.isPending;
  return (
    <>
      <h2>Where you are signed in</h2>
      <Loaded query={useDevices()}>{(list) => (
        <>
          {list.map((s) => (
            <div key={s.id} className="row box">
              <span className="grow">{deviceName(s.user_agent ?? '')} <small>{s.ip_address}, since <DateText value={s.created_at} /></small></span>
              {s.current ? <Badge>this device</Badge> : <button disabled={busy} onClick={() => end.mutate(s.id)}>Sign out</button>}
            </div>
          ))}
          {list.length > 1 && <button disabled={busy} onClick={() => window.confirm('Sign out everywhere else?') && others.mutate()}>Sign out all other devices</button>}
        </>
      )}</Loaded>
      <ErrorBox error={end.error ?? others.error} />
      <p>Is one of them not yours? Sign it out and change your password.</p>
    </>
  );
}

export function Addresses() {
  const addresses = useAddresses(), remove = useDeleteAddress();
  const [editing, setEditing] = useState(null); // an address, or {} for a new one
  return (
    <>
      <h1>Your addresses</h1>
      <Loaded query={addresses}>{(list) => list.map((a) => (
        <div key={a.id} className="row box">
          <span className="grow"><AddressText a={a} /> {a.is_default_shipping && <Badge>default</Badge>}</span>
          <button onClick={() => setEditing(a)}>Edit</button>
          <button disabled={remove.isPending} onClick={() => window.confirm('Delete this address?') && remove.mutate(a.id)}>Delete</button>
        </div>
      ))}</Loaded>
      <ErrorBox error={remove.error} />
      {editing ? <><AddressForm key={editing.id ?? 'new'} address={editing} onDone={() => setEditing(null)} /><button className="link" onClick={() => setEditing(null)}>Back</button></>
        : <button onClick={() => setEditing({})}>Add an address</button>}
    </>
  );
}

export function Wishlist() {
  const set = useSetWishlist();
  return (
    <>
      <h1>Saved products</h1>
      <Loaded query={useWishlist()}>{(list) => (list.length === 0 ? <p>Nothing saved yet.</p> : list.map((p) => (
        <div key={p.id} className="row box"><Link className="grow" to={`/products/${p.slug}`}>{p.name}</Link><Money value={p.price_from} /><button onClick={() => set.mutate({ productId: p.id, on: false })}>Remove</button></div>
      )))}</Loaded>
      <ErrorBox error={set.error} />
    </>
  );
}

export function MyReviews() {
  const remove = useDeleteReview();
  return (
    <>
      <h1>Your reviews</h1>
      <p>We check every review before it is shown. To change one, delete it and write it again.</p>
      <ErrorBox error={remove.error} />
      <Loaded query={useMyReviews()}>{(list) => (list.length === 0 ? <p>No reviews yet.</p> : list.map((r) => <MyReview key={r.id} r={r} onDelete={() => remove.mutate(r.id)} />))}</Loaded>
    </>
  );
}
function MyReview({ r, onDelete }) {
  const add = useUploadReviewFile();
  return (
    <article className="box">
      <strong>{r.rating && '★'.repeat(r.rating)} {r.title}</strong> <Badge>{r.status}</Badge>
      <p className="pre">{r.body}</p>
      <div className="row">{r.media.map((m) => (m.endsWith('.mp4') ? <video key={m} className="thumb" src={fileUrl(m)} controls /> : <img key={m} className="thumb" src={fileUrl(m)} alt="" />))}</div>
      {r.status === 'pending' && r.media.length < 5 && <FileButton label="Add a photo or video" accept={`${IMAGES},video/mp4`} action={add} onFile={(file) => add.mutate({ reviewId: r.id, file })} />}
      <button onClick={() => window.confirm('Delete this review?') && onDelete()}>Delete</button>
    </article>
  );
}

export function Tickets() {
  const [page, setPage] = useState(1), [params] = useSearchParams(), orderId = params.get('order');
  const create = useCreateTicket(), navigate = useNavigate();
  return (
    <>
      <h1>Help</h1>
      <Loaded query={useTickets(page)}>{(d) => (
        <>
          {d.items.map((t) => <Link key={t.id} to={`/account/tickets/${t.id}`} className="row box"><strong>{t.ticket_no}</strong><span className="grow">{t.subject}</span><Badge>{t.status}</Badge></Link>)}
          <Pager data={d} onPage={setPage} />
        </>
      )}</Loaded>
      <h2>Ask us something{orderId && ' about this order'}</h2>
      <Form action={create} submit="Send" onSubmit={(b) => create.mutate({ ...b, order_id: orderId ? Number(orderId) : undefined }, { onSuccess: (t) => navigate(`/account/tickets/${t.id}`) })}>
        <Field label="Subject" name="subject" required maxLength={255} />
        <Field label="Message" as="textarea" name="body" required maxLength={10000} />
      </Form>
    </>
  );
}

export function Ticket() {
  const { id } = useParams(), reply = useReplyTicket(id), add = useUploadTicketFile(id);
  return (
    <Loaded query={useTicket(id)}>{(t) => (
      <>
        <h1>{t.subject} <Badge>{t.status}</Badge></h1>
        <p>{t.ticket_no}, <DateText value={t.created_at} /></p>
        <p className="pre box">{t.body}</p>
        {t.replies.map((r) => <div key={r.id} className="box"><b>{r.author === 'you' ? 'You' : 'Support'}</b> <small><DateText value={r.created_at} /></small><p className="pre">{r.body}</p></div>)}
        {t.media.length > 0 && <ul>{t.media.map((m) => <li key={m.id}><a href={ticketFileUrl(t.id, m.id)} target="_blank" rel="noreferrer">{m.original_filename}</a></li>)}</ul>}
        {t.status !== 'closed' && (
          <>
            <Form action={reply} submit="Reply" onSubmit={(b, form) => reply.mutate(b.body, { onSuccess: () => form.reset() })}><Field label="Your answer" as="textarea" name="body" required maxLength={10000} /></Form>
            <FileButton label="Attach a file (picture, video or PDF)" accept={`${IMAGES},video/mp4,application/pdf`} action={add} onFile={(f) => add.mutate(f)} />
          </>
        )}
      </>
    )}</Loaded>
  );
}

const TARGETS = { ticket: '/account/tickets/', order: '/orders/' };
export function Notifications() {
  const read = useReadNotification();
  return (
    <>
      <h1>Notifications</h1>
      <Loaded query={useNotifications()}>{(list) => (list.length === 0 ? <p>Nothing new.</p> : list.map((n) => (
        <div key={n.id} className="row box">
          <span className="grow">{n.read_at ? n.message : <b>{n.message}</b>} <small><DateText value={n.created_at} /></small></span>
          {TARGETS[n.entity_type] && <Link to={TARGETS[n.entity_type] + n.entity_id} onClick={() => !n.read_at && read.mutate(n.id)}>Open</Link>}
          {!n.read_at && <button onClick={() => read.mutate(n.id)}>Mark as read</button>}
        </div>
      )))}</Loaded>
    </>
  );
}
