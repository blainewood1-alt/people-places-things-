// Asks for the password and API key, and saves them in .env. Run with: docker compose run --rm setup
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';

const file = path.resolve(process.argv[2] ?? '.env');
const old = Object.fromEntries((fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '').split(/\r?\n/).map((l) => /^([A-Z_]+)=(.*)$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2]]));
const lines = readline.createInterface({ input: process.stdin, output: process.stdout });
const answers = lines[Symbol.asyncIterator]();
const ask = async (q) => { process.stdout.write(q); const { value, done } = await answers.next(); if (done) { console.log('\nStopped. Nothing was saved.'); process.exit(1); } return value.trim(); };
// Single quotes keep characters such as $ and # as typed, both for Docker and for Node.
const bad = (v) => /['\\]/.test(v);
let password;
for (;;) {
  password = await ask(`Choose a password for Larder, at least 10 characters${old.APP_PASSWORD ? ' (press Enter to keep the current one)' : ''}: `);
  if (!password && old.APP_PASSWORD) { password = null; break; }
  if (password.length < 10) console.log('That is too short. Larder will be reachable from the internet, so use at least 10 characters.');
  else if (bad(password)) console.log("Leave out ' and \\.");
  else break;
}
let key;
for (;;) {
  key = await ask(`Paste your Anthropic API key, or press Enter to ${old.ANTHROPIC_API_KEY ? 'keep the current one' : 'skip it for now'}: `);
  if (!key || /^sk-ant-[\w-]+$/.test(key)) break;
  console.log('That does not look like an Anthropic key. They start with sk-ant-.');
}
lines.close();
if (password) old.APP_PASSWORD = `'${password}'`;
if (key) old.ANTHROPIC_API_KEY = key;
fs.writeFileSync(file, Object.entries(old).map(([k, v]) => `${k}=${v}\n`).join(''), { mode: 0o600 });
try { const dir = fs.statSync(path.dirname(file)); fs.chownSync(file, dir.uid, dir.gid); } catch { /* Windows and Mac folders don't need this */ }
console.log('\nSaved. Now start Larder with: docker compose up -d');
