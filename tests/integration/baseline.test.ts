import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseAst } from 'rolldown/parseAst';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { engineFactory, type EngineFactory } from '@browser/adblock-engine';
import {
  BaselineIntegrityError, FILTER_CATALOG, FilterListManager, FilterStore, SCRIPTLET_PIN, bundledLists, ScriptletIntegrityError, compileEngines, computeEngineKey, createBaseline, hasCompiledEngines, loadBaseline,
  loadScriptletLibrary, readBaselineEngine, runUpdateCycle, seedStoreFromBaseline, sha256, type CompileRequest, type FetchText, type FilterListDefinition,
} from '@browser/filter-manager';
import { CompactBlocklist } from '@browser/security-engine';

const LIBRARY_PATH = join(process.cwd(), 'apps', 'desktop', 'assets', 'scriptlets', 'resources.json');
const PAGE = 'https://news.example/article';

const DEFS: FilterListDefinition[] = [
  { id: 'easylist', name: 'Ads', category: 'ads', url: 'https://lists.test/ads.txt', homepage: '', license: 'GPL-3.0' },
  { id: 'easyprivacy', name: 'Privacy', category: 'privacy', url: 'https://lists.test/privacy.txt', homepage: '', license: 'GPL-3.0' },
  { id: 'phishing', name: 'Security', category: 'security', url: 'https://lists.test/security.txt', homepage: '', license: 'MIT' },
  { id: 'easylist-cookie', name: 'Extra', category: 'annoyances', url: 'https://lists.test/extra.txt', homepage: '', license: 'CC BY 3.0' },
];
const REQUEST: CompileRequest = { lists: DEFS.slice(0, 3).map((d) => ({ id: d.id, category: d.category })), customRules: '' };

let root: string;
let served: Record<string, string>;
let failing: Set<string>;
const fetchText: FetchText = async (url) => {
  if (failing.has(url)) throw new Error('network down');
  const text = served[url];
  if (text === undefined) throw new Error('HTTP 404');
  return { notModified: false, text, etag: null };
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'browser-baseline-'));
  failing = new Set();
  served = {
    'https://lists.test/ads.txt': '! Version: 1\n||ads.example^\nnews.example##.ad\n',
    'https://lists.test/privacy.txt': '||tracker.example^\n',
    'https://lists.test/security.txt': '||malware.example^$all\n||evil.example/payload.exe^$all\n',
    'https://lists.test/extra.txt': '||cookie-banner.example^\n',
  };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A store as the build machine has it: lists downloaded, engines compiled. */
async function buildBaseline(library: { text: string; sha256: string } | null = null): Promise<{ dir: string; manifestPath: string }> {
  const buildStore = new FilterStore(join(root, 'build-store'));
  await new FilterListManager(buildStore, fetchText).updateAll(DEFS, { force: true, maxAgeHours: 24 });
  compileEngines(buildStore, REQUEST, engineFactory, library);
  const dir = join(root, 'baseline');
  createBaseline(buildStore, dir, DEFS, REQUEST, engineFactory, library?.sha256 ?? null);
  return { dir, manifestPath: join(dir, 'manifest.json') };
}

describe('scriptlet library', () => {
  it('ships a library that matches the pinned hash', () => {
    const library = loadScriptletLibrary(LIBRARY_PATH);
    expect(library.sha256).toBe(SCRIPTLET_PIN.sha256);
    const parsed = JSON.parse(library.text) as { scriptlets: { name: string; requiresTrust: boolean }[] };
    expect(parsed.scriptlets.length).toBe(SCRIPTLET_PIN.scriptlets);
    expect(parsed.scriptlets.some((s) => s.name === 'json-prune.js')).toBe(true);
    expect(parsed.scriptlets.filter((s) => s.requiresTrust).length).toBeGreaterThan(20);
  });

  it('refuses a library that was changed in any way', () => {
    const tampered = join(root, 'resources.json');
    writeFileSync(tampered, readFileSync(LIBRARY_PATH, 'utf8').replace('function', 'function /* injected */'));
    expect(() => loadScriptletLibrary(tampered)).toThrow(ScriptletIntegrityError);
    writeFileSync(tampered, '{"scriptlets":"nope"}');
    expect(() => loadScriptletLibrary(tampered, sha256('{"scriptlets":"nope"}'))).toThrow(ScriptletIntegrityError);
    expect(() => loadScriptletLibrary(join(root, 'missing.json'))).toThrow();
  });

  it('resolves every scriptlet the engine is asked for from the pinned library', () => {
    const library = loadScriptletLibrary(LIBRARY_PATH);
    const { engine } = engineFactory.compile({
      lists: [{ id: 'a', text: 'news.example##+js(set-constant, adsEnabled, false)\nnews.example##+js(json-prune, adPlacements)\nnews.example##+js(nano-stb, [native code], 17000, 0.001)', trusted: true }],
      resources: library.text,
    });
    const { scripts } = engine.getInitialCosmetics(PAGE, { styles: false, scriptlets: true });
    expect(scripts).toHaveLength(3);
    // Syntax check only – the scripts are parsed, never run.
    for (const script of scripts) expect(() => parseAst(script, { sourceType: 'script' })).not.toThrow();
  });
});

