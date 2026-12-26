import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import argon2 from 'argon2';
import { config } from '../config.js';

export const hashPassword = (pw) => argon2.hash(pw); // argon2id
const dummyHash = await argon2.hash(randomBytes(16).toString('hex'));
/** Takes equally long when there is no such account, so timing does not reveal it. */
export const checkPassword = async (hash, pw) => (await argon2.verify(hash ?? dummyHash, pw)) && !!hash;

export const safeEqual = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};
export const hmacHex = (key, data) => createHmac('sha256', key).update(data).digest('hex');

export const newOtp = () => String(randomInt(0, 1_000_000)).padStart(6, '0');
export const hashOtp = (userId, purpose, code) => hmacHex(config.OTP_SECRET, `${userId}:${purpose}:${code}`);

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // without 0/O and 1/I
export const newGiftCode = () => Array.from({ length: 20 }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join('');

// ---- Authenticator app (TOTP, RFC 6238: SHA-1, 30 seconds, 6 digits) ----
const key = Buffer.from(config.TOTP_ENCRYPTION_KEY, 'hex');
export function encryptSecret(plain) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
}
export function decryptSecret(buf) {
  const d = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12), { authTagLength: 16 });
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]);
}
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32(buf) {
  const bits = [...buf].map((b) => b.toString(2).padStart(8, '0')).join('');
  return bits.match(/.{1,5}/g).map((g) => B32[parseInt(g.padEnd(5, '0'), 2)]).join('');
}
export const newTotpSecret = () => randomBytes(20);
export const currentStep = () => Math.floor(Date.now() / 30000);
export function totpAt(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', secret).update(counter).digest();
  const o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
/** The time step the code belongs to (one step of clock drift allowed), or null. */
export function matchTotp(secret, code) {
  const now = currentStep();
  return [now, now - 1, now + 1].find((s) => safeEqual(totpAt(secret, s), code)) ?? null;
}
