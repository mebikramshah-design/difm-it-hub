// Employees directory, bulk import, and contracts.
import { Client, check, section, report, masterLogin } from './lib.mjs';

const [BASE] = process.argv.slice(2);
const m = new Client(BASE);
await masterLogin(m);
const emps = async (q = '') => (await m.call('GET', `/api/employees${q}`)).data;

section('Employees directory');
const list = await emps();
const ahmed = list.find((e) => e.emp_code === 'OPS-012');
check('everyone listed with contract and asset count', `${list.length}/${ahmed.contract_code}/${ahmed.asset_count}`, '10/C-2041/2');
const card = (await m.call('GET', `/api/employees/${ahmed.id}`)).data;
check('quick view shows the assets they hold', card.assets.map((a) => a.tag).sort().join(','), 'LAP-0003,MOB-0001');
check('…with the date each was issued', !!card.assets[0].issued_at, true);
check('filter by contract', (await emps('?contract=' + ahmed.contract_id)).map((e) => e.emp_code).join(','), 'OPS-012');
check('filter: not on a contract (all demo staff are on one)', (await emps('?contract=none')).length, 0);

section('Contracts');
const cs = (await m.call('GET', '/api/contracts')).data;
check('demo contracts listed', cs.map((c) => c.code).join(','), 'C-1001,C-2041,C-3107');
const mall = cs.find((c) => c.code === 'C-2041');
check('totals per contract (employees / assets / value)', `${mall.employee_count}/${mall.asset_count}/${mall.asset_value}`, '1/2/7800');
const det = (await m.call('GET', `/api/contracts/${mall.id}`)).data;
check('contract shows each employee with the assets they hold', `${det.employees[0].name}: ${det.employees[0].assets.map((a) => a.tag).join(',')}`, 'Ahmed Qureshi: LAP-0003,MOB-0001');
const csv = (await m.call('GET', `/api/contracts/${mall.id}/export.csv`)).data;
check('export lists employees and their assets', csv.includes('C-2041') && csv.includes('LAP-0003') && csv.includes('Ahmed Qureshi'), true);
check('new contract', (await m.call('POST', '/api/contracts', { code: 'c-5000', name: 'Hospital Soft Services', client: 'Example Health', location: 'Sharjah', start_date: '2026-12-01', end_date: '2028-11-30' })).status, 201);
check('code saved in capitals; duplicate code rejected', (await m.call('POST', '/api/contracts', { code: 'C-5000', name: 'Dup' })).status, 409);
check('end before start rejected', (await m.call('POST', '/api/contracts', { code: 'C-5001', name: 'Bad dates', start_date: '2027-01-01', end_date: '2026-01-01' })).status, 400);
const hosp = (await m.call('GET', '/api/contracts')).data.find((c) => c.code === 'C-5000');
const sara = list.find((e) => e.emp_code === 'FIN-010');
check('add an employee (moves them from their old contract)', (await m.call('POST', `/api/contracts/${hosp.id}/members`, { user_ids: [sara.id] })).data.added, 1);
check('…now on the new contract, with her assets', (await m.call('GET', `/api/contracts/${hosp.id}`)).data.totals.assets, 2);
check('…and no longer on the old one', (await emps('?contract=' + sara.contract_id)).some((e) => e.id === sara.id), false);
check('cannot delete a contract that has employees', (await m.call('DELETE', `/api/contracts/${hosp.id}`)).status, 409);
await m.call('DELETE', `/api/contracts/${hosp.id}/members/${sara.id}`);
check('remove employee, then delete the empty contract', (await m.call('DELETE', `/api/contracts/${hosp.id}`)).status, 200);

section('Import: preview');
const paste = [
  'Employee No\tFull Name\tEmail ID\tMobile\tDepartment\tDesignation\tContract\tSite\tJoined On',
  'EMP-2001\tFatima Noor\tfatima.noor@example.com\t+971 50 111 0001\tOperations\tSupervisor\tC-2041\tDubai Mall\t15/01/2026',
  'EMP-2002\tJohn Mathew\t\t+971 50 111 0002\tSecurity\tGuard\tAirport Terminal Maintenance\tAbu Dhabi\t46000',
  'OPS-012\tAhmed Qureshi\t\t+971 55 999 9999\t\t\t\t\t',
  'EMP-2003\tBad Email\tnot-an-email\t\t\t\t\t\t',
  'EMP-2001\tDuplicate Row\t\t\t\t\t\t\t',
  'EMP-2004\t\t\t\t\t\t\t\t',
  'IT-001\tTotally New Name\t\t\t\t\t\t\t',
].join('\n');
const before = (await emps('?active=all')).length;
const pv = (await m.call('POST', '/api/employees/import', { text: paste })).data;
check('preview counts: 2 new, 2 updates, 3 errors', `${pv.summary.created}/${pv.summary.updated}/${pv.summary.errors}`, '2/2/3');
check('will create the missing department and designations', `${pv.summary.newDepartments.join()}|${pv.summary.newDesignations.join()}`, 'Security|Supervisor,Guard');
check('row errors explain the problem', pv.rows.filter((r) => r.status === 'error').map((r) => r.message.split(' ')[0]).join(','), '"not-an-email",This,Full');
check('preview saved nothing', (await emps('?active=all')).length, before);

