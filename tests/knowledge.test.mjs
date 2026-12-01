// Knowledge base: search, visibility, permissions, votes, and the Markdown renderer's safety.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { Client, check, section, report, masterLogin } from './lib.mjs';

const [BASE, , ROOT] = process.argv.slice(2);
const emp = new Client(BASE, { portal: true });
await emp.call('POST', '/api/portal/login', { emp_code: 'OPS-012', name: 'Ahmed Qureshi' });
const tech = new Client(BASE);
await masterLogin(tech, 'daniel.mensah@difm.local');
const mgr = new Client(BASE);
await masterLogin(mgr, 'omar.haddad@difm.local');

section('Starter articles and search');
const all = (await emp.call('GET', '/api/kb')).data;
check('5 published starter articles visible to staff', all.length, 5);
check('starter articles have categories on a fresh install', all.every((a) => a.category_name), true);
const s1 = (await emp.call('GET', '/api/kb?q=printer offline')).data;
check('"printer offline" → printer article first', s1[0]?.title, 'Printer shows "offline"');
check('search snippets highlight matches', /\u0002/.test(s1[0]?.snippet || ''), true);
check('word forms match ("printing" finds the printer article)', (await emp.call('GET', '/api/kb?q=printing')).data[0]?.title, 'Printer shows "offline"');
check('suggestions while typing: "wifi keeps disconnecting"', (await emp.call('GET', '/api/kb/suggest?q=wifi keeps disconnecting')).data[0]?.title, 'Connect to the office Wi-Fi');
check('suggestions ignore filler words', (await emp.call('GET', '/api/kb/suggest?q=it is not working')).data.length, 0);
check('odd characters in search are safe', (await emp.call('GET', `/api/kb?q=${encodeURIComponent('"); DROP TABLE kb_articles; -- * NEAR(')}`)).status, 200);

section('Writing and visibility');
check('built-in Technician role now includes "write articles" (existing installs too)', (await mgr.call('GET', '/api/roles')).data.find((r) => r.code === 'technician').permissions.includes('kb.manage'), true);
check('staff cannot write articles', (await emp.call('POST', '/api/kb', { title: 'x' })).status, 403);
const internal = (await tech.call('POST', '/api/kb', { title: 'Core switch reboot procedure', body: 'Console in via **COM3**', audience: 'internal', status: 'published', tags: 'cisco switch' })).data.id;
const draft = (await tech.call('POST', '/api/kb', { title: 'Teams meeting room setup', body: 'Draft steps', audience: 'public', status: 'draft' })).data.id;
check('internal article hidden from staff (list)', (await emp.call('GET', '/api/kb?q=cisco')).data.length, 0);
check('internal article hidden from staff (direct link)', (await emp.call('GET', `/api/kb/${internal}`)).status, 404);
check('internal article visible to IT', (await mgr.call('GET', `/api/kb/${internal}`)).status, 200);
check('internal never suggested (suggestions are staff-facing)', (await tech.call('GET', '/api/kb/suggest?q=cisco')).data.length, 0);
check('IT search finds it', (await tech.call('GET', '/api/kb?q=cisco')).data[0]?.id, internal);
check('draft hidden from staff', (await emp.call('GET', `/api/kb/${draft}`)).status, 404);
check('draft visible to writers', (await tech.call('GET', `/api/kb?status=draft`)).data.some((a) => a.id === draft), true);
await tech.call('PUT', `/api/kb/${draft}`, { title: 'Teams meeting room setup', body: 'Press the **Join** button on the room console', audience: 'public', status: 'published', tags: 'teams room console' });
check('after publishing, staff can find it by new words (search index updated)', (await emp.call('GET', '/api/kb?q=console')).data.some((a) => a.id === draft), true);
check('title is required', (await tech.call('POST', '/api/kb', { title: ' ' })).status, 400);

section('Views and helpful votes');
await emp.call('GET', `/api/kb/${draft}`);
await emp.call('GET', `/api/kb/${draft}`);
await emp.call('POST', `/api/kb/${draft}/helpful`, { helpful: true });
await emp.call('POST', `/api/kb/${draft}/helpful`, { helpful: true });
const a = (await mgr.call('GET', `/api/kb/${draft}`)).data;
check('views counted (author\'s own views excluded)', a.views, 3);
check('one helpful vote per person', a.helpful_yes, 1);
check('top articles in reports', (await mgr.call('GET', '/api/reports')).data.topArticles[0].id, draft);
check('delete article', (await tech.call('DELETE', `/api/kb/${internal}`)).status, 200);
check('deleted article gone from search', (await mgr.call('GET', '/api/kb?q=cisco')).data.length, 0);

section('Markdown renderer is safe');
const ctx = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public', 'md.js'), 'utf8'), ctx);
const html = ctx.window.renderMarkdown('## Steps\n1. Open **Settings**\n2. Click [here](https://example.com)\n\n<script>alert(1)</script> <img src=x onerror=alert(1)> [bad](javascript:alert(1))');
check('formatting works (heading, list, bold, link)', /<h4>Steps<\/h4>/.test(html) && /<ol><li>Open <strong>Settings<\/strong><\/li>/.test(html) && /href="https:\/\/example.com"/.test(html), true);
check('no script tags', /<script/i.test(html), false);
check('no live HTML from the article text', /<img/i.test(html), false);
check('no javascript: links', /href="javascript/i.test(html), false);
report();
