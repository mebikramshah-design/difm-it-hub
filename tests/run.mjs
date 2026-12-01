// Test runner: each suite gets its own freshly seeded server on a free port with a throwaway database,
// so tests never touch real data and can't affect each other.
//   npm test                 run every suite
//   npm test -- portal       run suites whose file name contains "portal"
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const filter = process.argv[2] || '';
const suites = fs.readdirSync(path.join(root, 'tests')).filter((f) => f.endsWith('.test.mjs') && f.includes(filter)).sort();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

// Settings that must not leak in from the developer's environment
const CLEAN_ENV = {
  EMAIL_PROVIDER: 'log', EMAIL_INBOUND: '', LOCAL_LOGIN: 'all', NODE_ENV: 'test', APP_SECRET: '', APP_BASE_URL: '',
  ENTRA_TENANT_ID: '', ENTRA_CLIENT_ID: '', ENTRA_CLIENT_SECRET: '', SEED_PASSWORD: '', BACKUP_DIR: '', BACKUP_SCHEDULE: 'off',
};

async function startServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ithub-test-'));
  const port = await freePort();
  const db = path.join(dir, 'test.db');
  const proc = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], {
    cwd: root, env: { ...process.env, ...CLEAN_ENV, PORT: String(port), DB_PATH: db }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  proc.stdout.on('data', (d) => { log += d; });
  proc.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 150; i++) {
    try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* starting */ }
    if (proc.exitCode !== null) throw new Error(`Server failed to start:\n${log}`);
    await sleep(100);
  }
  return {
    base, db, log: () => log,
    async stop() {
      if (proc.exitCode === null) { proc.kill(); await new Promise((r) => proc.once('exit', r)); }
      // Best effort: on Windows, antivirus or indexing can briefly lock fresh files; a leftover temp folder is harmless.
      try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* leave it */ }
    },
  };
}

function runSuite(file, server) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(root, 'tests', file), server.base, server.db, root], { cwd: root });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    p.on('exit', (code) => resolve({ code, out }));
  });
}

let failedSuites = 0, total = 0, failed = 0;
const started = Date.now();

// Browser scripts are never imported by the API tests, so syntax-check them here:
// one stray quote in public/*.js leaves the whole web app blank.
{
  const files = fs.readdirSync(path.join(root, 'public')).filter((f) => f.endsWith('.js'));
  const bad = [];
  for (const f of files) {
    const r = await new Promise((resolve) => {
      const p = spawn(process.execPath, ['--check', path.join(root, 'public', f)]);
      let err = '';
      p.stderr.on('data', (d) => { err += d; });
      p.on('exit', (code) => resolve({ code, err }));
    });
    if (r.code !== 0) bad.push(`${f}: ${r.err.split('\n').find((l) => /Error/.test(l)) || 'syntax error'}`);
  }
  total += files.length; failed += bad.length;
  if (bad.length) failedSuites++;
  console.log(`${bad.length ? '✘' : '✔'} ${'browser-js'.padEnd(16)} ${files.length - bad.length} passed, ${bad.length} failed`);
  if (bad.length) console.log(bad.map((l) => '    ' + l).join('\n'));
}
for (const file of suites) {
  let server;
  try { server = await startServer(); } catch (e) {
    failedSuites++; failed++;
    console.log(`✘ ${file.replace('.test.mjs', '').padEnd(16)} server did not start\n    ${e.message.split('\n').slice(0, 8).join('\n    ')}`);
    continue;
  }
  const { code, out } = await runSuite(file, server);
  const m = out.match(/(\d+) passed, (\d+) failed/);
  total += m ? Number(m[1]) + Number(m[2]) : 0;
  failed += m ? Number(m[2]) : 1;
  const ok = code === 0 && m && m[2] === '0';
  if (!ok) failedSuites++;
  console.log(`${ok ? '✔' : '✘'} ${file.replace('.test.mjs', '').padEnd(16)} ${m ? `${m[1]} passed, ${m[2]} failed` : 'crashed'}`);
  if (!ok) {
    const fails = out.split('\n').filter((l) => /^FAIL|Error|^\s+at |expected/.test(l)).slice(0, 40);
    console.log((fails.length ? fails : out.trim().split('\n').slice(-12)).map((l) => '    ' + l).join('\n'));
    if (code !== 0 && m && m[2] === '0') console.log(`    (suite exited with code ${code})`);
    const errs = server.log().split('\n').filter((l) => /error/i.test(l)).slice(0, 10);
    if (errs.length) console.log('    server log:\n' + errs.map((l) => '      ' + l).join('\n'));
  }
  await server.stop();
}
console.log(`\n${suites.length} suites, ${total} checks, ${failed} failed · ${((Date.now() - started) / 1000).toFixed(1)}s`);
process.exitCode = failedSuites ? 1 : 0;