describe('redundant scriptlets', () => {
  const library = loadScriptletLibrary(LIBRARY_PATH);

  it('injects a scriptlet that several lists contain with the same arguments only once (PERF-001)', () => {
    const { engine } = engineFactory.compile({
      lists: [
        { id: 'module', text: ['news.example##+js(set-constant, adsEnabled, false)', 'news.example##+js(json-prune, adPlacements)'].join('\n'), trusted: true },
        { id: 'list-a', text: ['example##+js(set-constant, adsEnabled, false)', 'news.example##+js(json-prune, adPlacements)'].join('\n'), trusted: true },
        { id: 'list-b', text: ['news.example,other.example##+js(set-constant, adsEnabled, false)', 'news.example##+js(set-constant, adsEnabled, true)'].join('\n'), trusted: true },
      ],
      resources: library.text,
    });
    const { scripts } = engine.getInitialCosmetics(PAGE, { styles: false, scriptlets: true });
    // Three distinct scriptlet calls; different arguments stay separate.
    expect(scripts).toHaveLength(3);
    expect(new Set(scripts).size).toBe(3);
    expect(scripts.filter((s) => s.includes('`adsEnabled`') && s.includes('`false`'))).toHaveLength(1);
    expect(scripts.filter((s) => s.includes('`adsEnabled`') && s.includes('`true`'))).toHaveLength(1);
  });
});

describe('trust levels for scriptlets', () => {
  const library = loadScriptletLibrary(LIBRARY_PATH);
  const RULES = [
    'news.example##+js(trusted-replace-node-text, script, foo, bar)',
    'news.example##+js(trusted-set-cookie, a, b)',
    'news.example##+js(trusted-rpnt, script, foo, bar)',
    // Requires trust although the name does not say so.
    'news.example##+js(prevent-clipboard-write)',
    'news.example##+js(set-constant, adsEnabled, false)',
    'news.example##.banner',
  ].join('\n');

  it('keeps privileged scriptlets of built-in lists', () => {
    const { engine, perList } = engineFactory.compile({ lists: [{ id: 'builtin', text: RULES, trusted: true }], resources: library.text });
    expect(perList.builtin!.rejected).toBe(0);
    // Five scriptlet rules, but "trusted-rpnt" is an alias of "trusted-replace-node-text" with the same
    // arguments – the identical script is injected once (PERF-001).
    expect(engine.getInitialCosmetics(PAGE, { styles: false, scriptlets: true }).scripts).toHaveLength(4);
  });

  it('drops them from lists the user added and from the user\'s own rules, keeps the rest', () => {
    const { engine, perList } = engineFactory.compile({ lists: [{ id: 'custom', text: RULES, trusted: false }], resources: library.text });
    expect(perList.custom!.rejected).toBe(4);
    const cosmetics = engine.getInitialCosmetics(PAGE, { styles: true, scriptlets: true });
    expect(cosmetics.scripts).toHaveLength(1);
    expect(cosmetics.scripts[0]).toContain('adsEnabled');
    expect(cosmetics.styles).toContain('.banner');
  });

  it('never executes raw JavaScript rules of other filter syntaxes', () => {
    const text = ['news.example#%#window.pwned = true;', 'news.example#%#//scriptlet("trusted-set-cookie", "a", "b")', 'news.example#$#body { background: url(https://evil.example/) }', 'news.example##+js(does-not-exist, 1)'].join('\n');
    const { engine } = engineFactory.compile({ lists: [{ id: 'custom', text, trusted: false }], resources: library.text });
    const cosmetics = engine.getInitialCosmetics(PAGE, { styles: true, scriptlets: true });
    expect(cosmetics.scripts.join('\n')).not.toContain('pwned');
    expect(cosmetics.scripts).toHaveLength(0);
  });

  it('applies the rule through the whole compile step (custom category and user rules)', async () => {
    const store = new FilterStore(join(root, 'store'));
    served['https://lists.test/custom.txt'] = RULES;
    const manager = new FilterListManager(store, fetchText);
    await manager.updateAll([...DEFS.slice(0, 1), { id: 'custom-abc', url: 'https://lists.test/custom.txt' }], { force: true, maxAgeHours: 24 });
    const request: CompileRequest = { lists: [{ id: 'easylist', category: 'ads' }, { id: 'custom-abc', category: 'custom' }], customRules: 'news.example##+js(trusted-set-cookie, x, y)\n||mine.example^' };
    const meta = compileEngines(store, request, engineFactory, library);
    expect(store.readMeta().lists['custom-abc']!.rejected).toBe(4);
    expect(meta.customRulesRejected).toBe(1);
    expect(meta.customRuleCount).toBe(1);
    const content = engineFactory.deserialize(store.readEngine('content')!);
    expect(content.getInitialCosmetics(PAGE, { styles: false, scriptlets: true }).scripts).toHaveLength(1);
  });

  it('tells the user which of their rules will not be used', () => {
    const errors = engineFactory.validateRules('news.example##+js(trusted-set-cookie, a, b)\nnews.example##+js(set-constant, a, 1)\n||ok.example^', library.text);
    expect(errors).toEqual([{ line: 1, text: 'news.example##+js(trusted-set-cookie, a, b)', reason: 'requires-trust' }]);
  });
});

