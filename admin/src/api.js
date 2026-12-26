// The connection to the backend. Paths are relative to /api/v1/admin.
import { MutationCache, QueryCache, QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

const BASE = import.meta.env.VITE_API_URL ?? '/api/v1';

export class ApiError extends Error {
  constructor(status, { code, message, details } = {}) {
    super(message ?? 'Something went wrong');
    Object.assign(this, { status, code, details });
  }
}
async function request(method, url, body) {
  const isForm = body instanceof FormData;
  let res;
  try {
    res = await fetch(BASE + url, {
      method, credentials: 'include', headers: body && !isForm ? { 'Content-Type': 'application/json' } : {},
      body: isForm ? body : body && JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, { code: 'OFFLINE', message: 'The server cannot be reached.' });
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error);
  return data;
}
const admin = (method) => (path, body) => request(method, `/admin${path}`, body);
export const api = { get: admin('GET'), post: admin('POST'), put: admin('PUT'), patch: admin('PATCH'), delete: admin('DELETE') };
/** Forgotten passwords work the same for customers and staff */
export const publicPost = (path, body) => request('POST', path, body);
export const upload = (path, file, fields = {}) => {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v) form.set(k, v); // before the file, so the server has them when it arrives
  form.set('file', file);
  return api.post(path, form);
};
export const fileUrl = (filePath) => `${BASE}/files/${filePath}`;
export const adminUrl = (path) => `${BASE}/admin${path}`;

export function query(params) {
  const s = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();
  return s && `?${s}`;
}

// A session ends after 12 hours: ask again who is signed in, which leads to the sign-in page
const onError = (err) => { if (err.status === 401) queryClient.invalidateQueries({ queryKey: ['/me'] }); };
export const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError: (err, q) => { if (q.queryKey[0] !== '/me') onError(err); } }),
  mutationCache: new MutationCache({ onError }),
  defaultOptions: { queries: { staleTime: 10_000, retry: (n, err) => n < 2 && (err.status === 0 || err.status >= 500) } },
});

/** Reads a path; null = not now. */
export const useGet = (path, options) => useQuery({ queryKey: [path], queryFn: () => api.get(path), enabled: !!path, ...options });
/** All pages of a list, for drop-downs */
export const useAll = (path) => useQuery({
  queryKey: [path, 'all'], enabled: !!path, staleTime: 60_000,
  queryFn: async () => {
    const items = [];
    for (let page = 1; page <= 50; page++) {
      const d = await api.get(`${path}${path.includes('?') ? '&' : '?'}limit=100&page=${page}`);
      items.push(...d.items);
      if (items.length >= d.total) break;
    }
    return items;
  },
});
/** Any change. Afterwards everything on screen is loaded again, also after an error: a refused refund is stored as failed. */
export function useSend(fn) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSettled: () => { qc.invalidateQueries(); } });
}

/** data: undefined = not known yet, null = nobody */
export const useMe = () => useQuery({ queryKey: ['/me'], queryFn: () => api.get('/me').catch((err) => { if (err.status === 401) return null; throw err; }) });
/** can('finance') = finance or admin. Only hides buttons; the server decides. */
export function useCan() {
  const role = useMe().data?.role;
  return (...roles) => role === 'admin' || roles.includes(role);
}
