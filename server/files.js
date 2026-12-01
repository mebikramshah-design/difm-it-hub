// Attachment storage: validated files on disk under random names, metadata in SQLite.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DB_PATH, all, get, run } from './db.js';

export const ATTACH_DIR = path.resolve(process.env.ATTACHMENTS_DIR || path.join(path.dirname(DB_PATH), 'attachments'));
export const MAX_MB = Math.min(Math.max(Number(process.env.ATTACHMENT_MAX_MB) || 15, 1), 100);
export const MAX_BYTES = MAX_MB * 1024 * 1024;
fs.mkdirSync(ATTACH_DIR, { recursive: true });

// Allow-list. Content type is decided by us from the extension, never taken from the browser.
// Scriptable types (html, svg, js, exe, bat, ps1, …) are deliberately absent.
const TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', heic: 'image/heic',
  pdf: 'application/pdf', txt: 'text/plain', log: 'text/plain', csv: 'text/csv', rtf: 'application/rtf',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet',
  zip: 'application/zip', '7z': 'application/x-7z-compressed', eml: 'message/rfc822', msg: 'application/vnd.ms-outlook',
  mp4: 'video/mp4', mov: 'video/quicktime',
};
export const EXTENSIONS = Object.keys(TYPES);
const INLINE = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']);

// File signatures ("magic bytes") for types where a mismatch would be suspicious
const MAGIC = {
  png: [[0x89, 0x50, 0x4e, 0x47]], jpg: [[0xff, 0xd8, 0xff]], jpeg: [[0xff, 0xd8, 0xff]], gif: [[0x47, 0x49, 0x46, 0x38]],
  bmp: [[0x42, 0x4d]], pdf: [[0x25, 0x50, 0x44, 0x46]], zip: [[0x50, 0x4b, 0x03, 0x04], [0x50, 0x4b, 0x05, 0x06]],
  docx: [[0x50, 0x4b, 0x03, 0x04]], xlsx: [[0x50, 0x4b, 0x03, 0x04]], pptx: [[0x50, 0x4b, 0x03, 0x04]],
  odt: [[0x50, 0x4b, 0x03, 0x04]], ods: [[0x50, 0x4b, 0x03, 0x04]], '7z': [[0x37, 0x7a, 0xbc, 0xaf]],
  doc: [[0xd0, 0xcf, 0x11, 0xe0]], xls: [[0xd0, 0xcf, 0x11, 0xe0]], ppt: [[0xd0, 0xcf, 0x11, 0xe0]], msg: [[0xd0, 0xcf, 0x11, 0xe0]],
};

export class FileError extends Error {}

export function cleanFilename(name) {
  const base = String(name || '').split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '').replace(/\s+/g, ' ').trim();
  return (base.replace(/^\.+/, '') || 'file').slice(0, 150);
}

/** Validate name, size and content. Returns { filename, ext, contentType }. */
export function checkFile(name, buf) {
  const filename = cleanFilename(name);
  const ext = filename.includes('.') ? filename.split('.').pop().toLowerCase() : '';
  if (!TYPES[ext]) throw new FileError(`"${filename}": this file type is not allowed`);
  if (!buf?.length) throw new FileError(`"${filename}" is empty`);
  if (buf.length > MAX_BYTES) throw new FileError(`"${filename}" is larger than ${MAX_MB} MB`);
  const sigs = MAGIC[ext];
  if (ext === 'webp' && !(buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP'))
    throw new FileError(`"${filename}" does not look like a real WEBP image`);
  if (sigs && !sigs.some((s) => s.every((b, i) => buf[i] === b))) throw new FileError(`"${filename}" does not match its file type (.${ext})`);
  return { filename, ext, contentType: TYPES[ext] };
}

const pathFor = (key) => path.join(ATTACH_DIR, key.slice(0, 2), key);

export function saveAttachment({ entity, entityId, commentId = null, name, buf, internal = false, userId = null, source = 'portal' }) {
  const { filename, contentType } = checkFile(name, buf);
  const key = crypto.randomUUID().replace(/-/g, '');
  const file = pathFor(key);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf, { flag: 'wx' });
  try {
    const { id } = run(
      `INSERT INTO attachments(entity, entity_id, comment_id, filename, content_type, size, sha256, storage_key, internal, uploaded_by, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      entity, entityId, commentId, filename, contentType, buf.length, crypto.createHash('sha256').update(buf).digest('hex'), key, internal ? 1 : 0, userId, source);
    return getAttachment(id);
  } catch (e) {
    fs.rmSync(file, { force: true });
    throw e;
  }
}

const SELECT = 'SELECT a.id, a.entity, a.entity_id, a.comment_id, a.filename, a.content_type, a.size, a.internal, a.uploaded_by, a.source, a.created_at, a.storage_key, u.name AS uploaded_by_name FROM attachments a LEFT JOIN users u ON u.id = a.uploaded_by';
const strip = (r) => { if (r) delete r.storage_key; return r; };
export const getAttachment = (id, withKey = false) => { const r = get(`${SELECT} WHERE a.id = ?`, id); return withKey ? r : strip(r); };
export const listAttachments = (entity, entityId, includeInternal) =>
  all(`${SELECT} WHERE a.entity = ? AND a.entity_id = ? ${includeInternal ? '' : 'AND a.internal = 0'} ORDER BY a.id`, entity, entityId).map(strip);

export function sendAttachment(res, row, inline) {
  const file = pathFor(row.storage_key);
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'File is missing from storage' });
  const ext = row.filename.split('.').pop().toLowerCase();
  const disp = inline && INLINE.has(ext) ? 'inline' : 'attachment';
  const ascii = row.filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  res.set({
    'Content-Type': row.content_type,
    'Content-Length': String(row.size),
    'Content-Disposition': `${disp}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(row.filename)}`,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'",
    'Cache-Control': 'private, max-age=3600',
  });
  fs.createReadStream(file).pipe(res);
}

export function deleteAttachment(row) {
  run('DELETE FROM attachments WHERE id = ?', row.id);
  fs.rmSync(pathFor(row.storage_key), { force: true });
}