describe('filter baseline', () => {
  it('protects a brand-new profile without any download', async () => {
    const { dir, manifestPath } = await buildBaseline();
    const baseline = loadBaseline(manifestPath, dir)!;
    expect(baseline.manifest.lists.map((l) => l.id)).toEqual(DEFS.map((d) => d.id));
    const content = engineFactory.deserialize(readBaselineEngine(baseline, 'content'));
    expect(content.match({ url: 'https://ads.example/x.js', type: 'script', sourceUrl: PAGE }).action).toBe('block');
    const blocklist = CompactBlocklist.deserialize(readBaselineEngine(baseline, 'blocklist'));
    expect(blocklist.match('https://evil.example/payload.exe')).toBe(true);
    expect(loadBaseline(join(root, 'nothing.json'), dir)).toBeNull();
  });

  it('detects modified engines, lists and manifests', async () => {
    const { dir, manifestPath } = await buildBaseline();
    const baseline = loadBaseline(manifestPath, dir)!;
    const engineFile = join(dir, 'engine-content.bin');
    const bytes = readFileSync(engineFile);
    bytes[bytes.length - 1]! ^= 0xff;
    writeFileSync(engineFile, bytes);
    expect(() => readBaselineEngine(baseline, 'content')).toThrow(BaselineIntegrityError);
    expect(() => readBaselineEngine(baseline, 'tracker')).not.toThrow();

    // A list swapped for a different (even valid) one is refused, nothing is written to the profile.
    const other = await buildBaselineIn('other', { 'https://lists.test/ads.txt': '||completely-different.example^\n' });
    writeFileSync(join(dir, 'lists', 'easylist.txt.gz'), readFileSync(join(other, 'lists', 'easylist.txt.gz')));
    const store = new FilterStore(join(root, 'profile'));
    await expect(seedStoreFromBaseline(store, baseline, { onlyMissing: true, request: REQUEST, factory: engineFactory, scriptletsSha256: null })).rejects.toThrow(BaselineIntegrityError);
    expect(store.hasList('easylist')).toBe(false);

    for (const broken of ['{"format":99}', '{"format":1,"createdAt":1,"engine":{}}', JSON.stringify({ ...baseline.manifest, lists: [{ id: '../evil', sha256: 'x' }] })]) {
      writeFileSync(manifestPath, broken);
      expect(() => loadBaseline(manifestPath, dir)).toThrow(BaselineIntegrityError);
    }
  });

  async function buildBaselineIn(name: string, overrides: Record<string, string>): Promise<string> {
    const previous = served;
    served = { ...served, ...overrides };
    const buildStore = new FilterStore(join(root, `${name}-store`));
    await new FilterListManager(buildStore, fetchText).updateAll(DEFS, { force: true, maxAgeHours: 24 });
    compileEngines(buildStore, REQUEST, engineFactory, null);
    const dir = join(root, name);
    createBaseline(buildStore, dir, DEFS, REQUEST, engineFactory, null);
    served = previous;
    return dir;
  }

  it('seeds the profile so that no compilation is needed and updates stay incremental', async () => {
    const { dir, manifestPath } = await buildBaseline();
    const baseline = loadBaseline(manifestPath, dir)!;
    const store = new FilterStore(join(root, 'profile'));
    const result = await seedStoreFromBaseline(store, baseline, { onlyMissing: true, request: REQUEST, factory: engineFactory, scriptletsSha256: null });
    expect(result.seeded).toEqual(DEFS.map((d) => d.id));
    expect(result.enginesAdopted).toBe(true);
    expect(hasCompiledEngines(store, computeEngineKey(store, REQUEST, engineFactory, null))).toBe(true);
    const entry = store.readMeta().lists.easylist!;
    expect(entry).toMatchObject({ version: '1', rules: 2, lastChecked: null, lastUpdated: baseline.manifest.createdAt });
    // Second start: nothing to do.
    const again = await seedStoreFromBaseline(store, baseline, { onlyMissing: true, request: REQUEST, factory: engineFactory, scriptletsSha256: null });
    expect(again).toEqual({ seeded: [], enginesAdopted: false });
  });

  it('does not adopt baseline engines for a different configuration', async () => {
    const { dir, manifestPath } = await buildBaseline();
    const baseline = loadBaseline(manifestPath, dir)!;
    const store = new FilterStore(join(root, 'profile'));
    const request = { ...REQUEST, customRules: '||mine.example^' };
    const result = await seedStoreFromBaseline(store, baseline, { onlyMissing: true, request, factory: engineFactory, scriptletsSha256: null });
    expect(result.enginesAdopted).toBe(false);
    expect(store.hasEngine('content')).toBe(false);
  });

  it('keeps lists the profile already has and can reset them to the shipped state', async () => {
    const { dir, manifestPath } = await buildBaseline();
    const baseline = loadBaseline(manifestPath, dir)!;
    const store = new FilterStore(join(root, 'profile'));
    const manager = new FilterListManager(store, fetchText);
    served['https://lists.test/ads.txt'] = '! Version: 7\n||ads.example^\n||newer.example^\n';
    await manager.updateList(DEFS[0]!);
    const seeded = await seedStoreFromBaseline(store, baseline, { onlyMissing: true, request: REQUEST, factory: engineFactory, scriptletsSha256: null });
    expect(seeded.seeded).not.toContain('easylist');
    expect(store.readList('easylist')).toContain('newer.example');

    const reset = await seedStoreFromBaseline(store, baseline, { onlyMissing: false, request: REQUEST, factory: engineFactory, scriptletsSha256: null });
    expect(reset.seeded).toEqual(['easylist']);
    expect(store.readList('easylist')).not.toContain('newer.example');
    // The replaced version is still there for "restore previous".
    expect(manager.restorePrevious('easylist')).toBe(true);
    expect(store.readList('easylist')).toContain('newer.example');
  });
});

