import { useEffect, useState } from 'react';
import { Link, Navigate, NavLink, Outlet, useLocation } from 'react-router';
import { api, useCan, useGet, useMe, useSend } from './api.js';
import { Icon } from './icons.jsx';
import { WorkerWarning } from './pages/system.jsx';
import { ErrorBox, words } from './ui.jsx';

// [title, address, roles besides admin]; the same roles as in the API
const ALL = ['support', 'finance', 'content'], CARE = ['support', 'finance'], FIN = ['finance'];
export const MENU = {
  Sales: [['Orders', '/orders', CARE], ['Returns', '/returns', CARE], ['Discount codes', '/discount-codes', ALL], ['Gift cards', '/gift-cards', CARE]],
  Catalogue: [['Products', '/products', ALL], ['Categories', '/categories', ALL], ['Reviews', '/reviews', ['support', 'content']]],
  Stock: [['Purchase orders', '/purchase-orders', FIN], ['Suppliers', '/suppliers', FIN], ['Supplier payments', '/supplier-payments', FIN]],
  People: [['Tickets', '/tickets', ['support']], ['Users and staff', '/users', CARE], ['Email log', '/email-logs', ['support']], ['WhatsApp log', '/whatsapp-messages', ['support']]],
  Money: [['Reports', '/reports', ALL], ['Expenses', '/expenses', FIN], ['Expense categories', '/expense-categories', FIN], ['Tax payments', '/tax-remittances', FIN],
    ['Journal entry', '/journal', FIN], ['Accounts', '/accounts', FIN], ['Accounting periods', '/accounting-periods', FIN]],
  Settings: [['Company', '/company', ALL], ['Shipping methods', '/shipping-methods', ALL], ['Shipping rates', '/shipping-rates', ALL], ['Tax rates', '/tax-rates', CARE],
    ['Currency rates', '/currency-rates', CARE], ['Payment providers', '/payment-providers', CARE], ['Email templates', '/templates', ['support', 'content']], ['Audit log', '/audit-log', []], ['Background jobs', '/system', []], ['Errors', '/error-logs', []]],
};
const ICONS = { Sales: 'cart', Catalogue: 'tag', Stock: 'box', People: 'people', Money: 'rupee', Settings: 'gear' };

export function Layout() {
  const me = useMe(), can = useCan(), location = useLocation();
  const news = useGet(me.data && '/notifications?limit=50', { refetchInterval: 60_000 });
  const [menu, setMenu] = useState(false); // on phones the menu is closed at first
  useEffect(() => setMenu(false), [location]);
  const logout = useSend(() => api.post('/auth/logout'));
  if (me.data === null) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  if (!me.data) return me.error ? <main><ErrorBox error={me.error} /></main> : <main><p>Loading…</p></main>;
  const unread = news.data?.items.filter((n) => !n.read_at).length ?? 0;
  return (
    <div className="shell">
      <aside id="menu" className={`no-print ${menu ? 'open' : ''}`}>
        <Link to="/" className="brand"><img src="/logo.png" alt="Prahar Drones" width="720" height="628" /></Link>
        <nav aria-label="Main"><NavLink to="/" end className="top"><Icon name="home" />Home</NavLink>{Object.entries(MENU).map(([group, links]) => {
          const mine = links.filter(([, , roles]) => can(...roles));
          return mine.length > 0 && (
            <details key={group} open={mine.some(([, to]) => location.pathname.startsWith(to)) || ['Sales', 'Catalogue', 'People'].includes(group)}>
              <summary><Icon name={ICONS[group]} />{group}</summary>{mine.map(([title, to]) => <NavLink key={to} to={to}>{title}</NavLink>)}
            </details>
          );
        })}</nav>
      </aside>
      <div>
        <header className="no-print">
          <button className="menu" aria-expanded={menu} aria-controls="menu" onClick={() => setMenu(!menu)}><Icon name="menu" />Menu</button>
          <Link to="/notifications" className="bell"><Icon name="bell" />Notifications{unread > 0 && <b>{unread}</b>}</Link>
          <Link to="/security" className="me"><i aria-hidden="true">{me.data.first_name[0]}</i><span>{me.data.first_name}<small>{words(me.data.role)}</small></span></Link>
          <button disabled={logout.isPending} onClick={() => logout.mutate()}>Sign out</button>
        </header>
        <WorkerWarning />
        <main key={location.pathname}><Outlet /></main>
      </div>
    </div>
  );
}
