import { Router } from 'express';
import { z } from 'zod';
import { clearSessionCookie, limit, requireAuth, setSessionCookie } from '../middleware/index.js';
import * as auth from '../services/auth.js';
import { email, parse, password, phone, text } from '../lib/validate.js';

const code = z.string().regex(/^\d{6}$/, 'must be 6 digits');
const utm = z.string().max(100).optional();
const current = z.string().min(1).max(128);
const guessing = limit(20, 15); // logins and codes, per IP; each account has its own lock as well
const mailing = limit(10, 60);

export const authRouter = Router();

authRouter.post('/register', mailing, async (req, res) => {
  await auth.register(req, parse(z.object({
    first_name: text(50), last_name: text(50), email, password, ph_no: phone.optional(),
    whatsapp_opt_in: z.boolean().optional(), utm_source: utm, utm_medium: utm, utm_campaign: utm,
  }).refine((b) => !b.whatsapp_opt_in || b.ph_no, { path: ['ph_no'], message: 'needed for WhatsApp messages' }), req.body));
  res.status(201).json({ message: 'We sent a code to your email address' });
});
authRouter.post('/verify-email', guessing, async (req, res) => {
  const b = parse(z.object({ email, code }), req.body);
  setSessionCookie(res, 'customer', await auth.verifyEmail(req, b.email, b.code));
  res.json({ message: 'Email address confirmed, you are signed in' });
});
authRouter.post('/resend-code', mailing, async (req, res) => {
  await auth.requestCode(req, parse(z.object({ email }), req.body).email, 'email_verify');
  res.status(202).json({ message: 'If this account needs a code, it is on its way' });
});
authRouter.post('/login', guessing, async (req, res) => {
  const b = parse(z.object({ email, password: current }), req.body);
  setSessionCookie(res, 'customer', await auth.loginCustomer(req, b.email, b.password));
  res.json({ message: 'Signed in' });
});
authRouter.post('/forgot-password', mailing, async (req, res) => {
  await auth.requestCode(req, parse(z.object({ email }), req.body).email, 'password_reset');
  res.status(202).json({ message: 'If this account exists, a code is on its way' });
});
authRouter.post('/reset-password', guessing, async (req, res) => {
  const b = parse(z.object({ email, code, password }), req.body);
  await auth.setPasswordWithCode(req, b.email, 'password_reset', b.code, b.password);
  res.json({ message: 'Password changed, please sign in' });
});

export const staffAuthRouter = Router();
staffAuthRouter.post('/login', guessing, async (req, res) => {
  const b = parse(z.object({ email, password: current }), req.body);
  res.json(await auth.loginStaff(req, b.email, b.password));
});
staffAuthRouter.post('/verify', guessing, async (req, res) => {
  const b = parse(z.object({ challenge: z.string().max(1000), code }), req.body);
  setSessionCookie(res, 'staff', await auth.verifyStaff(req, b.challenge, b.code));
  res.json({ message: 'Signed in' });
});
staffAuthRouter.post('/accept-invite', guessing, async (req, res) => {
  const b = parse(z.object({ email, code, password }), req.body);
  await auth.setPasswordWithCode(req, b.email, 'first_login', b.code, b.password);
  res.json({ message: 'Password set, please sign in' });
});
staffAuthRouter.post('/totp', requireAuth, async (req, res) => res.json(await auth.startTotp(req)));
staffAuthRouter.post('/totp/confirm', requireAuth, guessing, async (req, res) => {
  await auth.confirmTotp(req, parse(z.object({ code }), req.body).code);
  res.json({ message: 'The authenticator app is now your second factor' });
});

for (const [kind, router] of [['customer', authRouter], ['staff', staffAuthRouter]]) {
  router.post('/logout', async (req, res) => {
    if (req.auth) await auth.logout(req);
    clearSessionCookie(res, kind);
    res.status(204).end();
  });
  router.get('/sessions', requireAuth, async (req, res) => res.json({ items: await auth.listSessions(req) }));
  router.delete('/sessions/:id', requireAuth, async (req, res) => {
    await auth.endSession(req, parse(z.object({ id: z.string().regex(/^[0-9a-f]{16}$/) }), req.params).id);
    res.status(204).end();
  });
  router.post('/sessions/sign-out-others', requireAuth, async (req, res) => {
    await auth.endOtherSessions(req);
    res.status(204).end();
  });
  router.post('/change-password', requireAuth, guessing, async (req, res) => {
    const b = parse(z.object({ current_password: current, new_password: password }), req.body);
    setSessionCookie(res, kind, await auth.changePassword(req, kind, b.current_password, b.new_password));
    res.json({ message: 'Password changed; other devices were signed out' });
  });
}
