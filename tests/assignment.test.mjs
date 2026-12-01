// Auto-assignment rules and saved replies.
import { Client, check, section, report, masterLogin } from './lib.mjs';

const [BASE] = process.argv.slice(2);
const m = new Client(BASE);
await masterLogin(m);
const meta = (await m.call('GET', '/api/meta')).data;
const uid = (name) => meta.users.find((u) => u.name === name).id;
const cat = (re) => meta.categories.find((c) => re.test(c.name)).id;
const [lina, priya, daniel, sara] = ['Lina Farouk', 'Priya Nair', 'Daniel Mensah', 'Sara Al Mansoori'].map(uid);
const net = cat(/network/i), hw = cat(/hardware/i);
const emp = new Client(BASE, { portal: true });
await emp.call('POST', '/api/portal/login', { emp_code: 'HR-011', name: 'James Carter' });
const raise = async (body) => (await emp.call('POST', '/api/tickets', body)).data.id;
const assignee = async (id) => (await m.call('GET', `/api/tickets/${id}`)).data.ticket.assignee_id;

section('Rules');
check('rule needs people who can work tickets', (await m.call('POST', '/api/assignment-rules', { name: 'Bad', method: 'user', user_ids: [sara] })).status, 400);
check('"one person" rule with two people rejected', (await m.call('POST', '/api/assignment-rules', { name: 'Bad', method: 'user', user_ids: [lina, priya] })).status, 400);
const r1 = (await m.call('POST', '/api/assignment-rules', { name: 'Network to Lina', category_id: net, method: 'user', user_ids: [lina] })).data.id;
const r2 = (await m.call('POST', '/api/assignment-rules', { name: 'Everything else shared', method: 'balanced', user_ids: [priya, daniel] })).data.id;
check('rules created in order', (await m.call('GET', '/api/assignment-rules')).data.map((r) => r.name).join(' | '), 'Network to Lina | Everything else shared');

section('Routing new tickets');
const t1 = await raise({ subject: 'VPN keeps dropping', category_id: net });
check('network ticket from the portal → Lina', await assignee(t1), lina);
check('history explains the automatic assignment', (await m.call('GET', `/api/tickets/${t1}`)).data.history.some((h) => /automatically \(rule "Network to Lina"\)/.test(h.details)), true);
const openCount = async (id) => (await m.call('GET', `/api/tickets?status=active&assignee=${id}`)).data.length;
const before = { [priya]: await openCount(priya), [daniel]: await openCount(daniel) };
const got = [];
for (let i = 0; i < 4; i++) got.push(await assignee(await raise({ subject: `Laptop issue ${i}`, category_id: hw })));
check('other tickets shared between Priya and Daniel only', got.every((a) => a === priya || a === daniel), true);
const after = { [priya]: await openCount(priya), [daniel]: await openCount(daniel) };
check('balanced: the less-loaded person gets more of the new work', Math.abs(after[priya] - after[daniel]) <= Math.max(1, Math.abs(before[priya] - before[daniel]) - 4 + 1), true);
check('each share went to whoever had fewer open tickets', got.filter((a) => a === (before[priya] <= before[daniel] ? priya : daniel)).length >= 2, true);
const explicit = (await m.call('POST', '/api/tickets', { subject: 'Explicit', category_id: net, assignee_id: daniel })).data.id;
check('a ticket already given an assignee is not re-routed', await assignee(explicit), daniel);
await m.call('POST', '/api/email/process');
check('Lina is emailed "Assigned to you"', (await m.call('GET', '/api/email/outbox')).data.some((e) => e.to_addr === 'lina.farouk@difm.local' && /Assigned to you/.test(e.subject)), true);

section('Order, on/off, and unavailable people');
await m.call('POST', `/api/assignment-rules/${r2}/move`, { dir: 'up' });
check('moving "Everything else" to the top makes it win', [priya, daniel].includes(await assignee(await raise({ subject: 'Wi-Fi slow', category_id: net }))), true);
await m.call('PUT', `/api/assignment-rules/${r2}`, { name: 'Everything else shared', method: 'balanced', user_ids: [priya, daniel], active: false });
check('a rule turned off is skipped', await assignee(await raise({ subject: 'Wi-Fi again', category_id: net })), lina);
await m.call('PUT', `/api/users/${lina}`, { active: false });
check('rule whose person is deactivated is skipped → stays unassigned', await assignee(await raise({ subject: 'Switch down', category_id: net })), null);
await m.call('PUT', `/api/users/${lina}`, { active: true });
check('delete rule', (await m.call('DELETE', `/api/assignment-rules/${r1}`)).status, 200);
const tech = new Client(BASE);
await masterLogin(tech, 'daniel.mensah@difm.local');
check('technicians cannot change rules', (await tech.call('POST', '/api/assignment-rules', { name: 'x', method: 'user', user_ids: [daniel] })).status, 403);

section('Saved replies');
const list = (await tech.call('GET', '/api/canned')).data;
check('shared starter replies available to technicians', list.filter((c) => c.shared).length, 5);
const mine = await tech.call('POST', '/api/canned', { title: 'My macro', body: 'Hi {{requester_first_name}}' });
check('technician creates a personal reply', mine.status, 201);
const priyaC = new Client(BASE);
await masterLogin(priyaC, 'priya.nair@difm.local');
check('personal replies are private to their owner', (await priyaC.call('GET', '/api/canned')).data.some((c) => c.title === 'My macro'), false);
check('technician cannot create shared replies', (await tech.call('POST', '/api/canned', { title: 'x', body: 'y', shared: true })).status, 403);
check('technician cannot edit shared replies', (await tech.call('PUT', `/api/canned/${list[0].id}`, { title: 'x', body: 'y', shared: true })).status, 403);
check('…or someone else\'s personal reply', (await priyaC.call('DELETE', `/api/canned/${mine.data.id}`)).status, 403);
check('service desk admin can edit shared replies', (await m.call('PUT', `/api/canned/${list[0].id}`, { title: list[0].title, body: list[0].body + ' ', shared: true })).status, 200);
check('employees have no access to saved replies', (await emp.call('GET', '/api/canned')).status, 403);
check('owner deletes own reply', (await tech.call('DELETE', `/api/canned/${mine.data.id}`)).status, 200);
report();
