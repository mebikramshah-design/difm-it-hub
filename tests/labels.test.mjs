// Asset QR labels and where a scan leads.
import { Client, check, section, report, masterLogin } from './lib.mjs';

const [BASE] = process.argv.slice(2);
const it = new Client(BASE);
await masterLogin(it, 'daniel.mensah@difm.local');
const assets = (await it.call('GET', '/api/assets')).data;
const lap = assets.find((a) => a.tag === 'LAP-0003');

section('Labels');
const labels = await it.call('GET', `/api/assets/labels?ids=${lap.id},${assets[0].id}`);
check('labels generated for selected assets', labels.data.length, 2);
const l = labels.data.find((x) => x.tag === 'LAP-0003');
check('each label has a QR code and short link', `${l.qr.startsWith('data:image/svg+xml;base64,')}/${l.url.endsWith('/a/LAP-0003')}`, 'true/true');
check('needs at least one asset', (await it.call('GET', '/api/assets/labels?ids=')).status, 400);
const emp = new Client(BASE, { portal: true });
await emp.call('POST', '/api/portal/login', { emp_code: 'OPS-012', name: 'Ahmed Qureshi' });
check('staff cannot print labels', (await emp.call('GET', `/api/assets/labels?ids=${lap.id}`)).status, 403);

section('Scanning a label');
const go = async (c, tag) => (await c.call('GET', `/a/${tag}`, undefined, { portal: false })).headers.get('location');
check('IT staff → the asset record', await go(it, 'LAP-0003'), `/#/assets/${lap.id}`);
check('employee signed in on the portal → report a problem with that device', await go(emp, 'LAP-0003'), `/portal#/new?asset=${lap.id}`);
check('someone not signed in → portal (sign in, then report)', await go(new Client(BASE), 'LAP-0003'), `/portal#/new?asset=${lap.id}`);
check('unknown tag → portal home', await go(new Client(BASE), 'NOPE-9999'), '/portal');
report();
