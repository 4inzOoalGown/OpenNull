/**
 * End-to-end tests of the very first start of a new profile. Each mode needs a
 * fresh browser process, so this file is run once per mode:
 *
 *   FIRSTSTART_MODE=baseline  shipped filter baseline, list servers unreachable
 *   FIRSTSTART_MODE=gate      no baseline, list servers slow: requests must wait, nothing loads unfiltered
 *   FIRSTSTART_MODE=timeout   no baseline, list servers unreachable: browser stays usable and reports "not protected"
 */
import { app } from 'electron';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { engineFactory } from '@browser/adblock-engine';
import { FILTER_CATALOG, FilterListManager, FilterStore, compileEngines, createBaseline, loadScriptletLibrary, type CompileRequest, type FetchText } from '@browser/filter-manager';
import { prepareApp, startBrowser } from '../../apps/desktop/src/main/bootstrap.js';
import { PATHS } from '../../apps/desktop/src/main/paths.js';
import type { Services } from '../../apps/desktop/src/main/services.js';
import type { Tab } from '../../apps/desktop/src/main/tab.js';
import { startFixtures, type Fixtures } from './fixtures.js';

const mode = process.env.FIRSTSTART_MODE ?? 'baseline';
const outDir = join(process.cwd(), '.e2e-tmp');
const profileDir = mkdtempSync(join(tmpdir(), `browser-first-${mode}-`));
const LIST_IDS = ['easylist', 'easyprivacy', 'phishing'] as const;
const LIST_KEYS = { easylist: 'ads', easyprivacy: 'privacy', phishing: 'security' } as const;
const DEFS = FILTER_CATALOG.filter((d) => (LIST_IDS as readonly string[]).includes(d.id));
const REQUEST: CompileRequest = { lists: DEFS.map((d) => ({ id: d.id, category: d.category })), customRules: '' };

