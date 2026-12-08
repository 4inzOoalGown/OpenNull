// Runs a TypeScript tool from this repository (bundled with esbuild into a temporary file).
//   node scripts/run-ts.mjs <file.ts> [args...]
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const [entry, ...args] = process.argv.slice(2);
const work = mkdtempSync(join(tmpdir(), 'run-ts-'));
try {
  const outfile = join(work, basename(entry).replace(/\.ts$/, '.cjs'));
  await build({ entryPoints: [resolve(entry)], bundle: true, platform: 'node', format: 'cjs', target: 'node22', outfile, logLevel: 'warning' });
  execFileSync(process.execPath, [outfile, ...args], { stdio: 'inherit' });
} finally {
  rmSync(work, { recursive: true, force: true });
}
