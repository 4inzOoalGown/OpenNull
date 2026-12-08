/**
 * Builds the filter baseline that ships with the installer (apps/desktop/baseline):
 * downloads every list of the built-in catalogue once, compiles the engines for the
 * default protection level with the pinned scriptlet library and writes the result
 * together with a manifest of SHA-256 hashes.
 *
 * Run through `npm run baseline` (scripts/baseline.mjs bundles this file first).
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { engineFactory } from '@browser/adblock-engine';
import { FILTER_CATALOG, FilterListManager, bundledLists, FilterStore, compileEngines, createBaseline, createTextFetcher, loadScriptletLibrary, type CompileRequest } from '@browser/filter-manager';
import { DEFAULT_SETTINGS, LEVEL_LISTS } from '@browser/shared';
import { YOUTUBE_MODULE_LIST_ID, moduleRules } from '@browser/youtube-module';

async function main(): Promise<void> {
  const [appDir] = process.argv.slice(2);
  if (!appDir) throw new Error('usage: baseline-tool <apps/desktop directory>');
  const outDir = join(appDir, 'baseline');
  const work = mkdtempSync(join(tmpdir(), 'baseline-'));
  try {
    const store = new FilterStore(work);
    const manager = new FilterListManager(store, createTextFetcher((url, init) => fetch(url, init as RequestInit) as never, 120_000));
    // Lists whose terms do not clearly allow redistribution stay out: the browser downloads them itself.
    const shipped = bundledLists(FILTER_CATALOG);
    const outcome = await manager.updateAll(shipped, { force: true, maxAgeHours: 0 });
    if (outcome.failed.length > 0) {
      const meta = store.readMeta();
      throw new Error(`could not download: ${outcome.failed.map((id) => `${id} (${meta.lists[id]?.error})`).join(', ')}`);
    }
    const library = loadScriptletLibrary(join(appDir, 'assets', 'scriptlets', 'resources.json'));
    // The default lists that may be shipped. When every default list is shipped, a fresh installation adopts these
    // engines without compiling; otherwise it uses them until it has downloaded the rest and compiled its own.
    const request: CompileRequest = {
      lists: shipped.filter((d) => LEVEL_LISTS.standard.includes(d.id)).map((d) => ({ id: d.id, category: d.category })),
      customRules: '',
      builtin: [{ id: YOUTUBE_MODULE_LIST_ID, text: moduleRules({ enabled: DEFAULT_SETTINGS.youtube.module, disabledPatches: DEFAULT_SETTINGS.youtube.disabledPatches }) }],
    };
    const meta = compileEngines(store, request, engineFactory, library);
    rmSync(outDir, { recursive: true, force: true });
    const manifest = createBaseline(store, outDir, shipped, request, engineFactory, library.sha256);
    writeFileSync(
      join(outDir, 'README.txt'),
      [
        'Filter baseline of this browser: a snapshot of third-party filter lists and of the engines compiled from them.',
        'The lists are separate works under their own licences (see manifest.json for source and licence of each list,',
        'and docs/LICENSES.md in the source repository). lists/*.txt.gz are the unmodified list texts as published.',
        '',
      ].join('\n'),
    );
    const bytes = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
    console.log(`baseline written to ${outDir}`);
    console.log(`  lists: ${manifest.lists.length} (${bytes(manifest.lists.reduce((a, l) => a + l.bytes, 0))} uncompressed)`);
    console.log(`  engines: ${Object.entries(manifest.engines).map(([k, e]) => `${k} ${bytes(e.bytes)}`).join(', ')}`);
    console.log(`  rules: ${meta.networkFilters} network, ${meta.cosmeticFilters} cosmetic; compiled in ${meta.compileMs} ms`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
