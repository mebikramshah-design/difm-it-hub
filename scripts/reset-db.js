// Development only: wipe the database and uploaded files so the app starts fresh with demo data.
// Backups (data/backups) are deliberately kept. Requires typing --yes.
import fs from 'node:fs';
import path from 'node:path';

const DB_PATH = process.env.DB_PATH || path.resolve('data', 'ithub.db');
const DATA = path.dirname(DB_PATH);
if (!process.argv.includes('--yes')) {
  console.log(`This permanently deletes the database and uploaded files in ${DATA} (backups are kept).`);
  console.log('If you are sure, run:  npm run reset-db -- --yes');
  process.exit(1);
}
for (const f of ['', '-wal', '-shm']) fs.rmSync(DB_PATH + f, { force: true });
fs.rmSync(path.join(DATA, 'attachments'), { recursive: true, force: true });
fs.rmSync(path.join(DATA, 'app.key'), { force: true });
console.log('Database and attachments removed. Backups kept. Start the app to create fresh demo data.');
