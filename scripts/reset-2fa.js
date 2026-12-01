// Emergency: reset two-factor sign-in for one account (for example the master, if both the phone and the
// recovery codes are lost). Needs access to the server itself, which is the point: it cannot be done over the web.
//
//   npm run reset-2fa -- admin@yourcompany.com
//
// The person signs in with their password and is asked to set up 2FA again.
import { get, run } from '../server/db.js';
import { resetMfa } from '../server/mfa.js';

const email = String(process.argv[2] || '').trim().toLowerCase();
if (!email) {
  console.error('Usage: npm run reset-2fa -- <email>');
  process.exit(1);
}
const user = get('SELECT id, name, email, is_master, totp_enabled FROM users WHERE email = ?', email);
if (!user) {
  console.error(`No account with email ${email}`);
  process.exit(1);
}
if (!user.totp_enabled) {
  console.log(`${user.name} does not have two-factor sign-in turned on. Nothing to do.`);
  process.exit(0);
}
resetMfa(user.id);
run('DELETE FROM sessions WHERE user_id = ?', user.id);
run('INSERT INTO audit_log(user_id, action, entity, entity_id, details) VALUES (NULL, ?, ?, ?, ?)',
  'mfa_reset', 'user', user.id, 'Two-factor sign-in reset from the server console');
console.log(`Two-factor sign-in reset for ${user.name}${user.is_master ? ' (master account)' : ''}. They will set it up again at their next sign-in.`);
