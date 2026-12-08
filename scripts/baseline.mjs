// Creates apps/desktop/baseline (see scripts/baseline-tool.ts). Needs network access to the filter list servers.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const work = mkdtempSync(join(tmpdir(), 'baseline-tool-'));
try {
  const outfile = join(work, 'baseline-tool.cjs');
  await build({ entryPoints: [join(root, 'scripts', 'baseline-tool.ts')], bundle: true, platform: 'node', format: 'cjs', target: 'node22', outfile, logLevel: 'warning' });
  execFileSync(process.execPath, [outfile, join(root, 'apps', 'desktop')], { stdio: 'inherit' });
} finally {
  rmSync(work, { recursive: true, force: true });
}
