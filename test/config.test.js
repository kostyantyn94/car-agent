import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { parseEnv } from 'node:util';

const read = (name) => readFile(new URL(`../${name}`, import.meta.url), 'utf8');

test('.env.example: рядок можна розкоментувати як є, значення збігаються з кодом, усі змінні описано в README', async () => {
  const [example, code, readme] = await Promise.all(['.env.example', 'src/config.js', 'README.md'].map(read));
  const env = parseEnv(example.replace(/^# (?=[A-Z_]+=)/gm, ''));
  const defaults = [...code.matchAll(/num\('(\w+)', ([\d_]+)\)/g)].map(([, name, value]) => [name, value.replaceAll('_', '')]);
  assert.equal(defaults.length, 7);
  for (const [name, value] of defaults) assert.equal(env[name], value, name);
  assert.ok(code.includes(`'${env.DATABASE_URL}'`));
  for (const name of [...Object.keys(env), 'EVAL_URL']) assert.ok(readme.includes(`\`${name}\``), name);
});
