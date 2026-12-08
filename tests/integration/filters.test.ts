import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { engineFactory } from '@browser/adblock-engine';
import { FILTER_CATALOG, FilterListManager, FilterStore, MAX_LIST_BYTES, compileEngines, computeEngineKey, createTextFetcher, fullCatalog, hasCompiledEngines, validateListText, type FetchText } from '@browser/filter-manager';
import { CompactBlocklist } from '@browser/security-engine';
import { LEVEL_LISTS } from '@browser/shared';

const PAGE = 'https://news.example/article';
const RULES = [
  '! Title: test',
  '||ads.example^$third-party',
  '@@||ads.example/allowed.js',
  '||doc.example^$document',
  '||plain.example^',
  '||pixel.example/p.gif$image',
  '||red.example/lib.js$script,redirect=noopjs',
  '$removeparam=trk',
  '||csp.example^$csp=script-src \'none\'',
  'news.example##.ad-banner',
  '##.generic-ad',
  'other.example#@#.generic-ad',
].join('\n');

describe('filter engine adapter', () => {
  const { engine, counts, perList } = engineFactory.compile({ lists: [{ id: 'a', text: RULES }] });
  const match = (url: string, type = 'script', sourceUrl = PAGE) => engine.match({ url, type, sourceUrl });

  it('counts parsed filters per list', () => {
    expect(counts.networkFilters).toBeGreaterThanOrEqual(7);
    expect(counts.cosmeticFilters).toBe(3);
    expect(perList.a!.unsupported).toBe(0);
  });
  it('blocks third-party requests and respects exceptions', () => {
    expect(match('https://ads.example/a.js').action).toBe('block');
    expect(match('https://ads.example/a.js', 'script', 'https://ads.example/').action).toBe('allow');
    const allowed = match('https://ads.example/allowed.js');
    expect([allowed.action, allowed.exception]).toEqual(['allow', true]);
    expect(match('https://harmless.example/app.js').action).toBe('allow');
  });
  it('honours resource types', () => {
    expect(match('https://pixel.example/p.gif', 'image').action).toBe('block');
    expect(match('https://pixel.example/p.gif', 'script').action).toBe('allow');
  });
  it('distinguishes explicit document rules from plain rules', () => {
    const doc = match('https://doc.example/', 'mainFrame', 'https://doc.example/');
    expect([doc.action, doc.explicitDocument()]).toEqual(['block', true]);
    const plain = match('https://plain.example/', 'mainFrame', 'https://plain.example/');
    expect(plain.explicitDocument()).toBe(false);
  });
  it('produces redirect resources and parameter rewrites', () => {
    const redirect = match('https://red.example/lib.js');
    expect(redirect.action).toBe('redirect');
    expect(redirect.targetUrl).toMatch(/^data:/);
    const rewrite = match('https://shop.example/p?id=1&trk=abc', 'mainFrame', 'https://shop.example/p?id=1&trk=abc');
    expect([rewrite.action, rewrite.targetUrl]).toEqual(['rewrite', 'https://shop.example/p?id=1']);
  });
  it('returns CSP directives and describes the deciding rule', () => {
    expect(engine.getCspDirectives({ url: 'https://csp.example/', type: 'mainFrame', sourceUrl: 'https://csp.example/' })).toContain("script-src 'none'");
    expect(match('https://ads.example/a.js').describe()).toContain('ads.example');
  });
  it('serves cosmetic filters per site, from the DOM and with exceptions', () => {
    expect(engine.getInitialCosmetics(PAGE, { styles: true, scriptlets: false }).styles).toContain('.ad-banner');
    expect(engine.getInitialCosmetics('https://unrelated.example/', { styles: true, scriptlets: false }).styles).not.toContain('.ad-banner');
    expect(engine.getInitialCosmetics(PAGE, { styles: false, scriptlets: true }).styles).toBe('');
    expect(engine.getDomCosmetics(PAGE, { classes: ['generic-ad'], ids: [], hrefs: [] })).toContain('.generic-ad');
    expect(engine.getDomCosmetics('https://other.example/', { classes: ['generic-ad'], ids: [], hrefs: [] })).not.toContain('.generic-ad');
    expect(engine.getDomCosmetics(PAGE, { classes: ['something-else'], ids: [], hrefs: [] })).toBe('');
    expect(engine.getInitialCosmetics('not a url', { styles: true, scriptlets: true }).active).toBe(false);
  });
  it('survives serialization', () => {
    const copy = engineFactory.deserialize(engine.serialize());
    expect(copy.match({ url: 'https://ads.example/a.js', type: 'script', sourceUrl: PAGE }).action).toBe('block');
    expect(copy.getInitialCosmetics(PAGE, { styles: true, scriptlets: false }).styles).toContain('.ad-banner');
  });
  it('rejects garbage instead of loading it as an engine', () => {
    expect(() => engineFactory.deserialize(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).toThrow();
  });
  it('validates user rules line by line', () => {
    const errors = engineFactory.validateRules(['||ok.example^', '! comment', '', 'site.example##.x', '||bad.example^$notanoption', 'x'.repeat(5000)].join('\n'));
    expect(errors.map((e) => [e.line, e.reason])).toEqual([[5, 'unsupported-option'], [6, 'too-long']]);
  });
  it('keeps scriptlet arguments with a literal percent sign usable', () => {
    const resources = JSON.stringify({ redirects: [], scriptlets: [{ name: 'probe.js', aliases: [], body: 'function probe(a) { globalThis.__probe = a; }', dependencies: [], executionWorld: 'MAIN', requiresTrust: false }] });
    const { engine: withScriptlet } = engineFactory.compile({ lists: [{ id: 'a', text: 'news.example##+js(probe, /100%[a-z]/)' }], resources });
    const scripts = withScriptlet.getInitialCosmetics(PAGE, { styles: false, scriptlets: true }).scripts;
    expect(scripts).toHaveLength(1);
    // eslint-disable-next-line no-new-func -- executes a scriptlet generated from the test's own resource
    new Function(scripts[0]!)();
    expect((globalThis as Record<string, unknown>).__probe).toBe('/100%[a-z]/');
  });
  it('network-only engines carry no cosmetic rules', () => {
    const net = engineFactory.compile({ lists: [{ id: 'a', text: RULES }], networkOnly: true });
    expect(net.counts.cosmeticFilters).toBe(0);
    expect(net.engine.match({ url: 'https://ads.example/a.js', type: 'script', sourceUrl: PAGE }).action).toBe('block');
  });
});

describe('list validation', () => {
  it('accepts a normal list and extracts its version', () => {
    expect(validateListText('[Adblock Plus 2.0]\n! Version: 202601011200\n||a.example^\n##.ad\n', null)).toEqual({ ok: true, version: '202601011200', lines: 2 });
  });
  it('rejects manipulated or broken downloads', () => {
    const cases: [string, string][] = [
      ['', 'empty'],
      ['<!DOCTYPE html><html><body>Sign in to the Wi-Fi</body></html>', 'HTML'],
      ['  <html>captive</html>', 'HTML'],
      ['||a.example^\n\u0000\u0001binary', 'binary'],
      ['! only\n! comments\n', 'no filter rules'],
      [`||a.example^\n${'x'.repeat(300_000)}\n`, 'line exceeds'],
    ];
    for (const [text, reason] of cases) {
      const result = validateListText(text, null);
      expect(result.ok, reason).toBe(false);
      if (!result.ok) expect(result.reason).toContain(reason);
    }
  });
  it('accepts the very long rules real lists contain (regression: AdGuard Base was rejected)', () => {
    // Two rules of the AdGuard Base filter carry domain lists of about 23,000 characters.
    const domains = Array.from({ length: 1500 }, (_, i) => `forum-number-${i}.example`).join('|');
    const rule = `||html-load.example^$script,domain=${domains}`;
    expect(rule.length).toBeGreaterThan(23_000);
    expect(validateListText(`! Title: long\n${rule}\n||b.example^\n`, null)).toEqual({ ok: true, version: null, lines: 2 });
    const { counts } = engineFactory.compile({ lists: [{ id: 'long', text: rule }] });
    expect(counts.networkFilters).toBe(1);
  });
  it('refuses a list that suddenly lost most of its rules', () => {
    const small = Array.from({ length: 100 }, (_, i) => `||h${i}.example^`).join('\n');
    const result = validateListText(small, 50_000);
    expect(result.ok).toBe(false);
    expect(validateListText(small, 150).ok).toBe(true);
  });
  it('enforces the size limit', () => {
    expect(MAX_LIST_BYTES).toBeLessThanOrEqual(64 * 1024 * 1024);
    const result = validateListText('||a.example^\n'.repeat(Math.ceil(MAX_LIST_BYTES / 13) + 10), null);
    expect(result.ok).toBe(false);
  });
});

describe('catalogue', () => {
  it('uses HTTPS everywhere, has unique ids and a licence for each list', () => {
    const ids = new Set<string>();
    for (const list of FILTER_CATALOG) {
      expect(list.url.startsWith('https://'), list.id).toBe(true);
      expect(ids.has(list.id), list.id).toBe(false);
      ids.add(list.id);
      expect(list.license.length).toBeGreaterThan(2);
    }
    for (const level of Object.values(LEVEL_LISTS)) for (const id of level) expect(ids.has(id), id).toBe(true);
    expect(fullCatalog([{ id: 'custom-1', name: 'Mine', url: 'https://x.example/l.txt' }]).at(-1)).toMatchObject({ id: 'custom-1', category: 'custom', custom: true });
  });
});

describe('list manager and compilation', () => {
  let dir: string;
  let store: FilterStore;
  let served: Record<string, string>;
  let failing: Set<string>;
  const fetchText: FetchText = async (url, { etag }) => {
    if (failing.has(url)) throw new Error('network down');
    const text = served[url];
    if (text === undefined) throw new Error('HTTP 404');
    if (etag === `"${text.length}"`) return { notModified: true };
    return { notModified: false, text, etag: `"${text.length}"` };
  };
  const ADS = { id: 'easylist', url: 'https://lists.test/ads.txt' };
  const PRIV = { id: 'easyprivacy', url: 'https://lists.test/privacy.txt' };
  const SEC = { id: 'phishing', url: 'https://lists.test/security.txt' };
  const request = { lists: [{ id: 'easylist', category: 'ads' as const }, { id: 'easyprivacy', category: 'privacy' as const }, { id: 'phishing', category: 'security' as const }], customRules: '||mine.example^' };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'browser-filters-'));
    store = new FilterStore(dir);
    failing = new Set();
    served = {
      [ADS.url]: '! Version: 1\n||ads.example^\n',
      [PRIV.url]: '||tracker.example^\n',
      [SEC.url]: '||malware.example^\n',
    };
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('downloads, records metadata and skips unchanged lists', async () => {
    const manager = new FilterListManager(store, fetchText);
    expect(await manager.updateAll([ADS, PRIV, SEC], { force: false, maxAgeHours: 24 })).toEqual({ updated: ['easylist', 'easyprivacy', 'phishing'], failed: [] });
    const meta = store.readMeta().lists.easylist!;
    expect(meta).toMatchObject({ version: '1', rules: 1, error: null });
    expect(meta.sha256).toHaveLength(64);
    expect(await manager.updateAll([ADS, PRIV, SEC], { force: false, maxAgeHours: 24 })).toEqual({ updated: [], failed: [] });
    expect(await manager.updateAll([ADS, PRIV, SEC], { force: true, maxAgeHours: 24 })).toEqual({ updated: [], failed: [] });
  });

  it('keeps the working copy when a download fails or is manipulated, and can roll back', async () => {
    const manager = new FilterListManager(store, fetchText);
    await manager.updateList(ADS);
    served[ADS.url] = '<html>hijacked</html>';
    expect(await manager.updateList(ADS)).toBe('failed');
    expect(store.readList('easylist')).toContain('||ads.example^');
    expect(store.readMeta().lists.easylist!.error).toContain('HTML');
    failing.add(ADS.url);
    expect(await manager.updateList(ADS)).toBe('failed');
    expect(store.readList('easylist')).toContain('||ads.example^');
    failing.clear();
    served[ADS.url] = '! Version: 2\n||ads.example^\n||more.example^\n';
    expect(await manager.updateList(ADS)).toBe('updated');
    expect(store.hasPrevious('easylist')).toBe(true);
    expect(manager.restorePrevious('easylist')).toBe(true);
    expect(store.readList('easylist')).not.toContain('more.example');
    expect(store.readMeta().lists.easylist!.version).toBe('1');
    expect(manager.restorePrevious('phishing')).toBe(false);
  });

  it('rejects path tricks in list ids', () => {
    expect(() => store.readList('../../etc/passwd')).not.toThrow();
    expect(store.readList('../../etc/passwd')).toBeNull();
    expect(() => store.writeList('..\\evil', 'x')).toThrow();
  });

  it('compiles the engines, caches them by content key and labels trackers', async () => {
    const manager = new FilterListManager(store, fetchText);
    await manager.updateAll([ADS, PRIV, SEC], { force: true, maxAgeHours: 24 });
    const key = computeEngineKey(store, request, engineFactory, null);
    expect(hasCompiledEngines(store, key)).toBe(false);
    const meta = compileEngines(store, request, engineFactory, null);
    expect(meta.key).toBe(key);
    expect(meta.customRuleCount).toBe(1);
    expect(hasCompiledEngines(store, key)).toBe(true);
    const content = engineFactory.deserialize(store.readEngine('content')!);
    const tracker = engineFactory.deserialize(store.readEngine('tracker')!);
    // Plain host rules of security lists live in the compact blocklist, not in a filter engine.
    const blocklist = CompactBlocklist.deserialize(store.readEngine('blocklist')!);
    const probe = (e: typeof content, host: string) => e.match({ url: `https://${host}/x.js`, type: 'script', sourceUrl: PAGE }).action;
    expect([probe(content, 'ads.example'), probe(content, 'tracker.example'), probe(content, 'mine.example'), probe(content, 'malware.example')]).toEqual(['block', 'block', 'block', 'allow']);
    expect([probe(tracker, 'tracker.example'), probe(tracker, 'ads.example')]).toEqual(['block', 'allow']);
    expect([blocklist.match('https://malware.example/x.js'), blocklist.match('https://ads.example/x.js')]).toEqual([true, false]);
    expect(store.readMeta().lists.phishing!.networkFilters).toBe(1);
    expect(store.readMeta().lists.easylist!.networkFilters).toBe(1);
    // Any change to an input changes the key, so stale engines are never reused.
    expect(computeEngineKey(store, { ...request, customRules: '' }, engineFactory, null)).not.toBe(key);
    expect(computeEngineKey(store, request, engineFactory, 'other-library')).not.toBe(key);
    served[ADS.url] += '||another.example^\n';
    await manager.updateList(ADS);
    expect(hasCompiledEngines(store, computeEngineKey(store, request, engineFactory, null))).toBe(false);
  });

  it('imports local list text only when it is valid', () => {
    const manager = new FilterListManager(store, fetchText);
    manager.importText('custom-abc', '||imported.example^\n');
    expect(store.readList('custom-abc')).toContain('imported.example');
    expect(() => manager.importText('custom-bad', '<html></html>')).toThrow();
  });
});

