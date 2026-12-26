// The only file that calls fetch.
const BASE = import.meta.env.VITE_API_URL ?? '/api/v1';

export class ApiError extends Error {
  constructor(status, { code, message, details } = {}) {
    super(message ?? 'Something went wrong');
    Object.assign(this, { status, code, details });
  }
}

async function request(method, path, body, headers) {
  const isForm = body instanceof FormData;
  let res;
  try {
    res = await fetch(BASE + path, {
      method,
      credentials: 'include', // the session is an httpOnly cookie
      headers: { ...(body && !isForm && { 'Content-Type': 'application/json' }), ...headers },
      body: isForm ? body : body && JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, { code: 'OFFLINE', message: 'The shop cannot be reached. Please check your connection.' });
  }
  const data = await res.json().catch(() => null); // 204 has no body
  if (!res.ok) throw new ApiError(res.status, data?.error);
  return data;
}

export const api = {
  get: (path) => request('GET', path),
  post: (path, body, headers) => request('POST', path, body, headers),
  put: (path, body) => request('PUT', path, body),
  patch: (path, body) => request('PATCH', path, body),
  delete: (path) => request('DELETE', path),
};

/** Leaves out empty values: { q: '', page: 2 } -> "?page=2" */
export function query(params) {
  const s = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();
  return s && `?${s}`;
}
export const upload = (path, file, fields = {}) => {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v); // before the file, so the server has them when it arrives
  form.set('file', file);
  return api.post(path, form);
};
/** For <img src>: product and review files */
export const fileUrl = (filePath) => `${BASE}/files/${filePath}`;
/** Private: only the ticket's own customer can open it */
export const ticketFileUrl = (ticketId, mediaId) => `${BASE}/me/tickets/${ticketId}/media/${mediaId}`;
