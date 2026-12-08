// How the shipped filter engine decides on given requests (block / allow / which rule), and which
// generic cosmetic rules apply to given classes and ids.
//   node scripts/run-ts.mjs scripts/match-url.ts <engine-content.bin> <page url> <type>=<url> ... [class=a,b] [id=x]
import { readFileSync } from 'node:fs';
import { ghosteryFactory } from '../packages/adblock-engine/src/index';

const [enginePath, pageUrl, ...requests] = process.argv.slice(2);
const engine = ghosteryFactory.deserialize(new Uint8Array(readFileSync(enginePath)));
const classes: string[] = [];
const ids: string[] = [];
for (const r of requests) {
  const i = r.indexOf('=');
  const type = r.slice(0, i);
  const url = r.slice(i + 1);
  if (type === 'class') classes.push(...url.split(','));
  else if (type === 'id') ids.push(...url.split(','));
  else {
    const m = engine.match({ url, type: type as never, sourceUrl: pageUrl, method: 'GET' });
    console.log(`${m.action.padEnd(9)} ${type.padEnd(10)} ${url}  ${m.action !== 'allow' || m.exception ? `<- ${m.describe()}` : ''}`);
  }
}
if (classes.length || ids.length) {
  const css = engine.getDomCosmetics(pageUrl, { classes, ids, hrefs: [] });
  console.log(`generic cosmetic CSS for classes ${classes.join(' ')} ids ${ids.join(' ')}: ${css ? css.slice(0, 400) : '(none)'}`);
}
