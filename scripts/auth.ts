// Manage sign-in from this computer, for example when the password is forgotten.
// Anyone who can run this already controls the data folder, so it needs no password.
//
//   node scripts/auth.ts status
//   node scripts/auth.ts set-password        (asks for the password; or pipe it in)
//   node scripts/auth.ts reset               (turns sign-in off and signs everything out)
//   node scripts/auth.ts token <name> [read|write]   (prints a new API token once)
import { stdin, stdout } from 'node:process';
import { authEnabled, clearPassword, createToken, listTokens, MIN_PASSWORD, setPassword } from '../server/auth/auth.ts';

async function readSecret(prompt: string): Promise<string> {
  if (!stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const c of stdin) chunks.push(c as Buffer);
    return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
  }
  stdout.write(prompt);
  return new Promise((resolve) => {
    let value = '';
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const onData = (ch: string) => {
      for (const c of ch) {
        if (c === '\r' || c === '\n') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off('data', onData);
          stdout.write('\n');
          return resolve(value);
        }
        if (c === '\u0003') process.exit(130);
        if (c === '\u007f' || c === '\b') value = value.slice(0, -1);
        else value += c;
      }
    };
    stdin.on('data', onData);
  });
}

const [cmd, ...rest] = process.argv.slice(2);
switch (cmd) {
  case 'status':
    console.log(`Sign-in is ${authEnabled() ? 'ON' : 'OFF (anyone who can reach Sidera can use it)'}.`);
    for (const t of listTokens()) console.log(`  token ${t.id}  ${t.scope.padEnd(5)}  ${t.name}  last used ${t.lastUsedAt ?? 'never'}`);
    break;
  case 'set-password': {
    const a = await readSecret(`New password (at least ${MIN_PASSWORD} characters): `);
    if (stdin.isTTY) {
      const b = await readSecret('Again: ');
      if (a !== b) { console.error('The two did not match. Nothing changed.'); process.exit(1); }
    }
    try { setPassword(a); } catch (e) { console.error((e as Error).message); process.exit(1); }
    console.log('Password set. Every device is signed out; sign in again with the new password.');
    break;
  }
  case 'reset':
    clearPassword();
    console.log('Sign-in is off and every session is signed out. Set a new password from More > Security, or with set-password.');
    break;
  case 'token': {
    const [name, scope = 'read'] = rest;
    try {
      const t = createToken(name, scope);
      console.log(`Token "${t.view.name}" (${t.view.scope}). Copy it now; it cannot be shown again:\n\n${t.token}\n`);
    } catch (e) { console.error((e as Error).message); process.exit(1); }
    break;
  }
  default:
    console.log('Usage: node scripts/auth.ts status | set-password | reset | token <name> [read|write]');
    process.exit(cmd ? 1 : 0);
}
