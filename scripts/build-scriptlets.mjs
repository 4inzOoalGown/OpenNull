// Builds the scriptlet library that ships with the browser.
//
// Scriptlets are small programs that filter rules inject into web pages (e.g. to
// remove ad data from a video player). They run inside every page, so the library
// is never downloaded at runtime: it is generated here from a pinned commit of
// uBlock Origin (GPL-3.0), committed to the repository and verified by hash at
// startup (see packages/filter-manager/src/scriptlets.ts).
//
// The upstream sources are only READ (parsed into a syntax tree); nothing from
// them is executed by this script.
//
//   node scripts/build-scriptlets.mjs --source <dir>   build from an extracted uBlock Origin source tree
//   node scripts/build-scriptlets.mjs --redirects <resources.json>   redirect resources file (see below)
//   add --check to fail when the committed library differs from the rebuilt one
//
// Getting the pinned inputs (run once, then pass the paths):
//   curl -L https://codeload.github.com/gorhill/uBlock/tar.gz/<UBO_COMMIT> | tar -xz
//   curl -LO https://raw.githubusercontent.com/ghostery/adblocker/<GHOSTERY_COMMIT>/packages/adblocker/assets/ublock-origin/resources.json
//
// To update: change the pins below, fetch the new inputs, run the script, review the diff, commit.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';
import { parseAst } from 'rolldown/parseAst';

/** uBlock Origin release the scriptlets are taken from. */
export const UBO_TAG = '1.77.4';
export const UBO_COMMIT = '107ff911f2c091fb38ef9b3d3c7e84e2d0eb18fa';
/** Redirect resources (neutral replacement files) as packaged by the Ghostery adblocker project. */
export const GHOSTERY_COMMIT = '7f5784d0a1dc177171ee3d6d39a7e4ac7a7eecec';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'apps', 'desktop', 'assets', 'scriptlets');
const outFile = join(outDir, 'resources.json');
const sourceFile = join(outDir, 'SOURCE.json');
const argument = (name) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? null : (process.argv[index + 1] ?? null);
};
const check = process.argv.includes('--check');
const sourceDir = argument('--source');
const redirectsFile = argument('--redirects');
if (!sourceDir || !redirectsFile) {
  console.error('usage: node scripts/build-scriptlets.mjs --source <uBlock source tree> --redirects <resources.json> [--check]');
  process.exit(2);
}
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

// ---- 1. scriptlets: static extraction from src/js/resources/*.js
const resourcesDir = join(sourceDir, 'src', 'js', 'resources');
/** declared name → source text of the function / class */
const declarations = new Map();
/** registrations in source order */
const registrations = [];

const literal = (node, what) => {
  if (node?.type === 'Literal' && (typeof node.value === 'string' || typeof node.value === 'boolean')) return node.value;
  throw new Error(`${what}: expected a literal`);
};

function readRegistration(file, objectNode, fnNode) {
  const entry = { file, name: null, aliases: [], dependencies: [], requiresTrust: false, world: 'MAIN', fn: fnNode?.type === 'Identifier' ? fnNode.name : null };
  for (const property of objectNode.properties) {
    if (property.type !== 'Property' || property.computed) throw new Error(`${file}: unsupported registration syntax`);
    const key = property.key.name ?? property.key.value;
    const value = property.value;
    if (key === 'name') entry.name = literal(value, `${file} name`);
    else if (key === 'fn') {
      if (value.type !== 'Identifier') throw new Error(`${file}: fn must be an identifier`);
      entry.fn = value.name;
    } else if (key === 'aliases') entry.aliases = value.elements.map((e) => literal(e, `${file} alias`));
    else if (key === 'dependencies') entry.dependencies = value.elements.map((e) => (e.type === 'Identifier' ? { ref: e.name } : literal(e, `${file} dependency`)));
    else if (key === 'requiresTrust') entry.requiresTrust = literal(value, `${file} requiresTrust`) === true;
    else if (key === 'world') entry.world = literal(value, `${file} world`);
    // Injection order hint of the upstream extension; the engine used here has no equivalent.
    else if (key === 'priority') continue;
    else throw new Error(`${file}: unknown registration property "${key}"`);
  }
  if (typeof entry.name !== 'string' || !entry.fn) throw new Error(`${file}: incomplete registration`);
  registrations.push(entry);
}

