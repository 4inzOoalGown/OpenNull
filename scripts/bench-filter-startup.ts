// Time of each synchronous step the filter service performs before the first window can open,
// measured on the shipped baseline (same files a first start uses).
//   node scripts/run-ts.mjs scripts/bench-filter-startup.ts [rounds]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { engineFactory } from '../packages/adblock-engine/src/index';
import { ENGINE_KINDS, loadBaseline, loadScriptletLibrary, readBaselineEngine } from '../packages/filter-manager/src/index';
import { CompactBlocklist } from '../packages/security-engine/src/index';

const rounds = Number(process.argv[2] ?? 15);
// Run from the repository root (the bundled tool itself lives in a temporary folder).
const root = process.cwd();
const app = join(root, 'apps', 'desktop');
const times: Record<string, number[]> = {};
const time = <T>(name: string, fn: () => T): T => {
  const t = performance.now();
  const value = fn();
  (times[name] ??= []).push(performance.now() - t);
  return value;
};
for (let i = 0; i < rounds; i++) {
  time('scriptlet library (read + SHA-256 + parse)', () => loadScriptletLibrary(join(app, 'assets', 'scriptlets', 'resources.json')));
  const baseline = time('baseline manifest', () => loadBaseline(join(app, 'dist', 'assets', 'baseline-manifest.json'), join(app, 'baseline')))!;
  for (const kind of ENGINE_KINDS) {
    const bytes = time(`read + verify engine-${kind}`, () => readBaselineEngine(baseline, kind));
    time(`deserialize engine-${kind}`, () => (kind === 'blocklist' ? CompactBlocklist.deserialize(bytes) : engineFactory.deserialize(bytes)));
  }
  time('read engine-content without verification (for comparison)', () => readFileSync(join(app, 'baseline', 'engine-content.bin')));
}
const median = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];
for (const [name, v] of Object.entries(times)) console.log(`${median(v).toFixed(1).padStart(7)} ms  (min ${Math.min(...v).toFixed(1)}, max ${Math.max(...v).toFixed(1)})  ${name}`);
