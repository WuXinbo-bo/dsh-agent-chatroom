import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import ts from 'typescript';

// Explicit, pinned, repeatable source import. Never read the user's runtime data.
const source = process.env.METACODE_SOURCE;
if (!source) throw new Error('Set METACODE_SOURCE to the Meta-Code source checkout.');
const expected = 'a185b7bd7e7ec1819093df32f36ee8cbd82053dd';
const revision = execFileSync('git', ['rev-parse', `${expected}^{commit}`], {cwd: source, encoding: 'utf8'}).trim();
const sourceFiles = new Set(execFileSync('git', ['ls-tree', '-r', '--name-only', revision], {cwd: source, encoding: 'utf8'}).trim().split('\n'));
const originals = new Map();
function readSource(file) {
  if (!originals.has(file)) originals.set(file, execFileSync('git', ['show', `${revision}:${file}`], {cwd: source, maxBuffer: 8 * 1024 * 1024}));
  return originals.get(file);
}
const destination = path.resolve('extensions/dsh-multichat/vendor/metacode');
const testNames = [
  'task-collaboration', 'team-round', 'team-studio', 'team-work', 'team-work-continuity',
  'conversation-activities', 'autonomous-group-participation', 'group-execution-contract',
  'group-goal-lifecycle', 'group-work', 'conversation-rewrite', 'message-paths',
  'collaboration-presentation', 'group-composer-ui', 'group-message-details',
  'automatic-history-ui', 'question-navigation-ui',
];
const seeds = [
  'server/tasks/collaborationRoutes.ts', 'server/tasks/historyTool.ts',
  'server/tasks/context.ts', 'server/tasks/messagePaths.ts',
  'src/collaboration/TaskCollaborationPanel.tsx',
  'src/conversation/reading.css', 'src/conversation/navigation.css',
  'src/styles.css', 'src/design/conversation.css',
  ...testNames.map(name => `scripts/test-${name}.mjs`),
];
const referenceFiles = ['server/index.ts']; // Static upstream assembly assertions; never imported by the extension.
const files = new Map(), externals = new Set(), typeEdges = [];
function resolveLocal(from, request) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), request));
  if (base.startsWith('../') || path.isAbsolute(base)) throw new Error(`Import leaves source tree: ${from}`);
  return [base, base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx'), base + '.ts', base + '.tsx', base + '/index.ts', base + '/index.tsx']
    .find(candidate => sourceFiles.has(candidate));
}
function follow(file, request, typeOnly = false) {
  if (!request.startsWith('.')) { if (!typeOnly) externals.add(request); return; }
  const target = resolveLocal(file, request);
  if (!target) throw new Error(`Unresolved ${file}: ${request}`);
  if (typeOnly) { typeEdges.push({from: file, to: target}); return; }
  visit(target);
}
function visit(file) {
  if (files.has(file)) return;
  const bytes = readSource(file);
  files.set(file, {path: file, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length});
  if (!/\.[cm]?[jt]sx?$/.test(file)) return;
  const tree = ts.createSourceFile(file, bytes.toString(), ts.ScriptTarget.Latest, true);
  function node(n) {
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
      const bindings = n.importClause?.namedBindings;
      const only = n.isTypeOnly || n.importClause?.isTypeOnly ||
        bindings && ts.isNamedImports(bindings) && !n.importClause.name && bindings.elements.length > 0 && bindings.elements.every(e => e.isTypeOnly);
      follow(file, n.moduleSpecifier.text, Boolean(only));
    }
    if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword && ts.isStringLiteral(n.arguments[0])) follow(file, n.arguments[0].text);
    if (ts.isNewExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'URL' && n.arguments?.[0] && ts.isStringLiteral(n.arguments[0]) && /\.worker\.[jt]s$/.test(n.arguments[0].text)) follow(file, n.arguments[0].text);
    ts.forEachChild(n, node);
  }
  node(tree);
}
seeds.forEach(visit);
for (const file of referenceFiles) {
  const bytes = readSource(file);
  files.set(file, {path: file, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, referenceOnly: true});
}
// Type contracts are copied without recursively importing unrelated executable hosts.
for (let i = 0; i < typeEdges.length; i++) {
  const file = typeEdges[i].to;
  if (files.has(file)) continue;
  const bytes = readSource(file);
  files.set(file, {path: file, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, typeContract: true});
}
for (const file of files.keys()) {
  const target = path.join(destination, file);
  if (fs.existsSync(target) && process.argv.indexOf('--overwrite') < 0) throw new Error(`Refusing to overwrite migrated edits: ${target}`);
}
for (const file of files.keys()) {
  const target = path.join(destination, file);
  fs.mkdirSync(path.dirname(target), {recursive: true});
  fs.writeFileSync(target, readSource(file));
}
const packageRoot = path.resolve('extensions/dsh-multichat');
fs.writeFileSync(path.join(packageRoot, 'LICENSE'), readSource('LICENSE'));
fs.writeFileSync(path.join(packageRoot, 'NOTICE'), 'This extension contains code and UI from Meta-Code, licensed under Apache-2.0.\nSource revision: ' + expected + '\nDSH integration and any modifications are recorded in this repository.\n');
fs.writeFileSync(path.join(packageRoot, 'metacode-source.json'), JSON.stringify({revision, files: [...files.values()].sort((a,b) => a.path.localeCompare(b.path)), externals: [...externals].sort(), typeEdges}, null, 2) + '\n');
console.log(JSON.stringify({revision, files: files.size, bytes: [...files.values()].reduce((n,f) => n+f.bytes,0), tests: testNames.length, externals: [...externals].sort()}));
