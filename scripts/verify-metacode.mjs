import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFileSync} from 'node:child_process';

const root = path.resolve('extensions/dsh-multichat');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'metacode-source.json'), 'utf8'));
const source = process.env.METACODE_SOURCE;
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const errors = [];
let adapted = 0;
for (const file of manifest.files) {
  if (file.adaptedSha256) adapted++;
  const target = path.resolve(root, 'vendor/metacode', file.path);
  if (!target.startsWith(path.join(root, 'vendor/metacode') + path.sep)) throw new Error('Invalid source path');
  if (!fs.existsSync(target) || hash(fs.readFileSync(target)) !== (file.adaptedSha256 || file.sha256)) errors.push(`Migrated source differs: ${file.path}`);
  if (source) {
    const original = execFileSync('git', ['show', `${file.revision || manifest.revision}:${file.path}`], {cwd: source, maxBuffer: 8 * 1024 * 1024});
    if (hash(original) !== file.sha256 || original.length !== file.bytes) errors.push(`Pinned source differs: ${file.path}`);
  }
}
if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
} else {
  console.log(`Verified ${manifest.files.length} source files (${adapted} documented adaptations)${source ? ' against the pinned Git commit' : ''}.`);
}
