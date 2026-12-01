// Backups: create, verify, list, download, permissions, restore script safety.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Client, check, section, report, masterLogin } from './lib.mjs';

const [BASE, DB, ROOT] = process.argv.slice(2);
const master = new Client(BASE);
await masterLogin(master);

section('Backups');
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(300, 7)]);
await master.call('POST', '/api/attachments?entity=ticket&entity_id=1', null, { raw: { body: png, headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': 'a.png' } } });
const b1 = await master.call('POST', '/api/backups');
check('master creates a backup', b1.status, 201);
check('backup is integrity-checked', b1.data.integrity, 'ok');
check('backup includes data counts', b1.data.counts.tickets >= 8 && b1.data.counts.users >= 10, true);
check('attachments copied', b1.data.attachmentsNew, 1);
check('2FA key included', b1.data.includesKey, true);
const dir = path.join(path.dirname(DB), 'backups', b1.data.name);
const snap = new DatabaseSync(path.join(dir, 'ithub.db'), { readOnly: true });
check('snapshot opens and has the data', snap.prepare('SELECT COUNT(*) n FROM tickets').get().n, b1.data.counts.tickets);
snap.close();
await new Promise((r) => setTimeout(r, 1100)); // backup names are per second
const b2 = await master.call('POST', '/api/backups');
check('second backup copies no attachment twice (incremental)', b2.data.attachmentsNew, 0);
const list = (await master.call('GET', '/api/backups')).data;
check('list shows both, newest first', list.backups.map((x) => x.name).join(), `${b2.data.name},${b1.data.name}`);
const dl = await master.call('GET', `/api/backups/${b1.data.name}/download`);
check('download works', dl.status, 200);
check('path tricks rejected', (await master.call('GET', '/api/backups/..%2F..%2Ftest.db/download')).status, 404);

section('Only the master can touch backups');
const roles = (await master.call('GET', '/api/roles')).data;
await master.call('POST', '/api/users', { name: 'Other Admin', email: 'oa@difm.local', role_id: roles.find((r) => r.code === 'admin').id, password: 'OtherAdmin1', must_change: false });
const oa = new Client(BASE);
await masterLogin(oa, 'oa@difm.local', 'OtherAdmin1');
check('another Administrator cannot list backups', (await oa.call('GET', '/api/backups')).status, 403);
check('…or create one', (await oa.call('POST', '/api/backups')).status, 403);
check('…or download one', (await oa.call('GET', `/api/backups/${b1.data.name}/download`)).status, 403);

section('Restore script');
const env = { ...process.env, DB_PATH: DB, PORT: new URL(BASE).port };
let refused = '';
try { execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/restore-backup.js', b1.data.name], { cwd: ROOT, env, encoding: 'utf8', stdio: 'pipe' }); }
catch (e) { refused = String(e.stderr || e.stdout); }
check('refuses to restore while the app is running', /still running/.test(refused), true);
const listed = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/restore-backup.js'], { cwd: ROOT, env, encoding: 'utf8' });
check('lists backups', listed.includes(b1.data.name), true);
check('audit log records backups', (await master.call('GET', '/api/audit')).data.filter((a) => a.action === 'backup').length, 2);
check('backup folder is next to the database', fs.existsSync(dir), true);

report();
