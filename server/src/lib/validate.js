import { z } from 'zod';
import { badRequest } from './errors.js';

export function parse(schema, value) {
  const r = schema.safeParse(value ?? {});
  if (r.success) return r.data;
  throw badRequest('Please check the highlighted fields',
    r.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })));
}

export const id = z.coerce.number().int().positive().max(2147483647);
export const idParam = (req, name = 'id') => parse(z.object({ [name]: id }), req.params)[name];
export const text = (max) => z.string().trim().min(1).max(max);
/** Money as a decimal string. Goes to NUMERIC unchanged, never through a float. */
export const money = z.union([z.string(), z.number()]).transform(String)
  .pipe(z.string().regex(/^\d{1,10}(\.\d{1,2})?$/, 'must be an amount with at most 2 decimals'));
export const decimal = z.union([z.string(), z.number()]).transform(String)
  .pipe(z.string().regex(/^\d{1,10}(\.\d{1,10})?$/, 'must be a positive number'));
export const date = z.iso.date();
export const datetime = z.iso.datetime({ offset: true });
export const currency = z.string().regex(/^[A-Z]{3}$/);
export const country = z.string().regex(/^[A-Z]{2}$/);
export const flag = z.union([z.literal(0), z.literal(1)]); // status columns
export const slug = z.string().max(280).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'only a-z, 0-9 and dashes');
export const email = z.email().max(255);
export const password = z.string().min(10, 'at least 10 characters').max(128);
export const phone = z.string().regex(/^\+?[0-9]{7,15}$/, 'digits only, optionally starting with +');

export const paging = { page: z.coerce.number().int().min(1).max(10000).default(1), limit: z.coerce.number().int().min(1).max(100).default(20) };
export const offset = (q) => (q.page - 1) * q.limit;
/** For queries that select COUNT(*) OVER() AS total_count */
export const paged = (rows, q) => ({
  items: rows.map(({ total_count, ...r }) => r),
  page: q.page, limit: q.limit, total: Number(rows[0]?.total_count ?? 0),
});

/** An object where at least one field must be sent; for PATCH. */
export const patchOf = (schema) => schema.partial().refine((o) => Object.keys(o).length > 0, 'nothing to change');

/** Column names come from our own zod schemas, never from the client; quoted all the same. */
const q = (name) => `"${name.replace(/"/g, '""')}"`;
export function insertRow(db, table, data, returning = '*') {
  const keys = Object.keys(data).filter((k) => data[k] !== undefined);
  return db.query(
    `INSERT INTO ${q(table)} (${keys.map(q)}) VALUES (${keys.map((_, i) => `$${i + 1}`)}) RETURNING ${returning}`,
    keys.map((k) => data[k]));
}
export function updateRow(db, table, pk, pkValue, data, returning = '*') {
  const keys = Object.keys(data).filter((k) => data[k] !== undefined);
  return db.query(
    `UPDATE ${q(table)} SET ${keys.map((k, i) => `${q(k)} = $${i + 2}`)} WHERE ${q(pk)} = $1 RETURNING ${returning}`,
    [pkValue, ...keys.map((k) => data[k])]);
}
