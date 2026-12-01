// Restore IT Hub from a backup. Run on the server with the app STOPPED.
//
//   npm run restore-backup                 list available backups
//   npm run restore-backup -- ithub-20261126-020000
//
// The current database is moved aside (data/pre-restore-<time>/), never deleted.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DB_PATH = process.env.DB_PATH || path.resolve('data', 'ithub.db');
const DATA = path.dirname(DB_PATH);
const BACKUP_DIR = path.resolve(process.env.BACKUP_DIR || path.join(DATA, 'backups'));
const ATTACH_DIR = path.resolve(process.env.ATTACHMENTS_DIR || path.join(DATA, 'attachments'));
const PORT = Number(process.env.PORT) || 3000;
const name = process.argv[2];

const backups = fs.existsSync(BACKUP_DIR) ? fs.readdirSync(BACKUP_DIR).filter((n) => /^ithub-\d{8}-\d{6}$/.test(n)).sort().reverse() : [];
if (!name) {
  console.log(backups.length ? `Backups in ${BACKUP_DIR}:\n` : `No backups found in ${BACKUP_DIR}`);
  for (const n of backups) {
    let m = {};
    try { m = JSON.parse(fs.readFileSync(path.join(BACKUP_DIR, n, 'manifest.json'), 'utf8')); } catch { /* */ }
    console.log(`  ${n}   ${m.reason || ''}   tickets: ${m.counts?.tickets ?? '?'}   users: ${m.counts?.users ?? '?'}`);
  }
  if (backups.length) console.log('\nRestore with:  npm run restore-backup -- <name>');
  process.exit(0);
}
const src = path.join(BACKUP_DIR, name);
if (!backups.includes(name)) { console.error(`Backup "${name}" not found. Run without a name to list backups.`); process.exit(1); }

// Refuse while the app is running (it would keep writing to the old database)
try {
  const r = await fetch(`http://127.0.0.1:${PORT}/api/health`, { signal: AbortSignal.timeout(1500) });
  if (r.ok) { console.error(`IT Hub is still running on port ${PORT}. Stop it first, then run this again.`); process.exit(1); }
} catch { /* not running: good */ }

// Check the backup before touching anything
const snap = new DatabaseSync(path.join(src, 'ithub.db'), { readOnly: true });
const integrity = snap.prepare('PRAGMA integrity_check').get().integrity_check;
const tickets = snap.prepare('SELECT COUNT(*) AS n FROM tickets').get().n;
snap.close();
if (integrity !== 'ok') { console.error(`Backup failed its integrity check (${integrity}). Choose another backup.`); process.exit(1); }

// Move the current database aside
const aside = path.join(DATA, `pre-restore-${new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)}`);
fs.mkdirSync(aside, { recursive: true });
for (const f of ['', '-wal', '-shm']) if (fs.existsSync(DB_PATH + f)) fs.renameSync(DB_PATH + f, path.join(aside, path.basename(DB_PATH) + f));
fs.copyFileSync(path.join(src, 'ithub.db'), DB_PATH);

// Attachments: bring back any files that are missing
let restored = 0;
const mirror = path.join(BACKUP_DIR, 'attachments');
const walk = function* (d, base = d) { if (!fs.existsSync(d)) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) yield* walk(p, base); else yield path.relative(base, p); } };
for (const rel of walk(mirror)) {
  const dest = path.join(ATTACH_DIR, rel);
  if (fs.existsSync(dest)) continue;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(path.join(mirror, rel), dest);
  restored++;
}
// 2FA key: the restored database's secrets were encrypted with the key from the same time
const keyNow = path.join(DATA, 'app.key');
const keyBak = path.join(src, 'app.key');
let keyNote = 'unchanged';
if (fs.existsSync(keyBak)) {
  const same = fs.existsSync(keyNow) && fs.readFileSync(keyNow, 'utf8') === fs.readFileSync(keyBak, 'utf8');
  if (!same) {
    if (fs.existsSync(keyNow)) fs.renameSync(keyNow, path.join(aside, 'app.key'));
    fs.copyFileSync(keyBak, keyNow);
    keyNote = 'restored from backup';
  }
}
console.log(`Restored ${name}: ${tickets} tickets. ${restored} attachment file(s) brought back. 2FA key: ${keyNote}.`);
console.log(`The previous database was kept in ${aside}. Start the app again with: npm start`);
