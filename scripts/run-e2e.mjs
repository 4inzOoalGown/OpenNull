// Runs every end-to-end suite, each step in its own browser process, and merges the results
// into .e2e-tmp/results.json. Exit code 0 only if every test of every suite passed.
//   node scripts/run-e2e.mjs            all suites
//   node scripts/run-e2e.mjs runner     only the suites whose name starts with the given text(s)
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { electronBinary } from './compare/lib.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// A copy in a short path when the checkout path is very long (see electronBinary in scripts/compare/lib.mjs).
const electron = electronBinary();
const out = join(root, '.e2e-tmp');
mkdirSync(out, { recursive: true });

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

const firstStart = (mode) => ({ id: `firststart-${mode}`, steps: [{ script: 'firststart.cjs', env: { FIRSTSTART_MODE: mode }, results: `results-firststart-${mode}.json` }] });
/** Two browser processes on one profile. `dies` marks a first phase that ends by killing the process on purpose. */
const restart = (scenario, dies = false) => ({
  id: `restart-${scenario}`,
  shared: true,
  steps: [1, 2].map((phase) => ({ script: 'restart.cjs', env: { RESTART_SCENARIO: scenario, RESTART_PHASE: String(phase) }, results: `results-restart-${scenario}-${phase}.json`, mayDie: dies && phase === 1 })),
});
const SUITES = [
  { id: 'runner', steps: [{ script: 'runner.cjs', env: {}, results: 'results-runner.json' }] },
  firstStart('baseline'),
  firstStart('gate'),
  firstStart('timeout'),
  firstStart('corrupt-cache'),
  firstStart('corrupt-baseline'),
  firstStart('partial-baseline'),
  firstStart('hung-compiler'),
  restart('session'),
  restart('crash', true),
  restart('clear-on-exit'),
  restart('downloads'),
  restart('downloads-crash', true),
  { id: 'onion', steps: [{ script: 'onion.cjs', env: {}, results: 'results-onion.json' }] },
  { id: 'proxy', steps: [{ script: 'proxy.cjs', env: {}, results: 'results-proxy.json' }] },
  {
    id: 'onion-crash',
    shared: true,
    steps: [
      { script: 'onion.cjs', env: { ONION_PHASE: 'crash-1' }, results: 'results-onion-crash-1.json', mayDie: true, noResults: true },
      { script: 'onion.cjs', env: { ONION_PHASE: 'crash-2' }, results: 'results-onion-crash-2.json' },
    ],
  },
];

const wanted = process.argv.slice(2);
const selected = wanted.length ? SUITES.filter((s) => wanted.some((w) => s.id.startsWith(w))) : SUITES;
const merged = [];
let failed = false;
let meta = {};
for (const suite of selected) {
  console.log(`\n=== ${suite.id}`);
  const sharedDir = suite.shared ? mkdtempSync(join(tmpdir(), 'browser-restart-')) : '';
  const sharedPort = suite.shared ? String(await freePort()) : '';
  const shared = suite.shared ? { RESTART_DIR: sharedDir, RESTART_PORT: sharedPort, ONION_DIR: sharedDir, ONION_PORT: sharedPort } : {};
  for (const step of suite.steps) {
    const file = join(out, step.results);
    rmSync(file, { force: true });
    const run = spawnSync(electron, [join(root, 'apps', 'desktop', 'dist', 'e2e', step.script)], { cwd: root, env: { ...process.env, ...shared, ...step.env }, stdio: 'inherit', timeout: 15 * 60_000 });
    if (run.status !== 0 && !step.mayDie) failed = true;
    // A phase that ends by dying on purpose writes no results of its own.
    if (step.noResults) continue;
    if (!existsSync(file)) {
      failed = true;
      merged.push({ suite: suite.id, name: `${suite.id}: step did not finish (${step.results})`, status: 'fail', detail: `exit code ${run.status}, signal ${run.signal}`, ms: 0 });
      break;
    }
    const data = JSON.parse(readFileSync(file, 'utf8'));
    if (data.electron) meta = { electron: data.electron, chrome: data.chrome, platform: data.platform };
    for (const result of data.results) merged.push({ suite: suite.id, ...result });
    if (data.results.some((r) => r.status === 'fail')) break;
  }
  if (shared.RESTART_DIR) rmSync(shared.RESTART_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
if (!wanted.length) writeFileSync(join(out, 'results.json'), JSON.stringify({ ...meta, results: merged }, null, 2));
const count = (status) => merged.filter((r) => r.status === status).length;
console.log(`\nend-to-end total: ${count('pass')} passed, ${count('fail')} failed, ${count('skip')} skipped`);
for (const r of merged.filter((x) => x.status === 'fail')) console.log(`  FAILED  [${r.suite}] ${r.name} — ${r.detail}`);
process.exit(failed || count('fail') > 0 ? 1 : 0);
