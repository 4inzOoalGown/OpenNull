// Cost of the scripts injected into a page: time to look them up in the engine (browser process,
// blocks the page's start through the synchronous content:init call) and to compile them (renderer).
//   node scripts/run-ts.mjs scripts/bench-cosmetics.ts <engine-content.bin> <url> [rounds]
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { Script } from 'node:vm';
import { ghosteryFactory } from '../packages/adblock-engine/src/index';

const [enginePath, url, roundsArg] = process.argv.slice(2);
const rounds = Number(roundsArg ?? 40);
const engine = ghosteryFactory.deserialize(new Uint8Array(readFileSync(enginePath)));
const stats = (values: number[]) => {
  const s = [...values].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { median: +q(0.5).toFixed(3), p95: +q(0.95).toFixed(3), min: +s[0].toFixed(3), max: +s[s.length - 1].toFixed(3) };
};
const lookup: number[] = [];
let scripts: string[] = [];
for (let i = 0; i < rounds; i++) {
  const t = performance.now();
  scripts = engine.getInitialCosmetics(url, { styles: true, scriptlets: true }).scripts;
  lookup.push(performance.now() - t);
}
const compileEach: number[] = [];
for (let i = 0; i < rounds; i++) {
  const t = performance.now();
  // Every script separately, as the content preload injects them; a fresh source string defeats the code cache.
  for (const s of scripts) new Script(`try {\n${s}\n} catch (e) {}\n//${i}`);
  compileEach.push(performance.now() - t);
}
console.log(JSON.stringify({ url, scripts: scripts.length, characters: scripts.reduce((a, s) => a + s.length, 0), lookupMs: stats(lookup), compileMs: stats(compileEach) }));