section('Import: commit');
const done = (await m.call('POST', '/api/employees/import', { text: paste, commit: true })).data;
check('import done', `${done.committed}/${done.summary.created}/${done.summary.updated}`, 'true/2/2');
const after = await emps('?q=EMP-200');
const fatima = after.find((e) => e.emp_code === 'EMP-2001');
check('new employee with department, designation, contract, site', `${fatima.department}/${fatima.designation}/${fatima.contract_code}/${fatima.location}`, 'Operations/Supervisor/C-2041/Dubai Mall');
const fcard = (await m.call('GET', `/api/employees/${fatima.id}`)).data;
check('day/month/year date read correctly', fcard.joined_on, '2026-01-15');
const john = after.find((e) => e.emp_code === 'EMP-2002');
check('contract matched by name; Excel date number converted', `${john.contract_code}/${(await m.call('GET', `/api/employees/${john.id}`)).data.joined_on}`, 'C-3107/2025-12-09'); // Excel day 46000 = 9 Dec 2025 (day 45658 = 1 Jan 2025)
const a2 = (await emps('?q=OPS-012'))[0];
check('existing employee updated; empty cells did not erase anything', `${a2.phone}/${a2.contract_code}/${a2.department}`, '+971 55 999 9999/C-2041/Operations');
check('imported employees can use the IT Help Hub straight away', (await new Client(BASE, { portal: true }).call('POST', '/api/portal/login', { emp_code: 'EMP-2002', name: 'John Mathew' })).status, 200);
check('import recorded in the audit log', (await m.call('GET', '/api/audit')).data.some((a) => a.action === 'import' && /2 new, 2 updated/.test(a.details)), true);
const csvText = 'Employee No;Full Name;Department\n"EMP-3001";"Smith, Anna";"Finance"\n';
check('CSV with semicolons and quoted commas', (await m.call('POST', '/api/employees/import', { text: csvText, commit: true })).data.summary.created, 1);
check('…name kept intact', (await emps('?q=EMP-3001'))[0].name, 'Smith, Anna');
check('"don\'t create missing" reports unknown names', (await m.call('POST', '/api/employees/import', { text: 'Employee No,Full Name,Department\nEMP-3002,Ana Lee,Nowhere Dept', createMissing: false })).data.rows[0].message, 'Unknown department "Nowhere Dept"');
check('heading row is required', (await m.call('POST', '/api/employees/import', { text: 'EMP-1,Someone\nEMP-2,Other' })).status, 400);

section('Permissions');
const roles = (await m.call('GET', '/api/roles')).data;
const hr = (await m.call('POST', '/api/roles', { name: 'HR Admin', permissions: ['people.manage'] })).data.id;
await m.call('POST', '/api/users', { name: 'Hr Person', email: 'hr.person@difm.local', role_id: hr, password: 'HrPerson123', must_change: false });
const hrc = new Client(BASE);
await masterLogin(hrc, 'hr.person@difm.local', 'HrPerson123');
const hrImport = (await hrc.call('POST', '/api/employees/import', { text: 'Employee No,Full Name\nIT-001,Hacked Name\nEMP-4001,New Hire', commit: true })).data;
check('HR can import staff…', hrImport.summary.created, 1);
check('…but cannot change someone with more access (the master)', hrImport.rows[0].status, 'error');
check('HR cannot create contracts (needs organisation rights)', (await hrc.call('POST', '/api/contracts', { code: 'X-1', name: 'x' })).status, 403);
const tech = new Client(BASE);
await masterLogin(tech, 'daniel.mensah@difm.local');
check('technicians can view employees and contracts', `${(await tech.call('GET', '/api/employees')).status}/${(await tech.call('GET', '/api/contracts')).status}`, '200/200');
check('…but cannot import', (await tech.call('POST', '/api/employees/import', { text: 'Employee No,Full Name\nX-1,Y Z' })).status, 403);
const emp = new Client(BASE, { portal: true });
await emp.call('POST', '/api/portal/login', { emp_code: 'HR-011', name: 'James Carter' });
check('staff on the portal cannot see the directory', `${(await emp.call('GET', '/api/employees')).status}/${(await emp.call('GET', '/api/contracts')).status}`, '403/403');
check('admin role exists for reference', !!roles.find((r) => r.code === 'admin'), true);

