// Remembers when each job of the worker last ran, so that the admin panel can tell when something stands still.
import { asService } from '../db.js';

const seen = new Map();

/** Called after every run. Jobs run every few seconds, so an unchanged result is stored only twice a minute. */
export async function recordRun(name, everyMs, err) {
  const error = err ? String(err.message || err).slice(0, 1000) : null, last = seen.get(name);
  if (last && last.error === error && Date.now() - last.at < 30_000) return;
  await asService((db) => db.query(
    `INSERT INTO job_runs (name, every_seconds, last_run_at, last_ok_at, last_error, last_error_at)
     VALUES ($1, $2, now(), CASE WHEN $3::text IS NULL THEN now() END, $3, CASE WHEN $3 IS NOT NULL THEN now() END)
     ON CONFLICT (name) DO UPDATE SET every_seconds = EXCLUDED.every_seconds, last_run_at = EXCLUDED.last_run_at,
       last_ok_at = COALESCE(EXCLUDED.last_ok_at, job_runs.last_ok_at), last_error = COALESCE(EXCLUDED.last_error, job_runs.last_error),
       last_error_at = COALESCE(EXCLUDED.last_error_at, job_runs.last_error_at)`, [name, Math.ceil(everyMs / 1000), error]));
  seen.set(name, { error, at: Date.now() });
}

/** Jobs that a newer version no longer has would look late for ever. */
export const forgetOldJobs = (names) => asService((db) => db.query('DELETE FROM job_runs WHERE name <> ALL ($1)', [names]));
