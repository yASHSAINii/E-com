import { QRCodeSVG } from 'qrcode.react';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate } from 'react-router';
import { api, publicPost, useGet, useSend } from '../api.js';
import { Badge, deviceName, Do, ErrorBox, Loaded, RecordForm, When } from '../ui.jsx';

const EMAIL = { name: 'email', type: 'email', required: true, input: { autoComplete: 'username' } };
const CODE = { name: 'code', label: '6-digit code', type: 'code', required: true };
const NEW = { name: 'password', label: 'New password (at least 10 characters)', type: 'password', required: true, min: 10, max: 128, input: { autoComplete: 'new-password' } };

export function Login() {
  const { state } = useLocation(), navigate = useNavigate(), qc = useQueryClient();
  const [step, setStep] = useState(null); // { challenge, method } after the password
  const password = useSend((b) => api.post('/auth/login', b));
  const verify = useSend((b) => api.post('/auth/verify', { ...b, challenge: step.challenge }));
  return (
    <main className="narrow">
      <img className="logo" src="/logo.png" alt="Prahar Drones" width="720" height="628" />
      <h1>Sign in</h1>
      {!step ? (
        <>
          <RecordForm key="password" action={password} submit="Continue" onDone={setStep} fields={[EMAIL, { name: 'password', type: 'password', required: true, input: { autoComplete: 'current-password' } }]} />
          <p><Link to="/set-password">Forgot your password?</Link> · <Link to="/set-password?invited">I was invited</Link></p>
        </>
      ) : (
        <>
          <p>{step.method === 'totp' ? 'Enter the code from your authenticator app.' : 'We mailed you a code. Please enter it here.'}</p>
          <RecordForm key="code" action={verify} submit="Sign in" fields={[CODE]} onDone={async () => { await qc.resetQueries(); navigate(state?.from ?? '/', { replace: true }); }} />
          <button className="link" onClick={() => { setStep(null); password.reset(); verify.reset(); }}>Start again</button>
        </>
      )}
    </main>
  );
}

export function SetPassword() {
  const invited = useLocation().search === '?invited', navigate = useNavigate();
  const [sent, setSent] = useState(false);
  const ask = useSend((b) => publicPost('/auth/forgot-password', b));
  const save = useSend((b) => (invited ? api.post('/auth/accept-invite', b) : publicPost('/auth/reset-password', b)));
  return (
    <main className="narrow">
      <img className="logo" src="/logo.png" alt="Prahar Drones" width="720" height="628" />
      <h1>{invited ? 'Welcome! Choose a password' : 'Forgot your password?'}</h1>
      {!invited && !sent && <RecordForm key="ask" action={ask} submit="Send me a code" fields={[EMAIL]} onDone={() => setSent(true)} />}
      {(invited || sent) && <><p>{invited ? 'The code is in your invitation email.' : 'If this account exists, a code is on its way.'}</p>
        <RecordForm key="save" action={save} fields={[EMAIL, CODE, NEW]} onDone={() => navigate('/login')} /></>}
      <p><Link to="/login">Back to sign-in</Link></p>
    </main>
  );
}

export function Security() {
  const change = useSend((b) => api.post('/auth/change-password', b)), start = useSend(() => api.post('/auth/totp')), confirm = useSend((b) => api.post('/auth/totp/confirm', b));
  return (
    <>
      <h1>Your sign-in</h1>
      <h2>Authenticator app</h2>
      <p className="muted">Safer and faster than codes by email. Works with Google Authenticator, Authy, 1Password and others.</p>
      {!start.data && <Do action={start}>Set up an authenticator app</Do>}
      <ErrorBox error={start.error} />
      {start.data && !confirm.isSuccess && (
        <>
          <p>Scan this with the app, then enter the code it shows.</p>
          <QRCodeSVG value={start.data.otpauth_url} size={180} marginSize={4} title="QR code for the authenticator app" />
          <p>No camera? Type this key: <code>{start.data.secret}</code></p>
          <RecordForm action={confirm} submit="Confirm" fields={[CODE]} />
        </>
      )}
      <p role="status">{confirm.data?.message}</p>
      <h2>Password</h2>
      <RecordForm action={change} submit="Change password" fields={[{ name: 'current_password', type: 'password', required: true, input: { autoComplete: 'current-password' } }, { ...NEW, name: 'new_password' }]} />
      <p role="status">{change.data?.message}</p>
      <Devices />
    </>
  );
}

function Devices() {
  const list = useGet('/auth/sessions'), end = useSend((id) => api.delete(`/auth/sessions/${id}`)), others = useSend(() => api.post('/auth/sessions/sign-out-others'));
  return (
    <>
      <h2>Where you are signed in</h2>
      <Loaded query={list}>{(d) => (
        <>
          {d.items.map((s) => (
            <div key={s.id} className="row box">
              <span className="grow">{deviceName(s.user_agent ?? '')} <small className="muted">{s.ip_address}, since <When value={s.created_at} /></small></span>
              {s.current ? <Badge>this device</Badge> : <Do action={end} with={s.id}>Sign out</Do>}
            </div>
          ))}
          {d.items.length > 1 && <Do action={others} ask="Sign out everywhere else?">Sign out all other devices</Do>}
        </>
      )}</Loaded>
      <ErrorBox error={end.error ?? others.error} />
      <p className="muted">Is one of them not yours? Sign it out and change your password.</p>
    </>
  );
}

const TARGETS = { ticket: '/tickets/', order: '/orders/', return: '/returns/', product: '/products/' };
export function Notifications() {
  const list = useGet('/notifications?limit=50'), read = useSend((id) => api.post(`/notifications/${id}/read`));
  return (
    <>
      <h1>Notifications</h1>
      <Loaded query={list}>{(d) => (d.items.length === 0 ? <p className="muted">Nothing new.</p> : d.items.map((n) => (
        <div key={n.id} className="row box">
          <span className="grow">{n.read_at ? n.message : <b>{n.message}</b>} <small><When value={n.created_at} /></small></span>
          {TARGETS[n.entity_type] && <Link to={TARGETS[n.entity_type] + n.entity_id}>Open</Link>}
          {!n.read_at && <Do action={read} with={n.id}>Mark as read</Do>}
        </div>
      )))}</Loaded>
    </>
  );
}