/** Reads one module; modules it imports from outside the resources folder are read as well (declarations only come from there). */
const parsed = new Set();
function readModule(path, label) {
  if (parsed.has(path)) return;
  parsed.add(path);
  const text = readFileSync(path, 'utf8');
  const ast = parseAst(text, { sourceType: 'module' });
  for (const statement of ast.body) {
    if (statement.type === 'ImportDeclaration' && typeof statement.source.value === 'string' && statement.source.value.startsWith('../')) {
      const target = resolve(dirname(path), statement.source.value);
      if (!target.startsWith(resolve(sourceDir, 'src', 'js'))) throw new Error(`${label}: import outside the source tree`);
      readModule(target, statement.source.value);
      continue;
    }
    const declaration = statement.type === 'ExportNamedDeclaration' && statement.declaration ? statement.declaration : statement;
    if ((declaration.type === 'FunctionDeclaration' || declaration.type === 'ClassDeclaration') && declaration.id) {
      const name = declaration.id.name;
      const body = text.slice(declaration.start, declaration.end);
      if (declarations.has(name) && declarations.get(name) !== body) throw new Error(`${label}: "${name}" is declared differently in two files`);
      declarations.set(name, body);
      continue;
    }
    if (statement.type !== 'ExpressionStatement' || statement.expression.type !== 'CallExpression') continue;
    const call = statement.expression;
    if (call.callee.type === 'Identifier' && call.callee.name === 'registerScriptlet') {
      readRegistration(label, call.arguments[1], call.arguments[0]);
    } else if (call.callee.type === 'MemberExpression' && call.callee.object.name === 'builtinScriptlets' && call.callee.property.name === 'push') {
      readRegistration(label, call.arguments[0], null);
    }
  }
}
for (const file of readdirSync(resourcesDir).filter((f) => f.endsWith('.js')).sort()) readModule(join(resourcesDir, file), file);

const nameOfFunction = new Map(registrations.map((r) => [r.fn, r.name]));
const seen = new Set();
const scriptlets = registrations.map((r) => {
  const original = declarations.get(r.fn);
  if (!original) throw new Error(`${r.file}: no declaration found for "${r.fn}" (${r.name})`);
  // Up to 35 scriptlets are injected into a single page; minifying halves what has to be sent and parsed.
  // Top-level names are kept (other scriptlets call their dependencies by name).
  const body = transformSync(original, { minify: true, target: 'chrome140', legalComments: 'none' }).code.trim();
  for (const name of [r.name, ...r.aliases]) {
    if (seen.has(name)) throw new Error(`duplicate scriptlet name: ${name}`);
    seen.add(name);
  }
  const dependencies = r.dependencies.map((d) => {
    if (typeof d === 'string') return d;
    const resolved = nameOfFunction.get(d.ref);
    if (!resolved) throw new Error(`${r.name}: dependency "${d.ref}" is not a registered scriptlet`);
    return resolved;
  });
  return { name: r.name, aliases: [...new Set(r.aliases)], body, dependencies, executionWorld: r.world === 'ISOLATED' ? 'ISOLATED' : 'MAIN', requiresTrust: r.requiresTrust };
});
for (const scriptlet of scriptlets) for (const dependency of scriptlet.dependencies) if (!seen.has(dependency)) throw new Error(`${scriptlet.name}: missing dependency ${dependency}`);
scriptlets.sort((a, b) => (a.name < b.name ? -1 : 1));
if (scriptlets.length < 100) throw new Error(`only ${scriptlets.length} scriptlets found – upstream layout changed?`);

// ---- 2. redirect resources
const ghostery = JSON.parse(readFileSync(redirectsFile, 'utf8'));
if (!Array.isArray(ghostery.redirects)) throw new Error('redirect resources missing');
const redirects = ghostery.redirects.map(({ name, aliases, body, contentType }) => ({ name, aliases, body, contentType }));

const text = JSON.stringify({ scriptlets, redirects }, null, 1) + '\n';
const hash = sha256(text);
const source = {
  description: 'Scriptlet library shipped with the browser. Generated by scripts/build-scriptlets.mjs – do not edit by hand.',
  scriptlets: { project: 'uBlock Origin', license: 'GPL-3.0-or-later', repository: 'https://github.com/gorhill/uBlock', tag: UBO_TAG, commit: UBO_COMMIT, count: scriptlets.length, requiringTrust: scriptlets.filter((s) => s.requiresTrust).length },
  redirects: { project: 'uBlock Origin, as packaged by Ghostery adblocker', license: 'GPL-3.0-or-later', repository: 'https://github.com/ghostery/adblocker', commit: GHOSTERY_COMMIT, count: redirects.length },
  sha256: hash,
};

if (check) {
  const current = sha256(readFileSync(outFile));
  if (current !== hash) {
    console.error(`scriptlet library differs from the given sources\n  committed: ${current}\n  rebuilt:   ${hash}`);
    process.exitCode = 1;
  } else {
    console.log(`scriptlet library matches the given sources (${hash})`);
  }
} else {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(outFile, text);
  writeFileSync(sourceFile, JSON.stringify(source, null, 2) + '\n');
  // The hash the application checks at startup.
  writeFileSync(
    join(root, 'packages', 'filter-manager', 'src', 'scriptlets-pin.ts'),
    [
      '/** Generated by scripts/build-scriptlets.mjs together with apps/desktop/assets/scriptlets/resources.json – do not edit by hand. */',
      'export const SCRIPTLET_PIN = {',
      `  sha256: '${hash}',`,
      `  uboTag: '${UBO_TAG}',`,
      `  uboCommit: '${UBO_COMMIT}',`,
      `  redirectsCommit: '${GHOSTERY_COMMIT}',`,
      `  scriptlets: ${scriptlets.length},`,
      '} as const;',
      '',
    ].join('\n'),
  );
  console.log(`${scriptlets.length} scriptlets (${source.scriptlets.requiringTrust} require trust), ${redirects.length} redirect resources`);
  console.log(`sha256 ${hash}\nwritten: ${outFile}`);
}
