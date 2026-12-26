// Everything the UI needs from the backend. A new design can keep this file and replace all pages.
//   Reading:  const { data, error, isPending } = useCart();
//   Changing: const add = useSetCartItem(); add.mutate({ variantId, qty });   add.isPending, add.error
import { QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, query, upload } from './client.js';
import { payWithCashfree } from './cashfree.js';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: (count, err) => count < 2 && (err.status === 0 || err.status >= 500), // a 404 stays a 404
    },
  },
});

/** A change that marks these queries as outdated afterwards. set = [key, (result, input) => data] fills the cache directly. */
function useAction(fn, { refresh = [], set } = {}) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: async (result, input) => {
      if (set) qc.setQueryData(typeof set[0] === 'function' ? set[0](input, result) : set[0], result);
      await Promise.all(refresh.map((key) => qc.invalidateQueries({ queryKey: typeof key === 'function' ? key(input, result) : key })));
    },
  });
}

// ---- Who is signed in ----
/** data: undefined = not known yet, null = nobody */
export const useMe = () => useQuery({
  queryKey: ['me'],
  queryFn: () => api.get('/me').catch((err) => { if (err.status === 401) return null; throw err; }),
});
/** Another person: forget everything that was loaded, and load what is on screen again */
function useSessionChange(fn) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => qc.resetQueries() });
}
export const useRegister = () => useMutation({ mutationFn: (b) => api.post('/auth/register', b) });
export const useResendCode = () => useMutation({ mutationFn: (email) => api.post('/auth/resend-code', { email }) });
export const useVerifyEmail = () => useSessionChange((b) => api.post('/auth/verify-email', b));
export const useLogin = () => useSessionChange((b) => api.post('/auth/login', b));
export const useLogout = () => useSessionChange(() => api.post('/auth/logout'));
export const useForgotPassword = () => useMutation({ mutationFn: (email) => api.post('/auth/forgot-password', { email }) });
export const useResetPassword = () => useMutation({ mutationFn: (b) => api.post('/auth/reset-password', b) });
export const useChangePassword = () => useAction((b) => api.post('/auth/change-password', b), { refresh: [['devices']] });
/** Where this customer is signed in: [{ id, current, ip_address, user_agent, created_at }] */
export const useDevices = () => useQuery({ queryKey: ['devices'], queryFn: () => api.get('/auth/sessions'), select: (d) => d.items, staleTime: 0 });
export const useSignOutDevice = () => useAction((id) => api.delete(`/auth/sessions/${id}`), { refresh: [['devices']] });
export const useSignOutOthers = () => useAction(() => api.post('/auth/sessions/sign-out-others'), { refresh: [['devices']] });
export const useUpdateMe = () => useAction((b) => api.patch('/me', b), { set: [['me']] });

// ---- Catalogue ----
export const useCategories = () => useQuery({ queryKey: ['categories'], queryFn: () => api.get('/categories'), select: (d) => d.items, staleTime: 300_000 });
/** filters: q, category (slug), min_price, max_price, in_stock, on_sale, sort, page, limit */
export const useProducts = (filters) => useQuery({
  queryKey: ['products', filters], queryFn: () => api.get(`/products${query(filters)}`), placeholderData: (previous) => previous,
});
export const useProduct = (slug) => useQuery({ queryKey: ['product', slug], queryFn: () => api.get(`/products/${encodeURIComponent(slug)}`) });
export const useProductReviews = (productId, page = 1) => useQuery({
  queryKey: ['product-reviews', productId, page], queryFn: () => api.get(`/products/${productId}/reviews${query({ page })}`), enabled: !!productId,
});
export const useRegions = (country) => useQuery({
  queryKey: ['regions', country], queryFn: () => api.get(`/regions/${country}`), select: (d) => d.items, staleTime: Infinity,
});

// ---- Cart (works for guests as well; it moves into the account at sign-in) ----
export const useCart = () => useQuery({ queryKey: ['cart'], queryFn: () => api.get('/cart') });
/** qty is the new number, not how many to add */
export const useSetCartItem = () => useAction(({ variantId, qty }) => api.put(`/cart/items/${variantId}`, { qty }), { set: [['cart']], refresh: [['shipping']] });
export const useRemoveCartItem = () => useAction((variantId) => api.delete(`/cart/items/${variantId}`), { set: [['cart']], refresh: [['shipping']] });
export const useShippingQuotes = (country) => useQuery({
  queryKey: ['shipping', country], queryFn: () => api.get(`/cart/shipping${query({ country })}`), select: (d) => d.items, enabled: !!country, staleTime: 0,
});
/** { code, country, shipping_method_id } -> { discount, total, ... } */
export const usePreviewDiscount = () => useMutation({ mutationFn: (b) => api.post('/cart/discount', b) });

