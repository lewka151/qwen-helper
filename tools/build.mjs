import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => readFile(resolve(root, relative), 'utf8');

const header = (await read('src/userscript.header.txt')).trimEnd();
const core = await read('src/core.js');
const ui = await read('src/ui.js');

if (!header.includes('// ==UserScript==') || !header.endsWith('// ==/UserScript==')) {
  throw new Error('Header must contain a complete userscript metadata block.');
}
if (!core.includes('CCCommandCenterCore')) {
  throw new Error('Core bundle does not expose CCCommandCenterCore.');
}
if (ui.includes('// ==/UserScript==')) {
  throw new Error('UI file must not contain userscript metadata markers.');
}

const output = [
  header,
  '',
  core.trimEnd(),
  '',
  ui.trimEnd(),
  '',
].join('\n');

const target = resolve(root, 'qwen-command-center.user.js');
await mkdir(dirname(target), { recursive: true });
await writeFile(target, output, 'utf8');

const lines = output.split('\n').length;
const bytes = Buffer.byteLength(output, 'utf8');
console.log(`Built ${target}`);
console.log(`${lines} lines, ${bytes} bytes`);