describe('download helper', () => {
  const response = (body: string, init: { status?: number; headers?: Record<string, string> } = {}) => {
    const bytes = new TextEncoder().encode(body);
    let sent = false;
    return {
      status: init.status ?? 200,
      ok: (init.status ?? 200) < 400,
      headers: { get: (n: string) => init.headers?.[n.toLowerCase()] ?? null },
      body: { getReader: () => ({ read: async () => (sent ? { done: true } : ((sent = true), { done: false, value: bytes })), cancel: async () => undefined }) },
    };
  };
  it('only talks HTTPS', async () => {
    const fetcher = createTextFetcher(async () => response('x'));
    await expect(fetcher('http://lists.example/a.txt', { etag: null, maxBytes: 100 })).rejects.toThrow('HTTPS');
  });
  it('enforces the size limit while streaming and via content-length', async () => {
    await expect(createTextFetcher(async () => response('x'.repeat(500)))('https://l.example/a', { etag: null, maxBytes: 100 })).rejects.toThrow('larger');
    await expect(createTextFetcher(async () => response('x', { headers: { 'content-length': '999999' } }))('https://l.example/a', { etag: null, maxBytes: 100 })).rejects.toThrow('larger');
  });
  it('handles 304 and HTTP errors', async () => {
    expect(await createTextFetcher(async () => response('', { status: 304 }))('https://l.example/a', { etag: '"1"', maxBytes: 100 })).toEqual({ notModified: true });
    await expect(createTextFetcher(async () => response('nope', { status: 500 }))('https://l.example/a', { etag: null, maxBytes: 100 })).rejects.toThrow('HTTP 500');
    expect(await createTextFetcher(async () => response('||a^', { headers: { etag: '"7"' } }))('https://l.example/a', { etag: null, maxBytes: 100 })).toEqual({ notModified: false, text: '||a^', etag: '"7"' });
  });
});
