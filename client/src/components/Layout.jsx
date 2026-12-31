import { Link, Navigate, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { useCart, useLogout, useMe, useNotifications } from '../api/hooks.js';
import { ErrorBox } from './ui.jsx';

export function Layout() {
  const { data: me } = useMe();
  const { data: cart } = useCart();
  const { data: news } = useNotifications(!!me);
  const logout = useLogout(), navigate = useNavigate();
  const units = cart?.items.reduce((n, i) => n + i.qty, 0) ?? 0;
  const unread = me ? news?.filter((n) => !n.read_at).length ?? 0 : 0;
  return (
    <>
      <header>
        <Link to="/" className="brand">Prahar Drones</Link>
        <nav>
          <NavLink to="/cart">Cart ({units})</NavLink>
          {me && <><NavLink to="/orders">Orders</NavLink><NavLink to="/account">Account{unread > 0 && ` (${unread})`}</NavLink>
            <button onClick={() => { navigate('/'); logout.mutate(); }} disabled={logout.isPending}>Sign out</button></>}
          {me === null && <><NavLink to="/login">Sign in</NavLink><NavLink to="/register">Register</NavLink></>}
        </nav>
      </header>
      <main><Outlet /></main>
    </>
  );
}

/** Pages inside need a signed-in customer; after signing in they come back here. */
export function RequireAuth() {
  const me = useMe(), location = useLocation();
  if (me.data) return <Outlet />;
  if (me.error) return <ErrorBox error={me.error} />;
  if (me.isPending) return <p>Loading…</p>;
  return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
}
