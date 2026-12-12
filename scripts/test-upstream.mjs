import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const root = path.resolve('extensions/dsh-multichat/vendor/metacode');
const browser = new Set(['test-automatic-history-ui.mjs', 'test-question-navigation-ui.mjs']);
const tests = fs.readdirSync(path.join(root, 'scripts')).filter(name => /^test-.*\.mjs$/.test(name) && !browser.has(name));
const selected = process.argv.slice(2);
const results = [];
for (const name of tests.filter(name => !selected.length || selected.some(s => name.includes(s)))) {
  const result = await new Promise(resolve => {
    const child = spawn(process.execPath, ['--import', 'tsx', path.join('scripts', name)], {cwd: root, env: process.env, stdio: ['ignore', 'pipe', 'pipe']});
    let output = '';
    child.stdout.on('data', bytes => { output = (output + bytes).slice(-16000); });
    child.stderr.on('data', bytes => { output = (output + bytes).slice(-16000); });
    const timeout = setTimeout(() => child.kill('SIGTERM'), 60000);
    child.on('exit', (code, signal) => { clearTimeout(timeout); resolve({name, passed: code === 0, exitCode: code, signal, output}); });
    child.on('error', error => { clearTimeout(timeout); resolve({name, passed: false, output: error.message}); });
  });
  results.push(result);
  console.log(`${result.passed ? 'PASS' : 'FAIL'} ${name}`);
  if (!result.passed) console.log(result.output.slice(-4500));
}
fs.mkdirSync('docs/parity', {recursive: true});
fs.writeFileSync('docs/parity/upstream-results.json', JSON.stringify({scope: 'Migrated upstream offline tests only; not DSH integration or GUI acceptance.', results}, null, 2) + '\n');
if (results.some(result => !result.passed)) process.exitCode = 1;
