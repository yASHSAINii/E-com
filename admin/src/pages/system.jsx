import { Link } from 'react-router';
import { api, useCan, useGet, useSend } from '../api.js';
import { Badge, Do, ErrorBox, ListPage, Loaded, Table, UserLink, When, words } from '../ui.jsx';

const every = (s) => (s >= 86400 ? `${s / 86400} day(s)` : s >= 60 ? `${s / 60} min` : `${s} s`);

/** On every page: without the worker nobody gets a sign-in code. */
export function WorkerWarning() {
  const { data } = useGet('/system', { refetchInterval: 60_000 }), can = useCan();
  if (!data || data.worker_running) return null;
  return <div className="error no-print" role="alert">The worker is not running: no emails, no sign-in codes, and unpaid orders keep their stock. Start it with <code>npm run worker</code> in the server folder. {can() && <Link to="/system">Details</Link>}</div>;
}

export function System() {
  const system = useGet('/system', { refetchInterval: 15_000 });
  return (
    <>
      <h1>Background jobs</h1>
      <p className="muted">The worker does these by itself. See also the <Link to="/error-logs?resolved=false">errors of the server</Link> and the <Link to="/email-logs?status=failed">emails that failed</Link>.</p>
      <Loaded query={system}>{(d) => (
        <Table rows={d.jobs} rowKey="name" empty="The worker has never run." columns={[
          ['Job', (j) => words(j.name)], ['Runs every', (j) => every(j.every_seconds)], ['Last run', (j) => <When value={j.last_run_at} />],
          ['Status', (j) => <Badge>{j.failing ? 'failed' : j.late ? 'late' : 'active'}</Badge>],
          ['Last problem', (j) => (j.last_error ? <>{j.last_error} <small className="muted"><When value={j.last_error_at} /></small></> : '–')],
        ]} />
      )}</Loaded>
    </>
  );
}

export function ErrorLog() {
  const resolve = useSend((id) => api.post(`/error-logs/${id}/resolve`));
  return (
    <ListPage title="Errors" path="/error-logs" filters={{ resolved: [['false', 'Open'], ['true', 'Fixed']] }}
      note="Unexpected errors of the server, kept for 90 days. “Fixed” ticks off all with the same message."
      columns={[['When', (e) => <When value={e.occurred_at} />], ['Where', (e) => `${e.http_method ?? ''} ${e.endpoint ?? ''}`],
        ['What', (e) => <details><summary>{e.message}</summary><pre className="scroll">{e.stack_trace}</pre></details>], ['User', (e) => <UserLink id={e.user_id} />],
        ['', (e) => (e.resolved ? <Badge>resolved</Badge> : <Do action={resolve} with={e.id}>Fixed</Do>)]]}>
      <ErrorBox error={resolve.error} />
    </ListPage>
  );
}

export const EmailLog = () => (
  <ListPage title="Email log" path="/email-logs" filters={{ email: 'Email address', status: ['pending', 'sent', 'failed'] }}
    note="Contents are not shown, because they can hold sign-in codes. A mail is tried 6 times before it counts as failed."
    columns={[['Created', (m) => <When value={m.created_at} />], ['To', (m) => <UserLink id={m.user_id}>{m.recipient_email}</UserLink>], ['Subject', 'subject'],
      ['Order', (m) => (m.entity_type === 'order' ? <Link to={`/orders/${m.entity_id}`}>Open</Link> : '–')], ['Status', (m) => <Badge>{m.status}</Badge>], ['Tries', 'attempts', 'num'], ['Problem', 'error_message']]} />
);
