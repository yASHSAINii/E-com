import { existsSync } from 'node:fs';
import { z } from 'zod';

if (process.env.NODE_ENV !== 'test' && existsSync('.env')) process.loadEnvFile('.env');

const secret = z.string().min(32, 'must be at least 32 characters');
const optional = z.string().optional().transform((v) => v || undefined);

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(4000),
  CORS_ORIGINS: z.string().default('').transform((s) => s.split(',').map((o) => o.trim()).filter(Boolean)),
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  DATABASE_URL_CUSTOMER: z.string().min(1),
  DATABASE_URL_STAFF: z.string().min(1),
  DATABASE_URL_SERVICE: z.string().min(1),
  JWT_SECRET: secret,
  OTP_SECRET: secret,
  TOTP_ENCRYPTION_KEY: z.string().regex(/^[0-9a-f]{64}$/i, 'must be 64 hex characters'),
  SHOP_URL: optional.transform((v) => v?.replace(/\/+$/, '')),
  CASHFREE_MODE: z.enum(['sandbox', 'production']).default('sandbox'),
  CASHFREE_CLIENT_ID: optional,
  CASHFREE_CLIENT_SECRET: optional,
  CASHFREE_API_URL: optional, // tests only
  WHATSAPP_PHONE_NUMBER_ID: optional,
  WHATSAPP_ACCESS_TOKEN: optional,
  WHATSAPP_APP_SECRET: optional,
  WHATSAPP_VERIFY_TOKEN: optional,
  WHATSAPP_LANGUAGE: z.string().default('en'),
  WHATSAPP_API_VERSION: z.string().regex(/^v\d+\.\d+$/).default('v24.0'),
  WHATSAPP_API_URL: z.string().default('https://graph.facebook.com'),
  UPLOAD_DIR: z.string().default('./uploads'),
  SES_REGION: optional,
  SES_ENDPOINT: optional, // tests only
  MAIL_FROM: z.string().default('My Shop <no-reply@example.com>'),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid configuration (see .env.example):');
  for (const i of parsed.error.issues) console.error(`  ${i.path.join('.')}: ${i.message}`);
  process.exit(1);
}

export const config = parsed.data;
export const isProd = config.NODE_ENV === 'production';
if (isProd && !config.SES_REGION) {
  console.error('SES_REGION is required in production: without it nobody receives a login code');
  process.exit(1);
}
if (isProd && config.CASHFREE_CLIENT_ID && config.CASHFREE_MODE === 'sandbox') {
  console.warn('WARNING: CASHFREE_MODE is "sandbox": orders can be "paid" without real money');
}
