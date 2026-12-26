import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { Router } from 'express';
import helmet from 'helmet';
import { config } from './config.js';
import { asStaff, pools } from './db.js';
import { checkOrigin, errorHandler, limit, staffLimit, loadSession, noRoute, requireAuth } from './middleware/index.js';
import { accountRouter, notificationsRouter } from './routes/account.js';
import { crudRouter } from './routes/admin/crud.js';
import { adminOrdersRouter } from './routes/admin/orders.js';
import { peopleRouter } from './routes/admin/people.js';
import { productsRouter } from './routes/admin/products.js';
import { reportsRouter } from './routes/admin/reports.js';
import { systemRouter } from './routes/admin/system.js';
import { authRouter, staffAuthRouter } from './routes/auth.js';
import { cartRouter, loadCart } from './routes/cart.js';
import { catalogRouter } from './routes/catalog.js';
import { filesRouter } from './routes/files.js';
import { ordersRouter } from './routes/orders.js';
import { handleWebhook } from './services/cashfree.js';
import { handleWhatsAppWebhook, webhookHandshake } from './services/whatsapp.js';

export const app = express();
app.set('trust proxy', config.TRUST_PROXY);
app.use(helmet());

app.get('/health', async (req, res) => {
  await pools.service.query('SELECT 1');
  res.json({ status: 'ok' });
});

// Before the JSON parser: the signatures cover the exact bytes that were sent
const raw = express.raw({ type: '*/*', limit: '3mb' });
app.post('/api/v1/webhooks/cashfree', raw, async (req, res) => {
  await handleWebhook(req.body, req.get('x-webhook-timestamp'), req.get('x-webhook-signature'));
  res.json({ received: true });
});
app.get('/api/v1/webhooks/whatsapp', (req, res) => res.type('text/plain').send(webhookHandshake(req.query)));
app.post('/api/v1/webhooks/whatsapp', raw, async (req, res) => {
  await handleWhatsAppWebhook(req.body, req.get('x-hub-signature-256'));
  res.json({ received: true });
});

app.use(cors({ origin: config.CORS_ORIGINS, credentials: true }));
const inTests = config.NODE_ENV === 'test';
app.use(checkOrigin, limit(600, 5, { skip: (req) => inTests || req.path.startsWith('/api/v1/admin/') }), express.json({ limit: '200kb' }), cookieParser());

const admin = Router();
admin.use(loadSession('staff'), staffLimit);
admin.use('/auth', staffAuthRouter);
admin.use(requireAuth);
admin.use('/notifications', notificationsRouter(asStaff));
admin.use(peopleRouter, productsRouter, adminOrdersRouter, reportsRouter, systemRouter, crudRouter);
admin.use(noRoute);
app.use('/api/v1/admin', admin);

const shop = Router();
shop.use(loadSession('customer'), loadCart);
shop.use('/auth', authRouter);
shop.use('/files', filesRouter);
shop.use('/cart', cartRouter);
shop.use('/me', requireAuth, accountRouter);
shop.use('/orders', requireAuth, ordersRouter);
shop.use(catalogRouter);
app.use('/api/v1', shop);

app.use(noRoute, errorHandler);
