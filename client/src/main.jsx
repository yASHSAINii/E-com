import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Link, RouterProvider, ScrollRestoration, useRouteError } from 'react-router';
import { queryClient } from './api/hooks.js';
import { Layout, RequireAuth } from './components/Layout.jsx';
import { AccountLayout, Addresses, MyReviews, Notifications, Profile, Ticket, Tickets, Wishlist } from './pages/account.jsx';
import { ForgotPassword, Login, Register, VerifyEmail } from './pages/auth.jsx';
import { Checkout, Invoice, Order, Orders } from './pages/orders.jsx';
import { Cart, Product, Products } from './pages/shop.jsx';
import './styles.css';

const NotFound = () => <p>This page does not exist. <Link to="/">Back to the shop</Link></p>;
function Crashed() {
  console.error(useRouteError());
  return <main><p>Something went wrong. <a href="/">Back to the shop</a></p></main>;
}

const router = createBrowserRouter([{
  element: <><ScrollRestoration /><Layout /></>,
  errorElement: <Crashed />,
  children: [
    { path: '/', element: <Products /> },
    { path: '/products/:slug', element: <Product /> },
    { path: '/cart', element: <Cart /> },
    { path: '/login', element: <Login /> },
    { path: '/register', element: <Register /> },
    { path: '/verify-email', element: <VerifyEmail /> },
    { path: '/forgot-password', element: <ForgotPassword /> },
    { element: <RequireAuth />, children: [
      { path: '/checkout', element: <Checkout /> },
      { path: '/orders', element: <Orders /> },
      { path: '/orders/:id', element: <Order /> }, // Cashfree returns to this address, see SHOP_URL in the API
      { path: '/orders/:id/invoice', element: <Invoice /> },
      { path: '/account', element: <AccountLayout />, children: [
        { index: true, element: <Profile /> },
        { path: 'addresses', element: <Addresses /> },
        { path: 'wishlist', element: <Wishlist /> },
        { path: 'reviews', element: <MyReviews /> },
        { path: 'tickets', element: <Tickets /> },
        { path: 'tickets/:id', element: <Ticket /> },
        { path: 'notifications', element: <Notifications /> },
      ] },
    ] },
    { path: '*', element: <NotFound /> },
  ],
}]);

createRoot(document.getElementById('root')).render(
  <StrictMode><QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider></StrictMode>,
);
