// Uploaded files. The database keeps a key such as "reviews/12/<uuid>.jpg"; only this file knows where the
// bytes are, so moving to S3 means changing save(), removeFiles() and sendStored().
import { randomUUID } from 'node:crypto';
import { mkdir, open, readdir, rename, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import multer from 'multer';
import sharp from 'sharp';
import { config } from '../config.js';
import { ApiError, badRequest, notFound } from '../lib/errors.js';

const ROOT = path.resolve(config.UPLOAD_DIR), TMP = path.join(ROOT, 'tmp');
const KEY = /^(products|reviews|tickets)\/\d+\/[0-9a-f-]{36}\.(jpg|png|webp|mp4|pdf)$/;
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'video/mp4': 'mp4', 'application/pdf': 'pdf' };
export const IMAGES = ['image/jpeg', 'image/png', 'image/webp'];
const MB = 1024 * 1024;

await mkdir(TMP, { recursive: true });
sharp.cache(false);

/** What the file really is, by its first bytes. The name and type the browser sends prove nothing. */
async function sniff(file) {
  const f = await open(file);
  try {
    const { buffer: b, bytesRead } = await f.read(Buffer.alloc(12), 0, 12, 0);
    if (bytesRead < 12) return null;
    const ascii = b.toString('latin1');
    if (b.readUIntBE(0, 3) === 0xffd8ff) return 'image/jpeg';
    if (b.toString('hex', 0, 8) === '89504e470d0a1a0a') return 'image/png';
    if (ascii.startsWith('RIFF') && ascii.slice(8) === 'WEBP') return 'image/webp';
    if (ascii.slice(4, 8) === 'ftyp') return /^(isom|iso[2-9]|mp4[12]|avc1|M4V |dash|MSNV)$/.test(ascii.slice(8)) ? 'video/mp4' : null;
    return ascii.startsWith('%PDF-') ? 'application/pdf' : null;
  } finally {
    await f.close();
  }
}

const receive = (req, res, maxMb) => new Promise((resolve, reject) => {
  multer({ dest: TMP, limits: { fileSize: maxMb * MB, files: 1, fields: 10, fieldSize: 10_000 }, defParamCharset: 'utf8' }).single('file')(req, res, (err) => {
    if (err?.code === 'LIMIT_FILE_SIZE') return reject(new ApiError(413, 'FILE_TOO_LARGE', `Files can be at most ${maxMb} MB`));
    if (err instanceof multer.MulterError) return reject(badRequest('Send one file, in the form field "file"'));
    if (err) return reject(badRequest('The upload could not be read'));
    if (!req.file) return reject(badRequest('Send a file in the form field "file" (multipart/form-data)'));
    resolve(req.file);
  });
});

/** Makes the picture upright, at most 2000 px, and drops its metadata: phones store where a photo was taken. */
async function cleanImage(from, to) {
  try {
    await sharp(from, { limitInputPixels: 50_000_000 }).rotate().resize(2000, 2000, { fit: 'inside', withoutEnlargement: true }).toFile(to);
  } catch {
    throw badRequest('This picture is damaged or too large (50 megapixels at most)');
  }
}

const drop = (file) => unlink(file).catch((e) => { if (e.code !== 'ENOENT') console.error('could not delete a file:', e.message); });

/**
 * Receives one file and calls save({ key, mime, size, name }), which stores it in the database; the file is
 * deleted again if that fails. Check who is asking BEFORE calling this: it reads the whole upload.
 */
export async function acceptUpload(req, res, { folder, ownerId, types, maxMb = 10 }, save) {
  const tmp = await receive(req, res, maxMb);
  const files = [tmp.path];
  try {
    const mime = await sniff(tmp.path);
    if (!types.includes(mime)) throw new ApiError(415, 'FILE_TYPE', `Allowed file types: ${types.map((t) => EXT[t]).join(', ')}`);
    const key = `${folder}/${ownerId}/${randomUUID()}.${EXT[mime]}`, target = path.join(ROOT, key);
    await mkdir(path.dirname(target), { recursive: true });
    files.push(target);
    if (IMAGES.includes(mime)) await cleanImage(tmp.path, target);
    else await rename(tmp.path, target);
    const { size } = await stat(target);
    const saved = await save({ key, mime, size, name: path.basename(tmp.originalname).replace(/[\x00-\x1f\x7f]/g, '').slice(0, 255) || `file.${EXT[mime]}` });
    files.pop(); // it is in the database now, so it stays
    return saved;
  } finally {
    await Promise.all(files.map(drop));
  }
}

/** Call after the transaction that deleted the rows. Ignores anything that is not one of our keys. */
export const removeFiles = (keys) => Promise.all(keys.filter((k) => KEY.test(k)).map((k) => drop(path.join(ROOT, k))));

/** Sends a file. Check first that this person may see it. */
export function sendStored(res, key, { name, isPrivate = false } = {}) {
  if (!KEY.test(key)) throw notFound('File');
  // helmet's default would stop the React app, on its own origin, from showing the picture
  res.set('Cross-Origin-Resource-Policy', isPrivate ? 'same-site' : 'cross-origin');
  res.set('Cache-Control', isPrivate ? 'private, no-store' : 'public, max-age=3600');
  if (name) res.attachment(name);
  return new Promise((resolve, reject) => res.sendFile(key, { root: ROOT, cacheControl: false }, (err) => {
    if (!err || res.headersSent) return resolve(); // done, or the browser stopped listening
    reject(err.status === 404 ? notFound('File') : err);
  }));
}

/** Leftovers of uploads that a crash interrupted. */
export async function cleanTemp() {
  for (const f of await readdir(TMP)) {
    const file = path.join(TMP, f);
    const s = await stat(file).catch(() => null);
    if (s && s.mtimeMs < Date.now() - 86400_000) await drop(file);
  }
}