describe('update cycle with rollback', () => {
  const cycle = (store: FilterStore, manager: FilterListManager, compile: (r: CompileRequest) => Promise<void>, factory: EngineFactory = engineFactory) =>
    runUpdateCycle({ store, manager, defs: DEFS.slice(0, 3), request: REQUEST, factory, scriptletsSha256: null, compile, download: true, force: true, maxAgeHours: 24 });

  it('compiles after a download and does nothing when nothing changed', async () => {
    const store = new FilterStore(join(root, 'profile'));
    const manager = new FilterListManager(store, fetchText);
    let compiles = 0;
    const compile = async (r: CompileRequest) => {
      compiles += 1;
      compileEngines(store, r, engineFactory, null);
    };
    expect(await cycle(store, manager, compile)).toMatchObject({ updated: ['easylist', 'easyprivacy', 'phishing'], failed: [], compiled: true, rolledBack: [], error: null });
    expect(await cycle(store, manager, compile)).toMatchObject({ updated: [], compiled: false, error: null });
    expect(compiles).toBe(1);
  });

  it('goes back to the previous lists when the new ones cannot be compiled', async () => {
    const store = new FilterStore(join(root, 'profile'));
    const manager = new FilterListManager(store, fetchText);
    await cycle(store, manager, async (r) => void compileEngines(store, r, engineFactory, null));
    const goodKey = computeEngineKey(store, REQUEST, engineFactory, null);

    served['https://lists.test/ads.txt'] = '! Version: 2\n||ads.example^\n||poison.example^\n';
    const result = await cycle(store, manager, async () => {
      throw new Error('compiler crashed');
    });
    expect(result).toMatchObject({ updated: ['easylist'], compiled: false, rolledBack: ['easylist'] });
    expect(result.error).toContain('compiler crashed');
    expect(store.readList('easylist')).not.toContain('poison.example');
    // The engines on disk are exactly the ones for the restored lists: the next start needs no compilation.
    expect(computeEngineKey(store, REQUEST, engineFactory, null)).toBe(goodKey);
    expect(hasCompiledEngines(store, goodKey)).toBe(true);
    const content = engineFactory.deserialize(store.readEngine('content')!);
    expect(content.match({ url: 'https://ads.example/x.js', type: 'script', sourceUrl: PAGE }).action).toBe('block');
  });

  it('reports failed downloads and keeps working copies', async () => {
    const store = new FilterStore(join(root, 'profile'));
    const manager = new FilterListManager(store, fetchText);
    await cycle(store, manager, async (r) => void compileEngines(store, r, engineFactory, null));
    failing.add('https://lists.test/privacy.txt');
    served['https://lists.test/security.txt'] = '<html>captive portal</html>';
    const result = await cycle(store, manager, async (r) => void compileEngines(store, r, engineFactory, null));
    expect(result.failed.sort()).toEqual(['easyprivacy', 'phishing']);
    expect(result.error).toContain('update failed');
    expect(store.readList('phishing')).toContain('malware.example');
  });

  it('refuses an engine that suddenly lost most of its rules and leaves the old files untouched', async () => {
    const store = new FilterStore(join(root, 'profile'));
    mkdirSync(join(root, 'profile'), { recursive: true });
    const many = Array.from({ length: 6000 }, (_, i) => `||ad${i}.example^`).join('\n');
    served['https://lists.test/ads.txt'] = many;
    const manager = new FilterListManager(store, fetchText);
    await cycle(store, manager, async (r) => void compileEngines(store, r, engineFactory, null));
    const before = sha256(store.readEngine('content')!);
    // Written directly: the per-list check would already refuse a list that shrank this much.
    store.writeList('easylist', '||only-one.example^\n');
    const meta = store.readMeta();
    meta.lists.easylist!.sha256 = sha256('||only-one.example^\n');
    store.writeMeta(meta);
    expect(() => compileEngines(store, REQUEST, engineFactory, null)).toThrow(/shrank/);
    expect(sha256(store.readEngine('content')!)).toBe(before);
  });
});