section('Transfer equipment between employees');
const held = async (id) => (await m.call('GET', `/api/employees/${id}`)).data.assets.map((a) => a.tag).sort().join(',');
const mob = (await m.call('GET', '/api/assets?q=MOB-0001')).data[0];
const sarasBefore = (await m.call('GET', `/api/employees/${sara.id}`)).data.assets.length;
const one = await m.call('POST', '/api/assets/transfer', { from_user_id: ahmed.id, to_user_id: sara.id, asset_ids: [mob.id], condition: 'Fair', notes: 'Covering the mall site' });
check('transfer one asset', `${one.status}/${one.data.transferred}/${one.data.tags}`, '200/1/MOB-0001');
check('…it left Ahmed and is now with Sara', `${await held(ahmed.id)}|${(await held(sara.id)).includes('MOB-0001')}`, 'LAP-0003|true');
const hist = (await m.call('GET', `/api/assets/${mob.id}`)).data;
const [now, prev] = hist.assignments;
check('…history keeps both people (closed record + new record)', `${prev.user_name}:${!!prev.returned_at}:${prev.condition_in} → ${now.user_name}:${!!now.returned_at}`, `Ahmed Qureshi:true:Fair → ${sara.name}:false`);
check('…with the reason on the new record', /Transferred from Ahmed Qureshi\nCovering the mall site/.test(now.notes), true);
check('…still shown as assigned', hist.asset.status, 'assigned');
check('…recorded in the activity log', hist.history.some((h) => h.action === 'transfer' && /to Sara|to /.test(h.details)), true);
const box = (await m.call('GET', '/api/email/outbox')).data;
check('…the new holder is emailed', box.some((e) => e.to_addr === sara.email && /transferred to you/.test(e.subject)), true);
check('…and the previous holder gets a receipt', box.some((e) => /^ahmed\.qureshi@/.test(e.to_addr) && /handed over/.test(e.subject)), true);
check('cannot transfer something they no longer hold', (await m.call('POST', '/api/assets/transfer', { from_user_id: ahmed.id, to_user_id: sara.id, asset_ids: [mob.id] })).status, 400);
check('cannot transfer to the same person', (await m.call('POST', '/api/assets/transfer', { from_user_id: sara.id, to_user_id: sara.id })).status, 400);
check('must choose who receives it', (await m.call('POST', '/api/assets/transfer', { from_user_id: sara.id })).status, 400);
const all3 = await m.call('POST', '/api/assets/transfer', { from_user_id: sara.id, to_user_id: ahmed.id });
check('transfer everything a person holds (leaver / site move)', all3.data.transferred, sarasBefore + 1);
check('…they now hold nothing', await held(sara.id), '');
check('…and the receiver has it all', (await held(ahmed.id)).split(',').length, sarasBefore + 2);
check('nothing left to transfer', (await m.call('POST', '/api/assets/transfer', { from_user_id: sara.id, to_user_id: ahmed.id })).status, 400);
check('technicians can transfer', (await tech.call('POST', '/api/assets/transfer', { from_user_id: ahmed.id, to_user_id: sara.id, asset_ids: [mob.id] })).status, 200);
check('HR without asset rights cannot', (await hrc.call('POST', '/api/assets/transfer', { from_user_id: sara.id, to_user_id: ahmed.id })).status, 403);
check('staff on the portal cannot', (await emp.call('POST', '/api/assets/transfer', { from_user_id: sara.id, to_user_id: ahmed.id })).status, 403);

section('Transfer picked assets from the inventory (different holders)');
const lap = (await m.call('GET', '/api/assets?q=LAP-0003')).data[0];
const james = list.find((e) => e.emp_code === 'HR-011');
const pick = await m.call('POST', '/api/assets/transfer', { to_user_id: james.id, asset_ids: [lap.id, mob.id] });
check('two picked items from two people', `${pick.status}/${pick.data.transferred}`, '200/2');
check('…both now with James', `${await held(james.id)}`.includes('LAP-0003') && `${await held(james.id)}`.includes('MOB-0001'), true);
check('…each record names the right previous holder', `${(await m.call('GET', `/api/assets/${lap.id}`)).data.assignments[0].notes}|${(await m.call('GET', `/api/assets/${mob.id}`)).data.assignments[0].notes}`, `Transferred from Ahmed Qureshi|Transferred from ${sara.name}`);
const box2 = (await m.call('GET', '/api/email/outbox')).data;
check('…each previous holder gets their own receipt', box2.filter((e) => /handed over: (HP EliteBook|iPhone)/.test(e.subject)).length >= 2, true);
const stock = (await m.call('GET', '/api/assets?status=in_stock')).data[0];
check('items in stock cannot be transferred (use Assign)', (await m.call('POST', '/api/assets/transfer', { to_user_id: james.id, asset_ids: [stock.id] })).status, 400);
check('cannot transfer to the person who already has it', (await m.call('POST', '/api/assets/transfer', { to_user_id: james.id, asset_ids: [lap.id] })).status, 400);
check('must pick at least one asset', (await m.call('POST', '/api/assets/transfer', { to_user_id: james.id, asset_ids: [] })).status, 400);
check('unknown asset rejected', (await m.call('POST', '/api/assets/transfer', { to_user_id: ahmed.id, asset_ids: [999999] })).status, 404);
report();