// ---- Checkout and orders ----
// One key per checkout: if the answer gets lost and the customer clicks again, the server returns the same order.
const KEY = 'checkout-key';
function checkoutKey() {
  let key = sessionStorage.getItem(KEY);
  if (!key) sessionStorage.setItem(KEY, (key = crypto.randomUUID()));
  return key;
}
/** { shipping_address_id, billing_address_id?, gstin?, shipping_method_id, expected_subtotal, discount_code? } */
export function usePlaceOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (b) => api.post('/orders', b, { 'Idempotency-Key': checkoutKey() }),
    onSuccess: (order) => {
      sessionStorage.removeItem(KEY);
      qc.setQueryData(['order', order.id], order);
    },
    onSettled: () => {
      for (const key of ['cart', 'shipping', 'orders', 'product', 'products']) qc.invalidateQueries({ queryKey: [key] });
    },
  });
}
export const useOrders = (page = 1) => useQuery({ queryKey: ['orders', page], queryFn: () => api.get(`/orders${query({ page })}`) });
export const useOrder = (id, { poll = false } = {}) => useQuery({
  queryKey: ['order', Number(id)], queryFn: () => api.get(`/orders/${id}`),
  refetchInterval: (q) => (poll && q.state.data?.status === 'pending' ? 5000 : false),
});
const orderKey = (id) => ['order', Number(id)];
const orderChange = (id) => ({ set: [orderKey(id)], refresh: [['orders']] });
export const useCancelOrder = (id) => useAction(() => api.post(`/orders/${id}/cancel`), orderChange(id));
/** Opens Cashfree, then asks the server what happened. Look at the order's status, not at this result. */
export const usePayOrder = (id) => useAction(async () => {
  const start = await api.post(`/orders/${id}/cashfree`);
  await payWithCashfree(start);
  return api.post(`/orders/${id}/cashfree/verify`, { cashfree_order_id: start.cashfree_order_id });
}, orderChange(id));
/** For customers whom Cashfree sent back to /orders/:id?cashfree_order_id=... */
export const useVerifyPayment = (id) => useAction((cashfreeOrderId) => api.post(`/orders/${id}/cashfree/verify`, { cashfree_order_id: cashfreeOrderId }), orderChange(id));
export const useRedeemGiftCard = (id) => useAction((code) => api.post(`/orders/${id}/gift-card`, { code }), { refresh: [orderKey(id), ['orders']] });
export const useInvoice = (id) => useQuery({ queryKey: ['invoice', Number(id)], queryFn: () => api.get(`/orders/${id}/invoice`) });
export const useReturns = (id) => useQuery({ queryKey: ['returns', Number(id)], queryFn: () => api.get(`/orders/${id}/returns`), select: (d) => d.items });
export const useReturnFee = (id, reason) => useQuery({
  queryKey: ['return-fee', Number(id), reason], queryFn: () => api.get(`/orders/${id}/return-fee${query({ reason })}`), select: (d) => d.return_fee, enabled: !!reason,
});
/** { reason, note?, items: [{ order_item_id, qty }] } */
export const useCreateReturn = (id) => useAction((b) => api.post(`/orders/${id}/returns`, b), { refresh: [['returns', Number(id)]] });

// ---- Account ----
export const useAddresses = () => useQuery({ queryKey: ['addresses'], queryFn: () => api.get('/me/addresses'), select: (d) => d.items });
export const useSaveAddress = () => useAction(({ id, ...b }) => (id ? api.put(`/me/addresses/${id}`, b) : api.post('/me/addresses', b)), { refresh: [['addresses']] });
export const useDeleteAddress = () => useAction((id) => api.delete(`/me/addresses/${id}`), { refresh: [['addresses']] });

export const useWishlist = (enabled = true) => useQuery({ queryKey: ['wishlist'], queryFn: () => api.get('/me/wishlist'), select: (d) => d.items, enabled });
export const useSetWishlist = () => useAction(({ productId, on }) => (on ? api.put : api.delete)(`/me/wishlist/${productId}`), { refresh: [['wishlist']] });

export const useMyReviews = (enabled = true) => useQuery({ queryKey: ['my-reviews'], queryFn: () => api.get('/me/reviews'), select: (d) => d.items, enabled });
export const useCreateReview = () => useAction((b) => api.post('/me/reviews', b), { refresh: [['my-reviews']] });
export const useDeleteReview = () => useAction((id) => api.delete(`/me/reviews/${id}`), { refresh: [['my-reviews'], ['product-reviews']] });
export const useUploadReviewFile = () => useAction(({ reviewId, file }) => upload(`/me/reviews/${reviewId}/media`, file), { refresh: [['my-reviews']] });

export const useTickets = (page = 1) => useQuery({ queryKey: ['tickets', page], queryFn: () => api.get(`/me/tickets${query({ page })}`) });
export const useTicket = (id) => useQuery({ queryKey: ['ticket', Number(id)], queryFn: () => api.get(`/me/tickets/${id}`) });
export const useCreateTicket = () => useAction((b) => api.post('/me/tickets', b), { refresh: [['tickets']] });
export const useReplyTicket = (id) => useAction((body) => api.post(`/me/tickets/${id}/replies`, { body }), { refresh: [['ticket', Number(id)]] });
export const useUploadTicketFile = (id) => useAction((file) => upload(`/me/tickets/${id}/media`, file), { refresh: [['ticket', Number(id)]] });

export const useNotifications = (enabled = true) => useQuery({ queryKey: ['notifications'], queryFn: () => api.get('/me/notifications'), select: (d) => d.items, enabled });
export const useReadNotification = () => useAction((id) => api.post(`/me/notifications/${id}/read`), { refresh: [['notifications']] });