interface Result {
  name: string;
  status: 'pass' | 'fail';
  detail: string;
  ms: number;
}
const results: Result[] = [];
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitFor<T>(probe: () => T | null | undefined | false | Promise<T | null | undefined | false>, label: string, timeout = 15_000): Promise<T> {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timeout waiting for ${label}`);
    await sleep(30);
  }
}
function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`assertion failed: ${message}`);
}
function equal<T>(actual: T, expected: T, message: string): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
async function test(name: string, fn: () => Promise<void>): Promise<void> {
  const started = Date.now();
  try {
    await Promise.race([fn(), new Promise<never>((_, reject) => setTimeout(() => reject(new Error('test timed out after 60 s')), 60_000).unref())]);
    results.push({ name, status: 'pass', detail: '', ms: Date.now() - started });
  } catch (error) {
    results.push({ name, status: 'fail', detail: error instanceof Error ? error.message : String(error), ms: Date.now() - started });
  }
  const last = results[results.length - 1]!;
  console.log(`${last.status === 'pass' ? 'PASS' : 'FAIL'}  ${name}${last.detail ? `  — ${last.detail}` : ''}  (${last.ms} ms)`);
}

let services: Services;
let fixtures: Fixtures;

async function loadAdsPage(): Promise<{ tab: Tab; ms: number }> {
  const window = services.windows.windows[0]!;
  const started = Date.now();
  const tab = window.createTab({ url: fixtures.url('site', '/ads.html') });
  await waitFor(() => !tab.loading && tab.webContents?.getURL().includes('/ads.html') && !tab.webContents.isLoading(), 'ads page load', 30_000);
  return { tab, ms: Date.now() - started };
}
const js = <T>(tab: Tab, code: string) => tab.webContents!.executeJavaScript(code, true) as Promise<T>;

/** Lists as a build machine would see them, compiled into a baseline directory. */
async function buildTestBaseline(): Promise<{ manifestPath: string; dataDir: string }> {
  const store = new FilterStore(join(profileDir, 'baseline-build'));
  const fetchText: FetchText = async (url) => {
    const def = DEFS.find((d) => d.url === url);
    if (!def) throw new Error(`unexpected url ${url}`);
    return { notModified: false, text: fixtures.lists[LIST_KEYS[def.id as keyof typeof LIST_KEYS]], etag: null };
  };
  await new FilterListManager(store, fetchText).updateAll(DEFS, { force: true, maxAgeHours: 0 });
  const library = loadScriptletLibrary(PATHS.scriptletLibrary);
  compileEngines(store, REQUEST, engineFactory, library);
  const dataDir = join(profileDir, 'baseline');
  createBaseline(store, dataDir, DEFS, REQUEST, engineFactory, library.sha256);
  return { manifestPath: join(dataDir, 'manifest.json'), dataDir };
}

async function main(): Promise<void> {
  mkdirSync(outDir, { recursive: true });
  fixtures = await startFixtures(profileDir);
  let fetchCalls = 0;
  const offline: FetchText = async () => {
    fetchCalls += 1;
    throw new Error('list server unreachable');
  };
  const slow: FetchText = async (url) => {
    fetchCalls += 1;
    await sleep(700);
    const def = DEFS.find((d) => d.url === url);
    if (!def) throw new Error(`unexpected url ${url}`);
    return { notModified: false, text: fixtures.lists[LIST_KEYS[def.id as keyof typeof LIST_KEYS]], etag: null };
  };
  const baseline = mode === 'baseline' ? await buildTestBaseline() : null;

  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  prepareApp({ userDataDir: join(profileDir, 'profile') });
  services = await startBrowser({
    filterFetch: mode === 'gate' ? slow : offline,
    baseline,
    readyTimeoutMs: mode === 'timeout' ? 1500 : 20_000,
    initialSettings: (defaults) => ({
      ...defaults,
      general: { ...defaults.general, restoreSession: false },
      adblock: { ...defaults.adblock, level: 'custom', enabledLists: [...LIST_IDS] },
    }),
  });
  // Deliberately no waiting here: everything below starts in the same tick the browser came up.

  if (mode === 'baseline') {
    await test('first start with shipped filters: protection exists before the first request, without any download', async () => {
      assert(services.adblock.engines !== null, 'engines exist when startBrowser returns');
      equal(services.adblock.status().source, 'baseline', 'engine source');
      assert(!services.adblock.mustWait(), 'requests do not have to wait');
      fixtures.hits.length = 0;
      const { tab } = await loadAdsPage();
      assert(!fixtures.wasRequested('adnet', '/ad.js'), 'ad script was never requested');
      assert(!fixtures.wasRequested('tracker', '/pixel.gif'), 'tracker pixel was never requested');
      equal(await js<unknown>(tab, 'window.adsEnabledSeen'), false, 'scriptlet from the shipped library ran before the page script');
      equal(await js<string>(tab, `getComputedStyle(document.getElementById('banner')).display`), 'none', 'cosmetic filter applied');
      equal(services.pipeline.heldRequests, 0, 'no request had to be held');
    });
    await test('first start with shipped filters: lists are taken over into the profile, failed update keeps protection', async () => {
      await waitFor(() => !services.adblock.status().updating && services.adblock.status().lists.some((l) => l.id === 'easylist' && l.lastUpdated !== null), 'bootstrap finished');
      const status = services.adblock.status();
      assert(fetchCalls > 0, 'an update was attempted');
      assert(status.ready, 'still ready after the failed update');
      equal(status.source, 'cache', 'shipped engines were adopted by the profile (no compilation)');
      assert((status.lastError ?? '').includes('update failed'), `failed update is reported (${status.lastError})`);
      for (const id of LIST_IDS) assert(status.lists.find((l) => l.id === id)!.lastUpdated !== null, `${id} seeded`);
      // Dangerous-site protection comes from the baseline as well.
      const tab = services.windows.windows[0]!.createTab({ url: fixtures.url('malware', '/') });
      await waitFor(() => tab.interstitial !== null, 'warning page for a listed host');
      assert(!fixtures.wasRequested('malware', '/'), 'dangerous page was not requested');
    });
  }

  if (mode === 'gate') {
    await test('first start without shipped filters: requests wait for the engine, nothing loads unfiltered', async () => {
      equal(services.adblock.engines, null, 'no engine right after start');
      assert(services.adblock.mustWait(), 'requests must wait');
      fixtures.hits.length = 0;
      const { tab, ms } = await loadAdsPage();
      assert(services.adblock.engines !== null, 'engine exists once the page has loaded');
      assert(services.pipeline.heldRequests > 0, `requests were held (${services.pipeline.heldRequests})`);
      assert(ms >= 1800, `the page waited for three slow list downloads (${ms} ms)`);
      assert(fixtures.wasRequested('site', '/ads.html'), 'the page itself did load');
      assert(!fixtures.wasRequested('adnet', '/ad.js'), 'ad script was never requested');
      assert(!fixtures.wasRequested('tracker', '/pixel.gif'), 'tracker pixel was never requested');
      equal(await js<unknown>(tab, 'window.adsEnabledSeen'), false, 'scriptlet ran before the page script');
      equal(services.adblock.status().source, 'cache', 'engine source');
    });
  }

  if (mode === 'timeout') {
    await test('first start without filters and without list servers: usable after the timeout and honestly "not protected"', async () => {
      equal(services.adblock.engines, null, 'no engine right after start');
      fixtures.hits.length = 0;
      const { ms } = await loadAdsPage();
      assert(ms >= 1300 && ms < 15_000, `page loaded after the timeout, not before and not never (${ms} ms)`);
      const status = services.adblock.status();
      equal(status.ready, false, 'status does not claim protection');
      equal(status.source, 'none', 'engine source');
      assert((status.lastError ?? '') !== '', `an error is reported (${status.lastError})`);
      assert(fixtures.wasRequested('adnet', '/ad.js'), 'unfiltered, as reported');
      // The new-tab page tells the user.
      const newTab = services.windows.windows[0]!.tabs[0]!;
      const text = await waitFor(() => newTab.webContents?.executeJavaScript('document.body.innerText') as Promise<string>, 'new-tab text');
      assert(/Filter|filter/.test(text), 'new-tab page mentions the filter state');
    });
  }

  const failed = results.filter((r) => r.status === 'fail');
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed (first start: ${mode})`);
  writeFileSync(join(outDir, `results-firststart-${mode}.json`), JSON.stringify({ mode, results }, null, 2));
  await fixtures.close();
  app.exit(failed.length > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error('first-start runner crashed', error);
  app.exit(2);
});
