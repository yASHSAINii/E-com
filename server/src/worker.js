// Runs next to the API: sends mail and does the schema's scheduled jobs. Without it nobody gets a code,
// and unpaid orders keep their stock. Start as many as you like; the jobs do not get in each other's way.
import { checkLogins, closePools, pools } from './db.js';
import { checkExpiringOrders, checkPendingRefunds, closeUnusedPayments } from './services/cashfree.js';
import { queueOrderConfirmations, queueOrderUpdates, sendDueEmails } from './services/email.js';
import { forgetOldJobs, recordRun } from './services/jobs.js';
import { purgeWhatsApp, queueWhatsAppUpdates, sendDueWhatsApp } from './services/whatsapp.js';

const MINUTE = 60_000, DAY = 24 * 60 * MINUTE;
const jobs = [
  { name: 'emails', every: 5_000, run: () => sendDueEmails() },
  { name: 'whatsapp', every: 10_000, run: () => sendDueWhatsApp() },
  { name: 'whatsapp updates', every: MINUTE, run: queueWhatsAppUpdates },
  { name: 'expiring orders', every: MINUTE, run: checkExpiringOrders },
  { name: 'unused payments', every: MINUTE, run: closeUnusedPayments },
  { name: 'pending refunds', every: 15 * MINUTE, run: checkPendingRefunds },
  // Not in a transaction: the procedure commits after every order
  { name: 'expired orders', every: MINUTE, run: () => pools.service.query('CALL cancel_expired_orders(500)') },
  { name: 'order confirmations', every: MINUTE, run: queueOrderConfirmations },
  { name: 'order updates', every: MINUTE, run: queueOrderUpdates },
  { name: 'purge', every: DAY, run: () => pools.service.query('SELECT purge_old_data()') },
  { name: 'purge whatsapp', every: DAY, run: purgeWhatsApp },
  { name: 'refresh reports', every: DAY, run: () => pools.service.query('SELECT refresh_reports()') },
];

let stopping = false;
const running = new Set();
function start(job) {
  const tick = async () => {
    let error;
    try {
      await job.run();
    } catch (err) {
      error = err;
      console.error(`job "${job.name}" failed:`, err.message);
    }
    await recordRun(job.name, job.every, error).catch((err) => console.error('could not record a job:', err.message));
  };
  const loop = async () => {
    if (stopping) return;
    const p = tick();
    running.add(p);
    await p;
    running.delete(p);
    if (!stopping) job.timer = setTimeout(loop, job.every); // after the run, so a job never overlaps itself
  };
  loop();
}

try {
  await checkLogins();
  await forgetOldJobs(jobs.map((j) => j.name));
} catch (err) {
  console.error('Cannot start:', err.message || err);
  process.exit(1);
}
jobs.forEach(start);
console.log('Worker started');
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    stopping = true;
    jobs.forEach((j) => clearTimeout(j.timer));
    await Promise.all(running);
    await closePools();
    process.exit(0);
  });
}
