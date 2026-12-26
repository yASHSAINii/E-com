import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider, useRouteError } from 'react-router';
import { queryClient } from './api.js';
import { Layout } from './Layout.jsx';
import { Login, Notifications, Security, SetPassword } from './pages/auth.jsx';
import { Home } from './pages/home.jsx';
import { CrudPage, LISTS } from './pages/lists.jsx';
import { AuditLog, Company, GiftCards, Journal, Report, Reports } from './pages/money.jsx';
import { Invoice, Order, Orders, Return, Returns } from './pages/orders.jsx';
import { Reviews, Ticket, Tickets, User, Users, WhatsApp } from './pages/people.jsx';
import { NewProduct, NewPurchaseOrder, Product, Products, PurchaseOrder, PurchaseOrders } from './pages/products.jsx';
import { EmailLog, ErrorLog, System } from './pages/system.jsx';
import './styles.css';

function Crashed() {
  console.error(useRouteError());
  return <main><p>Something went wrong. <a href="/">Back to the start</a></p></main>;
}
const pages = {
  orders: <Orders />, 'orders/:id': <Order />, 'orders/:id/invoice': <Invoice />, returns: <Returns />, 'returns/:id': <Return />, 'gift-cards': <GiftCards />,
  products: <Products />, 'products/new': <NewProduct />, 'products/:id': <Product />, 'purchase-orders': <PurchaseOrders />, 'purchase-orders/new': <NewPurchaseOrder />, 'purchase-orders/:id': <PurchaseOrder />,
  reviews: <Reviews />, tickets: <Tickets />, 'tickets/:id': <Ticket />, users: <Users />, 'users/:id': <User />, 'whatsapp-messages': <WhatsApp />,
  reports: <Reports />, 'reports/:name': <Report />, journal: <Journal />, company: <Company />, 'audit-log': <AuditLog />, security: <Security />, system: <System />, 'error-logs': <ErrorLog />, 'email-logs': <EmailLog />, notifications: <Notifications />,
  '*': <p>This page does not exist.</p>,
};
const router = createBrowserRouter([
  { path: '/login', element: <Login />, errorElement: <Crashed /> },
  { path: '/set-password', element: <SetPassword />, errorElement: <Crashed /> },
  { path: '/', element: <Layout />, errorElement: <Crashed />, children: [
    { index: true, element: <Home /> },
    ...Object.entries(pages).map(([path, element]) => ({ path, element })),
    ...Object.keys(LISTS).map((path) => ({ path, element: <CrudPage key={path} path={path} /> })),
  ] },
]);
createRoot(document.getElementById('root')).render(<StrictMode><QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider></StrictMode>);