describe('lists that are not shipped', () => {
  it('leaves only lists with unclear redistribution terms out of the baseline', () => {
    const shipped = bundledLists(FILTER_CATALOG).map((d) => d.id);
    expect(shipped).not.toContain('peter-lowe');
    expect(FILTER_CATALOG.filter((d) => !shipped.includes(d.id)).map((d) => d.id)).toEqual(['peter-lowe']);
  });

  it('seeds the shipped lists and leaves the missing one to the download, without adopting engines', async () => {
    const shippedDefs = DEFS.filter((d) => d.id !== 'easyprivacy');
    const shippedRequest: CompileRequest = { lists: REQUEST.lists.filter((l) => l.id !== 'easyprivacy'), customRules: '' };
    const buildStore = new FilterStore(join(root, 'partial-build'));
    await new FilterListManager(buildStore, fetchText).updateAll(shippedDefs, { force: true, maxAgeHours: 24 });
    compileEngines(buildStore, shippedRequest, engineFactory, null);
    const dir = join(root, 'partial');
    createBaseline(buildStore, dir, shippedDefs, shippedRequest, engineFactory, null);
    const baseline = loadBaseline(join(dir, 'manifest.json'), dir)!;
    expect(baseline.manifest.lists.map((l) => l.id)).not.toContain('easyprivacy');

    const store = new FilterStore(join(root, 'profile'));
    const result = await seedStoreFromBaseline(store, baseline, { onlyMissing: true, request: REQUEST, factory: engineFactory, scriptletsSha256: null });
    expect(result.seeded).toEqual(shippedDefs.map((d) => d.id));
    // The profile asks for easyprivacy too, so the shipped engines do not describe it: compile after the download.
    expect(result.enginesAdopted).toBe(false);
    expect(store.hasList('easyprivacy')).toBe(false);
  });
});
