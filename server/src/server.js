import { app } from './app.js';
import { config } from './config.js';
import { checkLogins, closePools } from './db.js';
import { cleanTemp } from './services/files.js';

try {
  await checkLogins();
} catch (err) {
  console.error('Cannot start:', err.message || err);
  process.exit(1);
}
await cleanTemp();
const server = app.listen(config.PORT, () => console.log(`API on http://localhost:${config.PORT}/api/v1`));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => server.close(async () => {
    await closePools();
    process.exit(0);
  }));
}
