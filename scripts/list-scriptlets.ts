// Which scripts does the filter engine inject into a page? Lists each scriptlet with its arguments
// and how often exactly the same script occurs.
//   node scripts/run-ts.mjs scripts/list-scriptlets.ts <engine-content.bin> <url> [--json out.json]
import { readFileSync, writeFileSync } from 'node:fs';
import { ghosteryFactory } from '../packages/adblock-engine/src/index';

const [enginePath, url] = process.argv.slice(2);
const jsonIndex = process.argv.indexOf('--json');
const engine = ghosteryFactory.deserialize(new Uint8Array(readFileSync(enginePath)));
const scripts = engine.getInitialCosmetics(url, { styles: false, scriptlets: true }).scripts;

const counts = new Map<string, number>();
for (const s of scripts) counts.set(s, (counts.get(s) ?? 0) + 1);
const total = scripts.reduce((a, s) => a + s.length, 0);
const distinct = [...counts.keys()].reduce((a, s) => a + s.length, 0);
const rows = [...counts].map(([script, count]) => {
  const names = [...script.matchAll(/function ([A-Za-z_$][\w$]*)\(/g)].map((m) => m[1]);
  const args = /\(\.\.\.\[(.*?)\]\.filter\(/s.exec(script)?.[1] ?? '';
  return { count, chars: script.length, scriptlet: names.at(-1) ?? '?', args: args.replace(/,`\{\{\d+\}\}`/g, '') };
});
console.log(`${scripts.length} scripts (${total} characters), ${counts.size} distinct (${distinct} characters)`);
for (const r of rows) console.log(`${String(r.count).padStart(2)}x ${String(r.chars).padStart(6)}  ${r.scriptlet.padEnd(30)} ${r.args.slice(0, 170)}`);
if (jsonIndex !== -1) writeFileSync(process.argv[jsonIndex + 1], JSON.stringify({ url, scripts: scripts.length, characters: total, distinct: counts.size, distinctCharacters: distinct, rows }, null, 1));
