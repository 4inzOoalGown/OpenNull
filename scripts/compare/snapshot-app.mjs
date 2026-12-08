// Copies the built app (apps/desktop: package.json, dist, assets, baseline) into a folder of its own,
// named after the commit, and prints the folder. Measurements started with OPENNULL_APP_DIR=<folder>
// then use exactly this build, whatever happens to the source tree meanwhile.
//   node scripts/build.mjs && node scripts/compare/snapshot-app.mjs
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { root } from './lib.mjs';

const app = join(root, 'apps', 'desktop');
const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const dirty = execFileSync('git', ['status', '--porcelain', '--', 'apps', 'packages'], { cwd: root, encoding: 'utf8' }).trim() !== '';
const target = join(tmpdir(), 'on-bench', `app-${commit}${dirty ? '-dirty' : ''}`);
if (existsSync(target)) rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
for (const part of ['package.json', 'dist', 'assets', 'baseline']) cpSync(join(app, part), join(target, part), { recursive: true });
writeFileSync(join(target, 'SNAPSHOT.json'), JSON.stringify({ commit, dirty, created: new Date().toISOString() }, null, 1));
console.log(target);
