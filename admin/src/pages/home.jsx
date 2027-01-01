import { Link } from 'react-router';
import { useCan, useGet, useMe } from '../api.js';
import { Icon } from '../icons.jsx';
import { ErrorBox, Loaded, Table } from '../ui.jsx';

/** One thing that may need attention: how many, and where to go */
function Todo({ title, icon, path, to, roles, bad }) {
  const show = useCan()(...roles), list = useGet(show ? path : null, { refetchInterval: 60_000 });
  if (!show) return null;
  const n = list.data && (list.data.total ?? list.data.items.length);
  return <Link to={to} className={`tile ${n > 0 ? (bad ? 'todo bad' : 'todo') : ''}`}><Icon name={icon} /><strong>{n ?? (list.error ? '!' : '…')}</strong>{title}<ErrorBox error={list.error} /></Link>;
}
export function Home() {
  const { data: me } = useMe(), can = useCan(), CARE = ['support', 'finance'];
  const books = useGet(can('finance') ? '/reports/books-check' : null);
  return (
    <>
      <h1>Hello {me.first_name}</h1>
      <p className="muted">What needs your attention today. Green boxes have something to do, red ones a problem.</p>
      <div className="tiles">
        <Todo title="Orders to pack" icon="box" path="/orders?status=confirmed&limit=1" to="/orders?status=confirmed" roles={CARE} />
        <Todo title="Orders to ship" icon="truck" path="/orders?status=processing&limit=1" to="/orders?status=processing" roles={CARE} />
        <Todo title="Shipped without an invoice" icon="file" path="/orders?invoice=missing&limit=1" to="/orders?invoice=missing" roles={CARE} />
        <Todo title="Fraud checks" icon="shield" path="/orders?risk_status=review&limit=1" to="/orders?risk_status=review" roles={CARE} />
        <Todo title="Return requests" icon="back" path="/returns?status=requested&limit=1" to="/returns?status=requested" roles={CARE} />
        <Todo title="Returns to refund" icon="rupee" path="/reports/returns-to-refund?limit=1000" to="/reports/returns-to-refund" roles={CARE} />
        <Todo title="Cancelled or overpaid orders to refund" icon="rupee" path="/reports/refunds-owed?limit=1000" to="/reports/refunds-owed" roles={CARE} />
        <Todo title="New tickets" icon="chat" path="/tickets?status=open&limit=1" to="/tickets?status=open" roles={['support']} />
        <Todo title="Late tickets" icon="clock" bad path="/reports/sla-breaches?limit=1000" to="/reports/sla-breaches" roles={['support']} />
        <Todo title="Reviews to check" icon="star" path="/reviews?status=pending&limit=1" to="/reviews?status=pending" roles={['support', 'content']} />
        <Todo title="Products to reorder" icon="tag" path="/reports/reorder-alerts?limit=1000" to="/reports/reorder-alerts" roles={['support', 'finance', 'content']} />
        <Todo title="Emails that failed" icon="mail" bad path="/email-logs?status=failed&limit=1" to="/email-logs?status=failed" roles={['support']} />
        <Todo title="Server errors" icon="alert" bad path="/error-logs?resolved=false&limit=1" to="/error-logs?resolved=false" roles={[]} />
      </div>
      {can('finance') && <Loaded query={books}>{(d) => {
        const wrong = d.items.filter((r) => Number(r.difference) !== 0);
        return wrong.length === 0 ? <p className="ok"><Icon name="shield" />The books match the shop.</p> : (
          <><h2>The books do not match the shop</h2><Table rows={wrong} rowKey="item" columns={[['Item', 'item'], ['Books', 'books', 'num'], ['Shop', 'shop', 'num'], ['Difference', 'difference', 'num']]} /></>
        );
      }}</Loaded>}
    </>
  );
}
