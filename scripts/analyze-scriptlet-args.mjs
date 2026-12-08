// Do the engine's scriptlet arguments match what uBlock Origin itself would pass?
//
//   node scripts/analyze-scriptlet-args.mjs [host]        (default host: www.youtube.com)
//
// For every scriptlet rule of the shipped lists that applies to the host, this prints the
// arguments as the rule states them (split the way uBlock Origin documents it) next to the
// arguments that end up in the script the engine generates. A difference means the
// scriptlet runs with something else than the rule's author intended.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { FiltersEngine, parseFilters } from '@ghostery/adblocker';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const baseline = join(root, 'apps', 'desktop', 'baseline');
const host = process.argv[2] ?? 'www.youtube.com';
const manifest = JSON.parse(readFileSync(join(baseline, 'manifest.json'), 'utf8'));
const library = readFileSync(join(root, 'apps', 'desktop', 'assets', 'scriptlets', 'resources.json'), 'utf8');
const config = { enableHtmlFiltering: false, loadPreprocessors: true, loadExtendedSelectors: true, enableMutationObserver: true, guessRequestTypeFromUrl: false };

/**
 * Reference splitter following uBlock Origin's rules: arguments are separated by commas; a
 * comma can be escaped with a backslash; an argument wrapped in quotes ('…', "…" or `…`) is
 * taken verbatim without the quotes. Backslashes other than "\," are part of the argument.
 */
export function referenceArguments(inner) {
  const out = [];
  let i = 0;
  const n = inner.length;
  while (i <= n) {
    while (i < n && inner[i] === ' ') i++;
    const quote = inner[i] === "'" || inner[i] === '"' || inner[i] === '`' ? inner[i] : null;
    if (quote) {
      // Quoted only if the closing quote is followed by a separator or the end.
      let j = i + 1;
      let found = -1;
      while (j < n) {
        if (inner[j] === '\\') j += 2;
        else if (inner[j] === quote) {
          let k = j + 1;
          while (k < n && inner[k] === ' ') k++;
          if (k === n || inner[k] === ',') {
            found = j;
            break;
          }
          j++;
        } else j++;
      }
      if (found !== -1) {
        out.push(inner.slice(i + 1, found).replace(new RegExp(`\\\\${quote}`, 'g'), quote));
        i = inner.indexOf(',', found);
        if (i === -1) break;
        i++;
        continue;
      }
    }
    let j = i;
    let value = '';
    while (j < n && inner[j] !== ',') {
      if (inner[j] === '\\' && inner[j + 1] === ',') {
        value += ',';
        j += 2;
      } else value += inner[j++];
    }
    out.push(value.trim());
    if (j >= n) break;
    i = j + 1;
  }
  return out;
}

/** Arguments as they appear in the generated script: the template-literal array the engine fills in. */
function engineArguments(script) {
  const marker = script.lastIndexOf(')(...[');
  if (marker === -1) return null;
  const body = script.slice(marker + 6, script.lastIndexOf('].filter('));
  // Evaluate the array literal of template strings exactly as the page would.
  const values = Function(`"use strict"; return [${body}];`)();
  return values.filter((a, i) => a !== `{{${i + 1}}}`).map((a) => {
    try {
      return decodeURIComponent(a);
    } catch {
      return a;
    }
  });
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1].endsWith('analyze-scriptlet-args.mjs')) {
  const engine = new FiltersEngine({ config });
  engine.updateResources(library, String(library.length));
  let total = 0;
  let different = 0;
  for (const list of manifest.lists.filter((l) => manifest.enabledLists.includes(l.id))) {
    const text = gunzipSync(readFileSync(join(baseline, 'lists', `${list.id}.txt.gz`))).toString('utf8');
    for (const line of text.split(/\r?\n/)) {
      const at = line.indexOf('##+js(');
      if (at === -1 || line.startsWith('!')) continue;
      const hosts = line.slice(0, at).split(',');
      if (!hosts.some((h) => h === host || h === host.replace(/^www\./, '') || (h.endsWith('.*') && host.includes(h.slice(0, -1))))) continue;
      const inner = line.slice(at + 6, line.lastIndexOf(')'));
      const [name, ...expected] = referenceArguments(inner);
      const filter = parseFilters(line, config).cosmeticFilters[0];
      if (!filter) continue;
      const script = filter.getScript((n) => engine.resources.getScriptlet(n));
      const actual = script ? engineArguments(script) : null;
      total++;
      const same = actual !== null && JSON.stringify(actual) === JSON.stringify(expected.filter((_, i) => i < 10));
      if (!same) {
        different++;
        console.log(`\n[${list.id}] ${line.slice(0, 220)}`);
        console.log(`  scriptlet: ${name}`);
        console.log(`  rule says : ${JSON.stringify(expected)}`);
        console.log(`  page gets : ${JSON.stringify(actual)}`);
      }
    }
  }
  console.log(`\n${host}: ${total} scriptlet rules, ${different} with arguments that differ from the rule`);
}
