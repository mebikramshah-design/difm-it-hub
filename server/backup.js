// Automatic backups: consistent online database snapshot (VACUUM INTO), incremental attachment mirror,
// the 2FA encryption key, an integrity check of every snapshot, and retention.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { db, DB_PATH, getSetting, setSetting } from './db.js';
import { ATTACH_DIR } from './files.js';

const env = process.env;
export const BACKUP_DIR = path.resolve(env.BACKUP_DIR || path.join(path.dirname(DB_PATH), 'backups'));
export const KEEP = Math.min(Math.max(Number(env.BACKUP_KEEP) || 14, 1), 365);
export const SCHEDULE = /^([01]\d|2[0-3]):[0-5]\d$/.test(env.BACKUP_SCHEDULE || '') ? env.BACKUP_SCHEDULE : env.BACKUP_SCHEDULE === 'off' ? 'off' : '02:00';
const NAME_RE = /^ithub-\d{8}-\d{6}$/;
const state = { running: false, lastError: null };

const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
function* walk(dir, base = dir) {
  if (!fs.existsSync(dir)) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p, base);
    else yield path.relative(base, p);
  }
}

export function createBackup(reason = 'manual', by = null) {
  if (state.running) throw new Error('A backup is already running');
  state.running = true;
  const started = Date.now();
  let dir;
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const name = `ithub-${stamp()}`;
    dir = path.join(BACKUP_DIR, name);
    fs.mkdirSync(dir);
    // 1) Database: consistent snapshot while the app keeps running
    const dbFile = path.join(dir, 'ithub.db');
    db.exec(`VACUUM INTO '${dbFile.replace(/\\/g, '/').replace(/'/g, "''")}'`);
    // 2) Verify the snapshot opens and is intact
    const snap = new DatabaseSync(dbFile, { readOnly: true });
    const integrity = snap.prepare('PRAGMA integrity_check').get().integrity_check;
    const counts = Object.fromEntries(['users', 'tickets', 'assets', 'attachments'].map((t) => [t, snap.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n]));
    snap.close();
    if (integrity !== 'ok') throw new Error(`Snapshot failed its integrity check: ${integrity}`);
    // 3) Attachments: files never change once stored, so only new ones are copied into a shared mirror
    const mirror = path.join(BACKUP_DIR, 'attachments');
    let copied = 0, mirrored = 0;
    for (const rel of walk(ATTACH_DIR)) {
      const dest = path.join(mirror, rel);
      mirrored++;
      if (fs.existsSync(dest)) continue;
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(ATTACH_DIR, rel), dest);
      copied++;
    }
    // 4) The 2FA encryption key (unless it comes from APP_SECRET)
    const key = path.join(path.dirname(DB_PATH), 'app.key');
    const hasKey = !env.APP_SECRET && fs.existsSync(key);
    if (hasKey) fs.copyFileSync(key, path.join(dir, 'app.key'));
    const manifest = {
      name, created: new Date().toISOString(), reason, by, integrity, counts,
      dbBytes: fs.statSync(dbFile).size, attachmentsMirrored: mirrored, attachmentsNew: copied,
      includesKey: hasKey, keyFromAppSecret: !!env.APP_SECRET, seconds: Math.round((Date.now() - started) / 100) / 10,
    };
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    prune();
    state.lastError = null;
    return manifest;
  } catch (e) {
    state.lastError = `${new Date().toISOString()}: ${e.message}`;
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  } finally {
    state.running = false;
  }
}

function prune() {
  const names = fs.readdirSync(BACKUP_DIR).filter((n) => NAME_RE.test(n)).sort().reverse();
  for (const n of names.slice(KEEP)) fs.rmSync(path.join(BACKUP_DIR, n), { recursive: true, force: true });
}

export function listBackups() {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  return fs.readdirSync(BACKUP_DIR).filter((n) => NAME_RE.test(n)).sort().reverse().map((n) => {
    try { return JSON.parse(fs.readFileSync(path.join(BACKUP_DIR, n, 'manifest.json'), 'utf8')); } catch { return { name: n, broken: true }; }
  });
}
export function backupDbFile(name) {
  if (!NAME_RE.test(String(name))) return null;
  const f = path.join(BACKUP_DIR, name, 'ithub.db');
  return fs.existsSync(f) ? f : null;
}
export const backupStatus = () => ({ dir: BACKUP_DIR, keep: KEEP, schedule: SCHEDULE, running: state.running, lastError: state.lastError, lastScheduled: getSetting('backup.last_scheduled') });

/** Runs the nightly backup at SCHEDULE (server local time), and catches up if the server was off at that time. */
export function startBackups() {
  if (SCHEDULE === 'off') { console.log('  Backups: automatic backups are OFF (BACKUP_SCHEDULE=off)'); return; }
  console.log(`  Backups: daily at ${SCHEDULE} to ${BACKUP_DIR} (keeping ${KEEP})`);
  const [h, m] = SCHEDULE.split(':').map(Number);
  const tick = () => {
    const now = new Date();
    const target = new Date(now); target.setHours(h, m, 0, 0);
    const due = now >= target ? target : new Date(target.getTime() - 86400e3); // most recent scheduled time
    const last = getSetting('backup.last_scheduled');
    if (last && new Date(last) >= due) return;
    try {
      createBackup('scheduled');
      setSetting('backup.last_scheduled', new Date().toISOString());
    } catch (e) { console.error('Scheduled backup failed:', e.message); }
  };
  setTimeout(tick, 60e3).unref();
  setInterval(tick, 5 * 60e3).unref();
}
