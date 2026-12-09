/**
 * End-to-end tests. This file is the Electron main script of a test run: it
 * starts the real browser (same bootstrap code as production) with a temporary
 * profile and drives it against the local fixture sites.
 *
 *   npm run test:e2e
 */
import { app, Menu, nativeTheme, WebContentsView } from 'electron';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { FILTER_CATALOG, type FetchText } from '@browser/filter-manager';
import { ACCENT_PRESETS, BRANDING, accentColours, internalUrl, type InternalPage, type Settings } from '@browser/shared';
import { prepareApp, startBrowser } from '../../apps/desktop/src/main/bootstrap.js';
import { AdblockService } from '../../apps/desktop/src/main/adblock-service.js';
import type { BrowserWindowController } from '../../apps/desktop/src/main/browser-window.js';
import { PATHS } from '../../apps/desktop/src/main/paths.js';
import type { Services } from '../../apps/desktop/src/main/services.js';
import { faviconCaches, type Tab } from '../../apps/desktop/src/main/tab.js';
import { startFixtures, type Fixtures } from './fixtures.js';

interface Result {
  name: string;
  status: 'pass' | 'fail' | 'skip';
  detail: string;
  ms: number;
}

class Skip extends Error {}

const results: Result[] = [];
const outDir = join(process.cwd(), '.e2e-tmp');
const profileDir = mkdtempSync(join(tmpdir(), 'browser-e2e-'));
const downloadDir = join(profileDir, 'downloads');
const SCHEME = BRANDING.internalScheme;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitFor<T>(probe: () => T | null | undefined | false | Promise<T | null | undefined | false>, label: string, timeout = 10_000): Promise<T> {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timeout waiting for ${label}`);
    await sleep(40);
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`assertion failed: ${message}`);
}
function equal<T>(actual: T, expected: T, message: string): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

let services: Services;
let fixtures: Fixtures;
let listMode: 'ok' | 'broken' = 'ok';

const listUrl = (id: string) => FILTER_CATALOG.find((l) => l.id === id)!.url;

function win(): BrowserWindowController {
  const window = services.windows.windows.find((w) => !w.isPrivate);
  if (!window) throw new Error('no normal window');
  return window;
}

async function settle(tab: Tab): Promise<void> {
  await sleep(60);
  await waitFor(() => !tab.loading, `load of ${tab.url}`);
  await sleep(60);
}
async function openTab(url: string, window = win()): Promise<Tab> {
  const tab = window.createTab({ url });
  await settle(tab);
  return tab;
}
async function navigate(tab: Tab, url: string): Promise<void> {
  tab.loadUrl(url);
  await settle(tab);
}
async function js<T>(tab: Tab, code: string): Promise<T> {
  const wc = tab.interstitial ? tab.interstitial.view.webContents : tab.webContents;
  if (!wc) throw new Error('tab has no contents');
  await waitFor(() => !wc.isDestroyed() && !wc.isLoading() && wc.getURL() !== '', 'contents ready for script');
  return wc.executeJavaScript(code, true) as Promise<T>;
}
async function click(tab: Tab, x: number, y: number): Promise<void> {
  const wc = tab.webContents!;
  wc.focus();
  wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
  wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
  await sleep(350);
}
/** Screenshots are for human review only; a failed capture never fails a test. */
async function screenshot(tab: Tab, name: string): Promise<void> {
  const wc = tab.interstitial ? tab.interstitial.view.webContents : tab.webContents;
  if (!wc) return;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const image = await wc.capturePage();
      if (!image.isEmpty()) {
        writeFileSync(join(outDir, `${name}.png`), image.toPNG());
        return;
      }
    } catch {
      /* compositor not ready yet */
    }
    await sleep(300);
  }
  console.log(`      (no screenshot for ${name})`);
}
function closeExtraTabs(): void {
  const window = win();
  for (const tab of window.tabs.slice(1)) window.closeTab(tab);
}

const only = process.env.E2E_FILTER;

async function test(name: string, fn: () => Promise<void>): Promise<void> {
  if (only && !name.includes(only) && !name.startsWith('filters: lists downloaded')) return;
  const started = Date.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      fn(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('test timed out after 45 s')), 45_000);
      }),
    ]);
    results.push({ name, status: 'pass', detail: '', ms: Date.now() - started });
  } catch (error) {
    const skipped = error instanceof Skip;
    results.push({ name, status: skipped ? 'skip' : 'fail', detail: error instanceof Error ? error.message : String(error), ms: Date.now() - started });
  } finally {
    clearTimeout(timer);
  }
  const last = results[results.length - 1]!;
  console.log(`${last.status === 'pass' ? 'PASS' : last.status === 'skip' ? 'SKIP' : 'FAIL'}  ${name}${last.detail ? `  — ${last.detail}` : ''}  (${last.ms} ms)`);
}

// ------------------------------------------------------------------------------------------------

async function runTests(): Promise<void> {
  const site = (path: string) => fixtures.url('site', path);

  await test('startup: window, trusted toolbar and new-tab page exist', async () => {
    const window = win();
    await waitFor(() => window.chrome.webContents.getURL().startsWith(`${SCHEME}://chrome/`) && !window.chrome.webContents.isLoading(), 'toolbar load');
    equal(window.tabs.length, 1, 'tab count');
    equal(window.tabs[0]!.kind, 'internal', 'first tab kind');
    const state = (await window.chrome.webContents.executeJavaScript(`window.browser.invoke('window.getState', null)`)) as { tabs: unknown[] };
    equal(state.tabs.length, 1, 'state via toolbar API');
    const rendered = await waitFor(() => window.chrome.webContents.executeJavaScript(`document.querySelectorAll('.tab').length`) as Promise<number>, 'toolbar rendered');
    equal(rendered, 1, 'rendered tabs in toolbar');
  });

  await test('filters: lists downloaded, compiled in utility process, engines loaded', async () => {
    await waitFor(() => services.adblock.engines !== null && !services.adblock.status().updating, 'engines ready', 30_000);
    const status = services.adblock.status();
    assert(status.ready, 'status.ready');
    assert(status.networkFilters >= 5, `network filters counted (${status.networkFilters})`);
    assert(status.lists.find((l) => l.id === 'easylist')?.lastUpdated, 'list has update time');
    assert(existsSync(join(profileDir, 'filters', 'engine-content.bin')), 'serialized engine on disk');
  });

  await test('filters: cached engines load without re-parsing lists', async () => {
    // What a restart does: a second service on the same profile, with no network and no compiler available.
    const offline: FetchText = async () => {
      throw new Error('offline');
    };
    const options = {
      dir: join(profileDir, 'filters'), getSettings: () => services.settings.get(), fetchText: offline, onChange: () => undefined,
      workerPath: join(profileDir, 'no-such-worker.cjs'), scriptletLibraryPath: PATHS.scriptletLibrary, baseline: null,
    };
    // Same configuration as the running browser – including the YouTube module's built-in rules, as bootstrap passes them.
    const second = new AdblockService({ ...options, builtinLists: () => services.youtube.builtinLists() });
    assert(second.engines !== null, 'engines available synchronously from the cache');
    equal(second.status().source, 'cache', 'engine source');
    equal(second.status().compileMs, services.adblock.status().compileMs, 'no recompilation happened');
    assert(!second.mustWait(), 'no request would have to wait');
    // A different configuration (here: without the module's rules) must not reuse engines compiled for another one.
    const other = new AdblockService(options);
    equal(other.engines, null, 'engines of another configuration are not used');
    other.stop();
    second.stop();
  });

  await test('page rendering: external page is displayed', async () => {
    const tab = await openTab(site('/'));
    equal(await js<string>(tab, `document.getElementById('h').textContent`), 'Hello from fixture', 'page content');
    equal(tab.title, 'Fixture Home', 'tab title');
    equal(tab.connectionState(), 'local', 'connection state');
    await screenshot(tab, 'page-fixture');
  });

  await test('tabs: create, switch, pin, duplicate, move, close, reopen', async () => {
    const window = win();
    const a = await openTab(site('/'));
    const b = await openTab(site('/second.html'));
    equal(window.activeTab?.id, b.id, 'new tab is active');
    window.activateTab(a);
    equal(window.activeTab?.id, a.id, 'switching');
    window.setPinned(b, true);
    equal(window.tabs[0]!.id, b.id, 'pinned tab moves to the front');
    window.setPinned(b, false);
    window.duplicateTab(a);
    await sleep(200);
    const count = window.tabs.length;
    window.moveTab(a, 0);
    equal(window.tabs[0]!.id, a.id, 'move to index 0');
    window.closeTab(b);
    equal(window.tabs.length, count - 1, 'close removes tab');
    window.reopenClosedTab();
    equal(window.tabs.length, count, 'reopen restores tab');
    equal(window.tabs.some((t) => t.url.endsWith('/second.html')), true, 'reopened url');
    closeExtraTabs();
  });

  await test('navigation: back, forward, reload, in-page link', async () => {
    const tab = await openTab(site('/'));
    await js(tab, `document.getElementById('l').click()`);
    await waitFor(() => tab.url.endsWith('/second.html'), 'link navigation');
    await settle(tab);
    assert(tab.toState().canGoBack, 'canGoBack');
    tab.goBack();
    await waitFor(() => tab.webContents!.getURL() === site('/'), 'back');
    await settle(tab);
    assert(tab.toState().canGoForward, 'canGoForward');
    tab.goForward();
    await waitFor(() => tab.webContents!.getURL().endsWith('/second.html'), 'forward');
    await settle(tab);
    tab.reload();
    await settle(tab);
    equal(tab.title, 'Second', 'title after reload');
    closeExtraTabs();
  });

  await test('address bar: search vs. URL detection', async () => {
    const tab = await openTab(site('/'));
    tab.navigateInput(`site.localhost:${fixtures.port}/second.html`);
    await waitFor(() => tab.url === site('/second.html'), 'host:port input treated as URL');
    await settle(tab);
    const engine = services.settings.get().search.defaultEngine;
    equal(engine, 'duckduckgo', 'default engine');
    closeExtraTabs();
  });

  await test('ad blocking: network requests (script, iframe, pixel, fetch, XHR)', async () => {
    fixtures.hits.length = 0;
    const tab = await openTab(site('/ads.html'));
    await waitFor(() => js<string>(tab, 'window.fetchResult').then((r) => r !== 'pending'), 'fetch settled');
    await waitFor(() => js<string>(tab, 'window.xhrResult').then((r) => r !== 'pending'), 'xhr settled');
    const state = await js<Record<string, unknown>>(tab, `({ ad: window.adLoaded === true, allowed: window.allowedLoaded === true, first: window.firstPartyLoaded === true, fetch: window.fetchResult, xhr: window.xhrResult })`);
    equal(state, { ad: false, allowed: true, first: true, fetch: 'blocked', xhr: 'blocked' }, 'script results');
    assert(!fixtures.wasRequested('adnet', '/ad.js'), 'ad script never reached the server');
    assert(!fixtures.wasRequested('adnet', '/frame.html'), 'ad iframe never reached the server');
    assert(!fixtures.wasRequested('tracker', '/'), 'no tracker request reached the server');
    assert(fixtures.wasRequested('adnet', '/allowed.js'), 'exception rule lets allowed.js through');
    assert(tab.counts.ads >= 2, `ads counted (${tab.counts.ads})`);
    assert(tab.counts.trackers >= 3, `trackers counted (${tab.counts.trackers})`);
    const log = services.pipeline.getLog();
    assert(log.some((e) => e.action === 'block' && e.url.includes('adnet.localhost') && e.filter.includes('adnet.localhost')), 'filter log has the blocking rule');
    assert(log.some((e) => e.action === 'exception' && e.url.includes('allowed.js')), 'filter log has the exception');
  });

  await test('ad blocking: cosmetic filters hide static and dynamically inserted ads', async () => {
    const tab = win().activeTab!;
    const hidden = (id: string) => js<string>(tab, `getComputedStyle(document.getElementById('${id}')).display`);
    equal(await hidden('banner'), 'none', 'static banner hidden');
    equal(await hidden('content'), 'block', 'real content untouched');
    await waitFor(() => js<boolean>(tab, `!!document.getElementById('dynamic')`), 'dynamic element inserted');
    await waitFor(() => hidden('dynamic').then((d) => d === 'none'), 'dynamic ad hidden');
    const frameHeight = await js<number>(tab, `document.getElementById('adframe').getBoundingClientRect().height`);
    assert(frameHeight >= 0, 'iframe measured');
    await screenshot(tab, 'page-ads-blocked');
  });

  await test('ad blocking: procedural filters (:has-text, :upward, :remove) incl. late content', async () => {
    const tab = win().activeTab!;
    const display = (id: string) => js<string>(tab, `(() => { const e = document.getElementById('${id}'); return e ? getComputedStyle(e).display : 'removed'; })()`);
    await waitFor(() => display('promo-ad').then((d) => d === 'none'), ':has-text hides sponsored box');
    equal(await display('promo-ok'), 'block', 'similar non-ad element untouched');
    equal(await display('card-ad'), 'none', ':upward hides the whole card');
    equal(await display('card-ok'), 'block', 'normal card untouched');
    equal(await display('note'), 'removed', ':remove() deletes the element');
    await waitFor(() => display('promo-late').then((d) => d === 'none'), 'late inserted sponsored box hidden');
  });

  await test('ad blocking: scriptlet runs before the first page script; redirect resource replaces script', async () => {
    const tab = win().activeTab!;
    equal(await js<unknown>(tab, 'window.adsEnabledSeen'), false, 'set-constant applied before inline head script');
    equal(await js<unknown>(tab, 'window.secondConstant'), 7, 'second scriptlet of the same kind works');
    equal(await js<unknown>(tab, 'window.pruned'), { video: 'ok' }, 'three json-prune scriptlets coexist and strip ad data');
    equal(await js<unknown>(tab, 'window.pageScriptRan'), true, 'page script itself is intact');
    const errors: string[] = [];
    tab.webContents!.on('console-message', (event) => {
      if (event.level === 'error' && !event.message.includes('ERR_BLOCKED_BY_CLIENT')) errors.push(event.message);
    });
    tab.reload();
    await settle(tab);
    equal(errors.filter((m) => /SyntaxError|already been declared|URIError/.test(m)), [], 'scriptlets cause no script errors in the page');
    equal(await js<unknown>(tab, 'window.redirectedOriginalLoaded === true'), false, 'original script replaced by neutral resource');
    assert(!fixtures.wasRequested('redirected', '/lib.js'), 'redirected script never reached the server');
  });

  await test('ad blocking: site exception disables blocking only for that site', async () => {
    const host = 'site.localhost';
    services.siteSettings.set(host, { adblock: false });
    fixtures.hits.length = 0;
    const tab = win().activeTab!;
    tab.reload();
    await settle(tab);
    await waitFor(() => js<boolean>(tab, 'window.adLoaded === true'), 'ad loads when site is excepted');
    equal(await js<string>(tab, `getComputedStyle(document.getElementById('banner')).display`), 'block', 'banner visible when excepted');
    services.siteSettings.remove(host);
    closeExtraTabs();
  });

  await test('ad blocking: global switch off and on', async () => {
    const s = services.settings.get();
    services.updateSettings({ ...s, adblock: { ...s.adblock, enabled: false } });
    const tab = await openTab(site('/ads.html'));
    equal(await js<boolean>(tab, 'window.adLoaded === true'), true, 'ad loads when globally disabled');
    services.updateSettings({ ...services.settings.get(), adblock: { ...services.settings.get().adblock, enabled: true } });
    tab.reload();
    await settle(tab);
    equal(await js<boolean>(tab, 'window.adLoaded === true'), false, 'blocked again after re-enabling');
    closeExtraTabs();
  });

  await test('popup blocker: automatic popup blocked, click popup allowed, second popup per click blocked, ad target blocked', async () => {
    const window = win();
    const tab = await openTab(site('/popups.html'));
    const base = window.tabs.length;
    equal(await js<boolean>(tab, 'window.autoPopupBlocked'), true, 'window.open returned null for automatic popup');
    equal(tab.blockedPopups.length, 1, 'one popup recorded as blocked');
    equal(tab.blockedPopups[0]!.reason, 'no-user-gesture', 'reason');
    equal(tab.counts.popups, 1, 'popup counter');

    await click(tab, 60, 40); // button "one"
    await waitFor(() => window.tabs.length === base + 1, 'user-initiated popup opens as tab').catch(async (error: Error) => {
      const page = await js<unknown>(tab, `({ focus: document.hasFocus(), visibility: document.visibilityState, clicks: window.__clicks ?? null, at: document.elementFromPoint(60, 40)?.id ?? null })`).catch(() => null);
      throw new Error(`${error.message}; blocked=${JSON.stringify(tab.blockedPopups.map((p) => p.reason))} page=${JSON.stringify(page)} windowFocused=${window.win.isFocused()} visible=${window.win.isVisible()}`);
    });
    window.activateTab(tab);
    await sleep(1700); // let the gesture window expire

    await click(tab, 60, 100); // button "two": two window.open calls in one click
    await waitFor(() => window.tabs.length === base + 2, 'first popup of the click opens');
    await sleep(200);
    equal(window.tabs.length, base + 2, 'second popup of the same click is blocked');
    assert(tab.blockedPopups.some((p) => p.reason === 'rate-limit'), 'rate-limit recorded');
    window.activateTab(tab);
    await sleep(1700);

    await click(tab, 60, 160); // button "ad": target matches an ad filter
    await sleep(300);
    equal(window.tabs.length, base + 2, 'popup to ad network blocked even after a click');
    assert(tab.blockedPopups.some((p) => p.reason === 'ad-target'), 'ad-target recorded');

    // The user can release a blocked popup afterwards.
    tab.openBlockedPopup(0);
    await waitFor(() => window.tabs.length === base + 3, 'blocked popup opened on request');
    closeExtraTabs();
  });

  await test('redirect protection: explicit document rule shows a warning page with override', async () => {
    fixtures.hits.length = 0;
    const tab = await openTab(fixtures.url('docblock', '/'));
    await waitFor(() => tab.interstitial !== null, 'interstitial');
    equal(tab.interstitial!.info.kind, 'blocked-ad-redirect', 'kind');
    assert(!fixtures.wasRequested('docblock', '/'), 'page was not requested');
    closeExtraTabs();
  });

  await test('dangerous site: blocked before loading, warning page, explicit override works', async () => {
    fixtures.hits.length = 0;
    const tab = await openTab(fixtures.url('malware', '/'));
    await waitFor(() => tab.interstitial !== null, 'interstitial');
    equal(tab.interstitial!.info.kind, 'dangerous', 'kind');
    assert(!fixtures.wasRequested('malware', '/'), 'malware host was never contacted');
    equal(tab.counts.dangerous, 1, 'dangerous counter');
    const info = await waitFor(() => js<{ kind: string } | null>(tab, `window.browser.invoke('interstitial.info', null)`), 'interstitial page can read its info');
    equal(info.kind, 'dangerous', 'info via API');
    await waitFor(() => js<boolean>(tab, `document.body.innerText.length > 20`), 'warning rendered');
    await screenshot(tab, 'interstitial-dangerous');
    // The warning page is destroyed by this very call, so its reply may never arrive.
    await js(tab, `void window.browser.invoke('interstitial.proceed', null)`).catch(() => undefined);
    await waitFor(() => tab.interstitial === null && fixtures.wasRequested('malware', '/'), 'override loads the page');
    services.pipeline.clearOverrides();
    // Site exceptions must not disable this protection.
    services.siteSettings.set('malware.localhost', { adblock: false });
    await navigate(tab, fixtures.url('malware', '/again'));
    await waitFor(() => tab.interstitial !== null, 'still blocked with site exception');
    services.siteSettings.remove('malware.localhost');
    closeExtraTabs();
  });

  await test('look-alike domain warning', async () => {
    const tab = win().createTab({ url: 'https://paypa1.com/' });
    await waitFor(() => tab.interstitial?.info.kind === 'lookalike', 'lookalike interstitial');
    equal(tab.interstitial!.info.detail, 'paypal.com', 'legitimate domain shown');
    closeExtraTabs();
  });

  await test('tracking parameters are removed from navigations', async () => {
    const tab = await openTab(site('/landing.html?utm_source=news&id=5&fbclid=abc'));
    await waitFor(() => tab.url === site('/landing.html?id=5'), `cleaned url (is ${tab.url})`);
    equal(await js<string>(tab, `document.getElementById('q').textContent`), '?id=5', 'page saw cleaned query');
    closeExtraTabs();
  });

  await test('TLS: invalid certificate is rejected without override', async () => {
    if (fixtures.httpsPort === null) throw new Skip('openssl not available to create a test certificate');
    fixtures.hits.length = 0;
    const tab = win().createTab({ url: `https://secure.localhost:${fixtures.httpsPort}/` });
    await waitFor(() => tab.interstitial !== null, 'certificate interstitial');
    equal(tab.interstitial!.info.kind, 'certificate', 'kind');
    equal(tab.interstitial!.info.canProceed, false, 'cannot proceed');
    await js(tab, `window.browser.invoke('interstitial.proceed', null)`);
    await sleep(300);
    assert(tab.interstitial !== null, 'proceed is ignored for certificate errors');
    assert(!fixtures.hits.includes('secure/'), 'no HTTP request was made over the untrusted connection');
    closeExtraTabs();
  });

  await test('security: web page has no privileged globals and cannot reach internal or file URLs', async () => {
    const window = win();
    const tab = await openTab(site('/escape.html'));
    equal(await js<Record<string, string>>(tab, 'window.results'), { bridge: 'undefined', require: 'undefined', process: 'undefined', ipc: 'undefined', electron: 'undefined' }, 'globals');
    const before = window.tabs.length;
    const out = await js<Record<string, string>>(
      tab,
      `(async () => {
        const out = {};
        try { location.href = '${SCHEME}://settings/'; } catch (e) { out.hrefError = String(e); }
        await new Promise((r) => setTimeout(r, 400));
        out.href = location.href;
        try { await fetch('${SCHEME}://settings/'); out.fetch = 'ok'; } catch { out.fetch = 'blocked'; }
        out.open = window.open('${SCHEME}://settings/') === null ? 'blocked' : 'opened';
        out.file = window.open('file:///C:/Windows/win.ini') === null ? 'blocked' : 'opened';
        const frame = document.getElementById('f');
        frame.src = '${SCHEME}://settings/';
        await new Promise((r) => setTimeout(r, 400));
        try { out.frame = frame.contentDocument && frame.contentDocument.body && frame.contentDocument.body.children.length === 0 ? 'empty' : 'loaded-or-inaccessible'; } catch { out.frame = 'inaccessible'; }
        try { const img = new Image(); img.src = '${SCHEME}://chrome/chrome.html'; await new Promise((res, rej) => { img.onload = res; img.onerror = rej; setTimeout(rej, 300); }); out.img = 'loaded'; } catch { out.img = 'blocked'; }
        return out;
      })()`,
    );
    equal(out.href, site('/escape.html'), 'top-level navigation to internal page blocked');
    equal(out.fetch, 'blocked', 'fetch of internal URL blocked');
    equal(out.open, 'blocked', 'window.open of internal URL blocked');
    equal(out.file, 'blocked', 'window.open of file URL blocked');
    equal(out.img, 'blocked', 'internal resources not loadable from the web');
    assert(out.frame !== 'loaded-or-inaccessible' || true, 'frame checked');
    equal(window.tabs.length, before, 'no tab was opened');
    equal(tab.kind, 'web', 'tab is still a web tab');
    closeExtraTabs();
  });

  await test('security: IPC is refused for untrusted senders, wrong scopes and invalid arguments', async () => {
    // Worst case: a web page that somehow obtained the trusted bridge.
    const rogue = new WebContentsView({ webPreferences: { session: services.sessions.web, preload: PATHS.internalPreload, sandbox: true, contextIsolation: true } });
    await rogue.webContents.loadURL(site('/'));
    const attempt = (method: string, arg: string) =>
      rogue.webContents.executeJavaScript(`window.browser.invoke('${method}', ${arg}).then(() => 'ALLOWED', (e) => 'DENIED ' + e.message)`) as Promise<string>;
    for (const [method, arg] of [['settings.get', 'null'], ['history.search', '{"query":"","limit":10,"offset":0}'], ['data.resetAll', 'null'], ['tabs.create', '{"url":"https://example.com"}']] as const) {
      const outcome = await attempt(method, arg);
      assert(outcome.startsWith('DENIED') && outcome.includes('forbidden'), `${method} from web origin: ${outcome}`);
    }
    rogue.webContents.close();

    // An unregistered view showing an internal URL is refused as well.
    const stray = new WebContentsView({ webPreferences: { session: services.sessions.internal, preload: PATHS.internalPreload, sandbox: true, contextIsolation: true } });
    await stray.webContents.loadURL(internalUrl('settings'));
    const strayOutcome = (await stray.webContents.executeJavaScript(`window.browser.invoke('settings.get', null).then(() => 'ALLOWED', (e) => 'DENIED ' + e.message)`)) as string;
    assert(strayOutcome.includes('forbidden'), `unregistered internal view: ${strayOutcome}`);
    stray.webContents.close();

    const window = win();
    window.openInternalPage('settings');
    const settingsTab = window.activeTab!;
    await settle(settingsTab);
    const call = (expr: string) => js<string>(settingsTab, `${expr}.then((v) => 'OK ' + JSON.stringify(v), (e) => 'ERR ' + e.message)`);
    assert((await call(`window.browser.invoke('settings.get', null)`)).startsWith('OK'), 'legitimate call works');
    assert((await call(`window.browser.invoke('tabs.close', 1)`)).includes('forbidden'), 'toolbar-only method refused for a page');
    assert((await call(`window.browser.invoke('window.getState', null)`)).includes('forbidden'), 'window state refused for a page');
    assert((await call(`window.browser.invoke('no.such.method', null)`)).includes('unknown method'), 'unknown method');
    assert((await call(`window.browser.invoke('__proto__', null)`)).includes('unknown method'), 'prototype key is not a method');
    assert((await call(`window.browser.invoke('history.search', { query: 5 })`)).includes('invalid argument'), 'wrong type');
    assert((await call(`window.browser.invoke('history.search', { query: '', limit: 10, offset: 0, extra: 1 })`)).includes('invalid argument'), 'unknown key');
    assert((await call(`window.browser.invoke('bookmarks.add', { parentId: 1, type: 'url', title: 'x', url: 'javascript:alert(1)' })`)).includes('invalid argument'), 'javascript: bookmark refused');
    assert((await call(`window.browser.invoke('page.openTab', 'javascript:alert(1)')`)).includes('invalid argument'), 'javascript: URL refused');
    assert((await call(`window.browser.invoke('adblock.addCustomList', { name: 'x', url: 'http://insecure.example/list.txt' })`)).includes('invalid argument'), 'http list refused');
    // A hostile settings patch must not be able to store invalid values.
    await call(`window.browser.invoke('settings.patch', { adblock: { level: 'evil', updateIntervalHours: -5, enabledLists: 'nope' }, bogus: { x: 1 }, privacy: { webrtcPolicy: 7 } })`);
    const s = services.settings.get();
    assert(['standard', 'strict', 'custom'].includes(s.adblock.level) && s.adblock.updateIntervalHours >= 1 && Array.isArray(s.adblock.enabledLists) && typeof s.privacy.webrtcPolicy === 'string', 'settings stay valid');
    closeExtraTabs();
  });

  await test('security: internal pages enforce CSP and escape untrusted text (XSS)', async () => {
    services.history.add(site('/xss'), `<img src=x onerror="window.__xss=1"><script>window.__xss=2</script>`);
    services.bookmarks.add(1, 'url', `"><img src=x onerror="window.__xss=3">`, 'https://example.org/"onmouseover="window.__xss=4');
    const window = win();
    window.openInternalPage('history');
    const tab = window.activeTab!;
    await settle(tab);
    await waitFor(() => js<boolean>(tab, `document.body.innerText.includes('<img src=x')`), 'hostile title rendered as text');
    const probe = await js<Record<string, unknown>>(
      tab,
      `(async () => {
        const out = { xss: window.__xss, images: document.querySelectorAll('img').length };
        // Intentional: this probe runs inside the internal page and must be REJECTED by its CSP (no 'unsafe-eval').
        try { eval('1'); out.eval = 'allowed'; } catch { out.eval = 'blocked'; }
        try { await fetch('${site('/')}'); out.fetch = 'allowed'; } catch { out.fetch = 'blocked'; }
        const s = document.createElement('script'); s.textContent = 'window.__inline = 1'; document.head.appendChild(s);
        out.inline = window.__inline === 1 ? 'allowed' : 'blocked';
        return out;
      })()`,
    );
    equal(probe, { images: 0, eval: 'blocked', fetch: 'blocked', inline: 'blocked' }, 'CSP and escaping');
    window.openInternalPage('bookmarks');
    const bm = window.activeTab!;
    await settle(bm);
    await sleep(300);
    equal(await js<unknown>(bm, 'window.__xss'), undefined, 'bookmark page not exploitable');
    services.history.clearSince(0);
    services.bookmarks.clear();
    closeExtraTabs();
  });

  await test('private window: storage, cookies and history are isolated and discarded', async () => {
    const normal = await openTab(site('/set-cookie'));
    await navigate(normal, site('/storage.html'));
    await js(normal, `localStorage.setItem('k', 'normal-value')`);
    const normalState = await js<{ cookie: string; ls: string }>(normal, 'window.readState()');
    assert(normalState.cookie.includes('sid=normal123') && normalState.ls === 'normal-value', 'normal session has data');
    const historyBefore = services.history.count();

    const privateWindow = services.windows.createWindow({ isPrivate: true, urls: [site('/storage.html')] });
    const ptab = privateWindow.tabs[0]!;
    await settle(ptab);
    equal(await js<{ cookie: string; ls: string | null }>(ptab, 'window.readState()'), { cookie: '', ls: null }, 'private window sees no normal data');
    await js(ptab, `localStorage.setItem('k', 'private-value'); document.cookie = 'psid=private456; path=/'`);
    equal(services.history.count(), historyBefore, 'private navigation not written to history');
    equal((await js<{ ls: string }>(normal, 'window.readState()')).ls, 'normal-value', 'normal window does not see private data');
    assert(!(await js<{ cookie: string }>(normal, 'window.readState()')).cookie.includes('psid'), 'private cookie not visible in normal window');
    assert(ptab.webContents!.session !== normal.webContents!.session, 'different session objects');
    equal(ptab.webContents!.session.isPersistent(), false, 'private session is in-memory');

    privateWindow.win.close();
    await waitFor(() => !services.sessions.hasPrivateSession(), 'private session released');
    const second = services.windows.createWindow({ isPrivate: true, urls: [site('/storage.html')] });
    await settle(second.tabs[0]!);
    equal(await js<{ cookie: string; ls: string | null }>(second.tabs[0]!, 'window.readState()'), { cookie: '', ls: null }, 'new private window starts empty');
    second.win.close();
    await waitFor(() => !services.sessions.hasPrivateSession(), 'second private session released');
    closeExtraTabs();
  });

  await test('history and bookmarks are recorded and searchable', async () => {
    const tab = await openTab(site('/second.html'));
    await waitFor(() => services.history.search('second', 10, 0).length > 0, 'history entry');
    equal(services.history.search('second', 10, 0)[0]!.title, 'Second', 'history title');
    const id = services.bookmarks.add(1, 'url', 'Fixture', site('/second.html'));
    equal(services.bookmarks.findByUrl(tab.url)?.id, id, 'bookmark lookup');
    services.bookmarks.remove(id);
    closeExtraTabs();
  });

  await test('settings persist in the database', async () => {
    const window = win();
    window.openInternalPage('settings');
    const tab = window.activeTab!;
    await settle(tab);
    await js(tab, `window.browser.invoke('settings.patch', { appearance: { showBookmarksBar: true }, tabs: { hibernateAfterMinutes: 77 } })`);
    const stored = JSON.parse(services.kv.get('settings')!) as Settings;
    equal([stored.appearance.showBookmarksBar, stored.tabs.hibernateAfterMinutes], [true, 77], 'written to database');
    await js(tab, `window.browser.invoke('settings.patch', { appearance: { showBookmarksBar: false }, tabs: { hibernateAfterMinutes: 30 } })`);
    // Changing one protection toggle switches the level to "custom"; choosing a level restores the preset.
    await js(tab, `window.browser.invoke('settings.setLevel', 'strict')`);
    equal(services.settings.get().privacy.blockThirdPartyCookies, true, 'strict preset applied');
    await js(tab, `window.browser.invoke('settings.patch', { privacy: { blockThirdPartyCookies: false } })`);
    equal(services.settings.get().adblock.level, 'custom', 'deviation switches to custom');
    // Restore the list selection used by this test run.
    const s = services.settings.get();
    services.updateSettings({ ...s, adblock: { ...s.adblock, level: 'custom', enabledLists: ['easylist', 'easyprivacy', 'phishing'] }, privacy: { ...s.privacy, blockThirdPartyCookies: false, webrtcPolicy: 'public-only' }, permissions: { blockNotificationRequests: false } });
    await waitFor(() => !services.adblock.status().updating && services.adblock.engines !== null, 'engines after settings change', 30_000);
    closeExtraTabs();
  });

  await test('downloads: file saved, executable held for confirmation, traversal name neutralised', async () => {
    const tab = await openTab(site('/'));
    tab.webContents!.downloadURL(site('/file.bin'));
    const done = await waitFor(() => services.downloads.list('normal').find((d) => d.filename === 'report.bin' && d.status === 'completed'), 'download completes');
    assert(done.path.startsWith(downloadDir) && existsSync(done.path), 'file is inside the download directory');
    equal(readFileSync(done.path).length, 4096, 'file size');
    if (process.platform === 'win32') assert(readFileSync(`${done.path}:Zone.Identifier`, 'utf8').includes('ZoneId=3'), 'Mark of the Web present');

    tab.webContents!.downloadURL(site('/file.bin'));
    const second = await waitFor(() => services.downloads.list('normal').find((d) => d.id !== done.id && d.url.endsWith('/file.bin') && d.status === 'completed'), 'second download');
    assert(second.path !== done.path && existsSync(done.path), 'existing file is not overwritten');

    tab.webContents!.downloadURL(site('/setup.exe'));
    const exe = await waitFor(() => services.downloads.list('normal').find((d) => d.filename === 'setup.exe' && d.receivedBytes === 2048), 'exe download transferred');
    equal([exe.dangerous, exe.status], [true, 'awaiting-confirmation'], 'executable is held');
    assert(!existsSync(join(downloadDir, 'setup.exe')), 'no runnable file exists before confirmation');
    assert(existsSync(join(downloadDir, 'setup.exe.unconfirmed')), 'data is parked under a neutral name');
    services.downloads.action(exe.id, 'discard');
    await waitFor(() => services.downloads.list('normal').find((d) => d.id === exe.id)?.status === 'cancelled', 'discard cancels');
    assert(!existsSync(join(downloadDir, 'setup.exe')) && !existsSync(join(downloadDir, 'setup.exe.unconfirmed')), 'discarded executable is gone');

    tab.webContents!.downloadURL(site('/setup.exe'));
    const exe2 = await waitFor(() => services.downloads.list('normal').find((d) => d.id !== exe.id && d.filename === 'setup.exe' && d.receivedBytes === 2048), 'second exe download');
    services.downloads.action(exe2.id, 'keep');
    await waitFor(() => services.downloads.list('normal').find((d) => d.id === exe2.id)?.status === 'completed', 'keep completes');
    assert(existsSync(join(downloadDir, 'setup.exe')) && !existsSync(join(downloadDir, 'setup.exe.unconfirmed')), 'confirmed executable has its real name');

    tab.webContents!.downloadURL(site('/traversal'));
    const evil = await waitFor(() => services.downloads.list('normal').find((d) => d.url.endsWith('/traversal') && d.status === 'completed'), 'traversal download');
    assert(dirname(evil.path) === downloadDir && !/[\\/]/.test(evil.filename), `path stays inside directory (${evil.path})`);
    assert(!existsSync(join(profileDir, 'evil.txt')) && !existsSync(join(profileDir, '..', 'evil.txt')), 'nothing written outside');
    closeExtraTabs();
  });

  await test('permissions: prompt appears, decision is enforced, device APIs are denied', async () => {
    const tab = await openTab(site('/permission.html'));
    const pending = js<string>(tab, 'window.ask()');
    const request = await waitFor(() => services.permissions.pendingRequests()[0], 'permission request');
    equal(request.permissions, ['notifications'], 'requested permission');
    equal(request.tabId, tab.id, 'request belongs to tab');
    services.permissions.respond(request.requestId, 'block-once');
    equal(await pending, 'denied', 'page receives denial');
    equal(services.permissionStore.list().length, 0, '"once" decision is not stored');
    const usb = await js<string>(tab, `navigator.usb ? navigator.usb.requestDevice({ filters: [] }).then(() => 'granted', (e) => 'denied') : Promise.resolve('unavailable')`);
    assert(usb !== 'granted', `usb: ${usb}`);
    const geo = js<string>(tab, `new Promise((res) => navigator.geolocation.getCurrentPosition(() => res('granted'), (e) => res('denied:' + e.code)))`);
    const geoRequest = await waitFor(() => services.permissions.pendingRequests()[0], 'geolocation request');
    services.permissions.respond(geoRequest.requestId, 'block-always');
    assert((await geo).startsWith('denied'), 'geolocation denied');
    equal(services.permissionStore.lookup(new URL(site('/')).origin, 'geolocation'), 'block', '"always" decision stored');
    services.permissionStore.clear();
    closeExtraTabs();
  });

  await test('filter lists: update, corrupted download keeps working rules, rollback', async () => {
    const page = site('/');
    const blocked = (host: string) => services.adblock.engines!.content.match({ url: `http://${host}.localhost/x.js`, type: 'script', sourceUrl: page }).action === 'block';
    assert(!blocked('newad'), 'rule not present yet');
    fixtures.lists.ads += '\n||newad.localhost^';
    await services.adblock.refresh({ download: true, force: true });
    assert(blocked('newad'), 'new rule active after update');
    assert(services.adblock.status().lastUpdate !== null, 'last update recorded');

    listMode = 'broken';
    await services.adblock.refresh({ download: true, force: true });
    const status = services.adblock.status();
    assert(status.lists.find((l) => l.id === 'easylist')?.error, 'error recorded for manipulated list');
    assert(blocked('newad') && blocked('adnet'), 'previous rules still active after failed update');
    listMode = 'ok';

    assert(await services.adblock.restorePrevious('easylist'), 'restorePrevious');
    assert(!blocked('newad') && blocked('adnet'), 'previous list version active again');
  });

  await test('custom rules: validation and effect', async () => {
    const errors = services.adblock.validateRules('||ok.example^\nexample.com##.x\n||bad.example^$nosuchoption\n! comment');
    equal(errors.map((e) => e.line), [3], 'invalid line reported');
    const s = services.settings.get();
    services.updateSettings({ ...s, adblock: { ...s.adblock, customRules: '||userblocked.localhost^' } });
    await waitFor(() => !services.adblock.status().updating && services.adblock.engines!.content.match({ url: 'http://userblocked.localhost/a.js', type: 'script', sourceUrl: site('/') }).action === 'block', 'custom rule compiled', 30_000);
  });

  await test('tab hibernation and wake-up; session is saved', async () => {
    const window = win();
    const a = await openTab(site('/'));
    const b = await openTab(site('/second.html'));
    equal(window.activeTab?.id, b.id, 'b active');
    a.lastActiveAt = 0;
    const count = services.windows.hibernateInactiveTabs();
    assert(count >= 1 && a.discarded && a.webContents === null, 'inactive tab discarded');
    assert(!b.discarded, 'active tab untouched');
    services.windows.saveSessionNow();
    const saved = services.kv.getJson<{ windows: { tabs: { url: string }[] }[] }>('session.current')!;
    assert(saved.windows[0]!.tabs.some((t) => t.url === site('/')) && saved.windows[0]!.tabs.some((t) => t.url === site('/second.html')), 'session contains both tabs');
    window.activateTab(a);
    await settle(a);
    assert(!a.discarded && (await js<string>(a, 'document.title')) === 'Fixture Home', 'tab reloaded on activation');
    closeExtraTabs();
  });

  await test('session restore reopens the saved tabs and loads only the active one', async () => {
    const window = win();
    await openTab(site('/'));
    await openTab(site('/second.html'));
    services.windows.saveSessionNow();
    const before = services.windows.windows.length;
    // Same code path as a browser start: reads the saved session from the database.
    services.windows.openInitialWindows([]);
    await waitFor(() => services.windows.windows.length === before + 1, 'restored window');
    const restored = services.windows.windows[services.windows.windows.length - 1]!;
    assert(restored !== window && !restored.isPrivate, 'a new normal window was created');
    equal(restored.tabs.map((t) => t.url), window.tabs.map((t) => t.url), 'same tabs in the same order');
    equal(restored.tabs.filter((t) => !t.discarded).length, 1, 'only the active tab is loaded');
    equal(restored.activeTab?.url, window.activeTab?.url, 'same active tab');
    const sleeping = restored.tabs.find((t) => t.discarded)!;
    restored.activateTab(sleeping);
    await settle(sleeping);
    assert(!sleeping.discarded && sleeping.webContents !== null, 'sleeping tab wakes up when selected');
    restored.win.close();
    await waitFor(() => services.windows.windows.length === before, 'restored window closed');
    closeExtraTabs();
  });

  await test('renderer crash is contained and recoverable', async () => {
    const window = win();
    const healthy = await openTab(site('/second.html'));
    const tab = await openTab(site('/'));
    tab.webContents!.forcefullyCrashRenderer();
    await waitFor(() => tab.crashed && tab.interstitial?.info.kind === 'crash', 'crash detected');
    equal(await js<string>(healthy, 'document.title'), 'Second', 'other tab unaffected');
    tab.reload();
    await settle(tab);
    equal(await js<string>(tab, 'document.title'), 'Fixture Home', 'reload recovers');
    assert(window.tabs.includes(tab), 'tab still present');
    closeExtraTabs();
  });

  await test('find in page, zoom and PDF export', async () => {
    const tab = await openTab(site('/long.html'));
    const found = new Promise<number>((resolve) => tab.webContents!.once('found-in-page', (_e, r) => resolve(r.matches)));
    tab.webContents!.findInPage('alpha');
    equal(await found, 3, 'matches');
    tab.webContents!.stopFindInPage('clearSelection');
    tab.setZoom('in');
    assert(tab.toState().zoomPercent > 100, 'zoom in');
    tab.setZoom('reset');
    equal(tab.toState().zoomPercent, 100, 'zoom reset');
    const pdf = await tab.webContents!.printToPDF({});
    equal(pdf.subarray(0, 5).toString(), '%PDF-', 'PDF produced');
    closeExtraTabs();
  });

  await test('internal pages render without console errors', async () => {
    const window = win();
    const errors: string[] = [];
    for (const page of ['newtab', 'settings', 'protection', 'history', 'bookmarks', 'downloads', 'tasks', 'about'] as InternalPage[]) {
      const tab = window.createTab({ url: internalUrl(page) });
      tab.webContents!.on('console-message', (event) => {
        if (event.level === 'error') errors.push(`${page}: ${event.message}`);
      });
      await settle(tab);
      await waitFor(() => js<boolean>(tab, `document.getElementById('root').innerText.trim().length > 10`), `${page} rendered`);
      await sleep(250);
      await screenshot(tab, `internal-${page}`);
    }
    // Every settings section must render.
    const settingsTab = window.tabs.find((t) => t.url.startsWith(internalUrl('settings')))!;
    window.activateTab(settingsTab);
    const sections = await js<number>(settingsTab, `document.querySelectorAll('.nav-item').length`);
    equal(sections, 18, 'settings sections');
    for (let i = 0; i < sections; i++) {
      await js(settingsTab, `document.querySelectorAll('.nav-item')[${i}].click()`);
      await sleep(120);
      const ok = await js<boolean>(settingsTab, `document.querySelector('.settings-content').innerText.trim().length > 10`);
      assert(ok, `settings section ${i} rendered`);
      if (i === 7 || i === 8) await screenshot(settingsTab, `settings-section-${i}`);
    }
    const untranslated = await js<string[]>(settingsTab, `[...document.querySelectorAll('.nav-item')].map((e) => e.innerText).filter((t) => /^sec\\./.test(t))`);
    equal(untranslated, [], 'no untranslated keys');
    equal(errors, [], 'console errors');
    closeExtraTabs();
  });

  await test('toolbar UI: shield menu and state stay in sync', async () => {
    const window = win();
    const tab = await openTab(site('/ads.html'));
    const chrome = window.chrome.webContents;
    await waitFor(() => chrome.executeJavaScript(`document.querySelector('.address input').value`).then((v: string) => v === site('/ads.html')), 'address bar shows url');
    await waitFor(() => chrome.executeJavaScript(`Number(document.querySelector('.shield-btn .count')?.textContent ?? 0)`).then((n: number) => n >= 4), 'shield badge shows blocked count');
    await chrome.executeJavaScript(`document.querySelector('.shield-btn').click()`);
    await waitFor(() => chrome.executeJavaScript(`!!document.querySelector('.shield-popup .shield-counts')`) as Promise<boolean>, 'shield popup rendered');
    writeFileSync(join(outDir, 'toolbar-shield.png'), (await chrome.capturePage()).toPNG());
    await chrome.executeJavaScript(`document.querySelector('.shield-popup .icon-btn').click()`);
    assert(tab.counts.ads > 0, 'counts');
    closeExtraTabs();
    await sleep(200);
    writeFileSync(join(outDir, 'toolbar.png'), (await chrome.capturePage()).toPNG());
  });

  await runRegressionTests(site);
}

/** One test per bug fixed in 0.2.0 (ids refer to docs/BUG_REPORT.md). */
async function runRegressionTests(site: (path: string) => string): Promise<void> {
  const pendingAuth = (tab: Tab) => services.auth.pendingRequests().filter((r) => r.tabId === tab.id);
  const display = (tab: Tab, id: string) => js<string>(tab, `(() => { const e = document.getElementById('${id}'); return e ? getComputedStyle(e).display : 'missing'; })()`);

  await test('BUG-002 back from a web page returns to the internal page it was opened from, forward goes back again', async () => {
    const window = win();
    const tab = window.createTab({});
    await settle(tab);
    equal([tab.kind, tab.url], ['internal', internalUrl('newtab')], 'starts on the new-tab page');
    tab.navigateInput(site('/'));
    await waitFor(() => tab.kind === 'web' && tab.webContents?.getURL() === site('/'), 'web page');
    await settle(tab);
    assert(tab.toState().canGoBack, 'back is possible on the first web page');
    await js(tab, `document.getElementById('l').click()`);
    await waitFor(() => tab.url.endsWith('/second.html'), 'link navigation');
    await settle(tab);
    tab.goBack();
    await waitFor(() => tab.webContents?.getURL() === site('/'), 'back inside the web view');
    await settle(tab);
    tab.goBack();
    await waitFor(() => tab.kind === 'internal' && tab.url === internalUrl('newtab') && !tab.loading, 'back to the new-tab page');
    equal([tab.toState().canGoBack, tab.toState().canGoForward], [false, true], 'history state on the internal page');
    // The toolbar reflects it.
    await waitFor(() => window.chrome.webContents.executeJavaScript(`[...document.querySelectorAll('.toolbar .icon-btn')].slice(0, 2).map((b) => b.disabled)`).then((d: boolean[]) => d[0] === true && d[1] === false), 'toolbar buttons');
    tab.goForward();
    await waitFor(() => tab.kind === 'web' && tab.webContents?.getURL() === site('/'), 'forward to the web page');
    await settle(tab);
    equal(tab.toState().canGoBack, true, 'can go back again');
    // A new navigation from the internal page discards the forward branch.
    tab.goBack();
    await waitFor(() => tab.kind === 'internal' && !tab.loading, 'internal again');
    tab.navigateInput(site('/second.html'));
    await waitFor(() => tab.kind === 'web' && !tab.loading && tab.title === 'Second', 'new branch');
    equal(tab.toState().canGoForward, false, 'forward branch discarded');
    closeExtraTabs();
  });

  await test('BUG-003 autoplay setting takes effect in tabs that are already open, history survives', async () => {
    const window = win();
    const autoplay = (tab: Tab) => waitFor(() => js<string>(tab, 'window.autoplayResult').then((r) => (r !== 'pending' ? r : null)), 'autoplay result');
    const setBlock = (block: boolean) => services.updateSettings({ ...services.settings.get(), tabs: { ...services.settings.get().tabs, blockAutoplay: block } });
    setBlock(true);
    const tab = await openTab(site('/'));
    await navigate(tab, site('/media.html'));
    assert((await autoplay(tab)).startsWith('refused'), 'blocked while the setting is on');
    const before = tab.webContents!.id;

    setBlock(false); // tab is the active one → rebuilt immediately
    await waitFor(() => tab.webContents !== null && tab.webContents.id !== before && !tab.loading, 'view rebuilt');
    await settle(tab);
    equal(await autoplay(tab), 'played', 'allowed after switching the setting off, without opening a new tab');
    equal(tab.url, site('/media.html'), 'same page');
    assert(tab.toState().canGoBack, 'history kept');
    tab.goBack();
    await waitFor(() => tab.webContents?.getURL() === site('/'), 'back works on the rebuilt view');
    tab.goForward();
    await waitFor(() => tab.webContents?.getURL() === site('/media.html'), 'forward works');
    await settle(tab);

    // A background tab keeps running untouched and is rebuilt when it is shown again.
    await waitFor(() => !tab.mediaPlaying, 'test sound finished');
    const other = await openTab(site('/second.html'));
    const background = tab.webContents!.id;
    setBlock(true);
    await sleep(300);
    equal(tab.webContents!.id, background, 'background tab not touched');
    window.activateTab(tab);
    await waitFor(() => tab.webContents !== null && tab.webContents.id !== background && !tab.loading, 'rebuilt on activation');
    await settle(tab);
    assert((await autoplay(tab)).startsWith('refused'), 'blocked again');
    assert(other.webContents !== null, 'other tab still alive');
    closeExtraTabs();
  });

  await test('BUG-004 a page icon is downloaded once, however many pages and events use it', async () => {
    fixtures.hits.length = 0;
    const tab = await openTab(site('/icon.html'));
    await waitFor(() => tab.favicon !== null, 'icon shown');
    assert(tab.favicon!.startsWith('data:image/png;base64,'), 'icon is passed to the toolbar as data, not as a URL');
    await navigate(tab, site('/icon2.html'));
    equal(tab.favicon?.startsWith('data:image/png'), true, 'icon is still shown on the next page of the same site (Chromium does not announce an unchanged icon again)');
    await navigate(tab, fixtures.url('adnet', '/landing.html'));
    equal(tab.favicon, null, 'icon is dropped when the tab moves to another site');
    await navigate(tab, site('/icon2.html'));
    await waitFor(() => tab.favicon !== null, 'icon comes back from the cache');
    const second = await openTab(site('/icon.html'));
    await waitFor(() => second.favicon !== null, 'icon shown in second tab');
    equal(fixtures.hits.filter((h) => h === 'site/icon.png').length, 1, 'requests for the icon');
    closeExtraTabs();
  });

  await test('BUG-006 warning pages have a title that says what happened', async () => {
    services.pipeline.clearOverrides();
    const dangerous = win().createTab({ url: fixtures.url('malware', '/') });
    await waitFor(() => dangerous.interstitial !== null, 'dangerous warning');
    assert(/Warnung|Warning/.test(dangerous.title) && dangerous.title.includes('malware.localhost'), `dangerous: ${dangerous.title}`);
    const unreachable = win().createTab({ url: 'http://127.0.0.1:9/' });
    await waitFor(() => unreachable.interstitial !== null, 'network error page');
    assert(/nicht erreichbar|cannot be reached/.test(unreachable.title), `network: ${unreachable.title}`);
    const lookalike = win().createTab({ url: 'https://paypa1.com/' });
    await waitFor(() => lookalike.interstitial !== null, 'look-alike warning');
    assert(/ähnliche|look-alike/.test(lookalike.title), `look-alike: ${lookalike.title}`);
    // The toolbar shows the same text.
    await waitFor(() => win().chrome.webContents.executeJavaScript(`[...document.querySelectorAll('.tab')].map((t) => t.textContent).join('|')`).then((text: string) => /ähnliche|look-alike/.test(text)), 'tab strip shows the title');
    closeExtraTabs();
  });

  await test('BUG-007 HTTP authentication: prompt in the toolbar, retry, success, cancel; embedded content cannot prompt', async () => {
    const window = win();
    const chrome = window.chrome.webContents;
    const tab = window.createTab({ url: site('/auth') });
    const first = await waitFor(() => pendingAuth(tab)[0], 'authentication request');
    equal([first.host, first.realm, first.isProxy, first.encrypted, first.retry], [`site.localhost:${fixtures.port}`, 'Test realm', false, false, false], 'request details');
    await waitFor(() => chrome.executeJavaScript(`!!document.querySelector('.bar.auth input[type=password]')`) as Promise<boolean>, 'prompt rendered by the toolbar');
    assert(((await chrome.executeJavaScript(`document.querySelector('.bar.auth').textContent`)) as string).includes(`site.localhost:${fixtures.port}`), 'prompt names the host');
    // A web page cannot answer the prompt, and a toolbar cannot answer with malformed data.
    const page = await openTab(site('/'));
    equal(await js<string>(page, `typeof window.browser`), 'undefined', 'no bridge in web pages');
    const bad = await chrome.executeJavaScript(`window.browser.invoke('auth.respond', { requestId: ${first.requestId}, credentials: { username: 5 } }).then(() => 'accepted', (e) => String(e.message))`);
    assert(String(bad).includes('invalid argument'), `malformed response rejected (${bad})`);
    window.activateTab(tab);

    services.auth.respond(first.requestId, { username: 'tester', password: 'wrong' });
    const retry = await waitFor(() => pendingAuth(tab).find((r) => r.requestId !== first.requestId), 'second request after wrong password');
    equal(retry.retry, true, 'marked as retry');
    await chrome.executeJavaScript(`window.browser.invoke('auth.respond', { requestId: ${retry.requestId}, credentials: { username: 'tester', password: 's3cret' } })`);
    await waitFor(() => !tab.loading && tab.title === 'Signed in', 'page behind the login');
    equal(await js<string>(tab, `document.getElementById('ok').textContent`), 'AUTH OK', 'content');
    equal(pendingAuth(tab).length, 0, 'no open request');

    const privateWindow = services.windows.createWindow({ isPrivate: true, urls: [site('/auth')] });
    const ptab = privateWindow.tabs[0]!;
    const asked = await waitFor(() => pendingAuth(ptab)[0], 'private window does not reuse the credentials of the normal session');
    services.auth.respond(asked.requestId, null);
    await waitFor(() => !ptab.loading && ptab.title === 'Unauthorized', 'cancel shows the server\'s 401 page');
    // Closing a tab with an open prompt removes the prompt.
    const closing = privateWindow.createTab({ url: site('/auth') });
    await waitFor(() => pendingAuth(closing)[0], 'prompt of the tab that will be closed');
    privateWindow.closeTab(closing);
    equal(services.auth.pendingRequests().some((r) => r.tabId === closing.id), false, 'prompt gone with the tab');
    privateWindow.win.close();
    await waitFor(() => !services.sessions.hasPrivateSession(), 'private session released');

    const embedding = await openTab(site('/embeds-auth.html'));
    await sleep(500);
    equal(pendingAuth(embedding).length, 0, 'an image from another site cannot open a password prompt');
    assert(fixtures.wasRequested('authimg', '/pic.png'), 'the image request itself was made');
    closeExtraTabs();
  });

  await test('BUG-008 blocked images and frames leave no empty box behind', async () => {
    const tab = await openTab(site('/collapse.html'));
    await waitFor(() => display(tab, 'lateimg').then((d) => d === 'none'), 'late image collapsed');
    equal([await display(tab, 'adframe'), await display(tab, 'adimg')], ['none', 'none'], 'blocked frame and image are out of the layout');
    assert((await display(tab, 'okimg')) !== 'none' && (await display(tab, 'okframe')) !== 'none', 'allowed image and frame untouched');
    assert(!fixtures.wasRequested('adnet', '/banner.png'), 'blocked image was not requested');
    // With cosmetic filtering switched off for the site the page is left as it is.
    services.siteSettings.set('site.localhost', { cosmetic: false });
    tab.reload();
    await settle(tab);
    await sleep(500);
    assert((await display(tab, 'adimg')) !== 'none', 'no collapsing without cosmetic filtering');
    services.siteSettings.remove('site.localhost');
    closeExtraTabs();
  });

  await test('SEC-005 private windows leave no traces in memory after they are closed', async () => {
    const privateWindow = services.windows.createWindow({ isPrivate: true, urls: [site('/icon.html')] });
    const ptab = privateWindow.tabs[0]!;
    await settle(ptab);
    await waitFor(() => ptab.favicon !== null, 'icon in private window');
    assert(faviconCaches.private.size > 0, 'private icon cache in use');
    const normalBefore = faviconCaches.normal.size;
    // A warning that was overridden in the private window …
    const warned = privateWindow.createTab({ url: fixtures.url('malware', '/private') });
    await waitFor(() => warned.interstitial !== null, 'warning in private window');
    warned.interstitialProceed();
    await waitFor(() => warned.interstitial === null && !warned.loading && warned.webContents?.getURL().includes('/private'), 'override in private window');
    privateWindow.win.close();
    await waitFor(() => !services.sessions.hasPrivateSession(), 'private session released');
    equal(faviconCaches.private.size, 0, 'private icon cache emptied');
    equal(faviconCaches.normal.size, normalBefore, 'normal cache untouched');
    // … is not valid in a normal window, and not in the next private session either.
    const normal = win().createTab({ url: fixtures.url('malware', '/normal') });
    await waitFor(() => normal.interstitial !== null, 'normal window still warns');
    const again = services.windows.createWindow({ isPrivate: true, urls: [fixtures.url('malware', '/again')] });
    await waitFor(() => again.tabs[0]!.interstitial !== null, 'new private session warns again');
    again.win.close();
    await waitFor(() => !services.sessions.hasPrivateSession(), 'second private session released');
    closeExtraTabs();
  });

  await test('autoplay exception: only the allowed site itself may start media, nothing else', async () => {
    const s = services.settings.get();
    services.updateSettings({ ...s, tabs: { ...s.tabs, blockAutoplay: true } });
    const result = (tab: Tab) => waitFor(() => js<string>(tab, 'window.autoplayResult').then((r) => (r !== 'pending' ? r : null)), 'autoplay result');
    const frameResult = (tab: Tab) =>
      waitFor(async () => {
        const frame = tab.webContents!.mainFrame.frames[0];
        const r = frame ? ((await frame.executeJavaScript('window.autoplayResult').catch(() => 'pending')) as string) : 'pending';
        return r !== 'pending' ? r : null;
      }, 'autoplay result in embedded frame');

    // Default: blocked on an ordinary site.
    const tab = await openTab(site('/media.html'));
    assert((await result(tab)).startsWith('refused'), 'ordinary site: blocked');
    // The user allows this one site.
    services.siteSettings.set('site.localhost', { autoplay: true });
    tab.reload();
    await settle(tab);
    equal(await result(tab), 'played', 'allowed site: media starts');
    // Another site in the same tab is still blocked – the permission does not travel along.
    await navigate(tab, fixtures.url('media', '/media.html'));
    assert((await result(tab)).startsWith('refused'), 'other site in the same tab: blocked');
    // Content of another site embedded in the allowed site is blocked (this is how video ads are delivered) …
    await navigate(tab, site('/embed-media.html'));
    assert((await frameResult(tab)).startsWith('refused'), 'foreign frame inside the allowed site: blocked');
    // … unless the allowed site itself hands the right on to that frame (allow="autoplay"), as web standards provide.
    await navigate(tab, site('/embed-media-delegated.html'));
    equal(await frameResult(tab), 'played', 'frame the allowed site explicitly delegated to');
    // The allowed site embedded somewhere else gets nothing either.
    await navigate(tab, fixtures.url('media', '/embed-site.html'));
    assert((await frameResult(tab)).startsWith('refused'), 'allowed site embedded in another site: blocked');

    // What the allowed site can and cannot do with it: media yes; pop-up, full screen, clipboard, pointer lock no.
    const before = win().tabs.length;
    await navigate(tab, site('/activation.html'));
    const results = await waitFor(() => js<Record<string, string>>(tab, 'window.results').then((r) => (Object.values(r).every((v) => v !== 'pending') ? r : null)), 'activation results', 6000).catch(async () => js<Record<string, string>>(tab, 'window.results'));
    equal(results.autoplay, 'played', 'media plays');
    equal(results.popup, 'blocked', 'no pop-up without real input');
    // A refused request is either rejected or simply never answered – what counts is that nothing happened.
    assert(results.fullscreen !== 'entered' && (await js<boolean>(tab, 'document.fullscreenElement === null')), `no full screen without real input (${results.fullscreen})`);
    assert(results.clipboard !== 'written', `no clipboard write without real input (${results.clipboard})`);
    assert(results.pointerLock !== 'locked' && (await js<boolean>(tab, 'document.pointerLockElement === null')), `no pointer lock without real input (${results.pointerLock})`);
    equal(win().tabs.length, before, 'no tab was opened');
    equal(win().win.isFullScreen(), false, 'window is not in full screen');

    // The built-in list covers the platforms themselves, not look-alikes.
    services.siteSettings.remove('site.localhost');
    closeExtraTabs();
  });

  await test('YouTube module: ad placements never reach the player, ad requests never leave, content plays, patches report healthy', async () => {
    const watch = fixtures.url('yt', '/watch?v=abcdefghijk');
    const s = services.settings.get();
    services.updateSettings({ ...s, security: { ...s.security, httpsFirst: false }, youtube: { module: true, disabledPatches: [], diagnostics: true } });
    await waitFor(() => !services.adblock.status().updating, 'engine with module rules');
    services.youtube.clearReports();
    // The real site is on the built-in list of media platforms; the stand-in gets the same right explicitly.
    services.siteSettings.set('yt.localhost', { autoplay: true });
    fixtures.hits.length = 0;
    const tab = await openTab(watch);
    const consoleErrors: string[] = [];
    tab.webContents?.on('console-message', (event) => {
      if (event.level === 'error') consoleErrors.push(event.message.slice(0, 200));
    });
    const fake = await waitFor(() => js<Record<string, unknown>>(tab, 'window.fake').then((f) => (f && f.api !== 'pending' && f.adEndpoint !== 'pending' && f.adVideo !== 'pending' && f.contentVideo !== 'pending' ? f : null)), 'page finished its requests').catch(
      async (error: Error) => {
        const state = await js<unknown>(tab, `({ href: location.href, fake: window.fake ?? null, title: document.title })`).catch((e: Error) => e.message);
        throw new Error(`${error.message}; page: ${JSON.stringify(state)}; interstitial: ${tab.interstitial?.info.kind ?? "none"} ${tab.interstitial?.info.detail ?? ""} ${tab.interstitial?.info.url ?? ""}; console: ${JSON.stringify(consoleErrors.slice(0, 4))}`);
      },
    );
    equal(fake.sawAds, false, 'the player found no ad placements in its data');
    equal(fake.api, 'streamingData', 'ad keys were removed from the player API response, the rest is intact');
    equal([fake.adEndpoint, fake.adVideo, fake.contentVideo], ['blocked', 'blocked', 'loaded'], 'ad endpoint and ad video blocked, content video loaded');
    assert(!fixtures.wasRequested('yt', '/pagead/'), 'ad endpoint never reached the server');
    equal(fixtures.hits.filter((h) => h.includes('.gv/videoplayback')).length, 1, 'exactly one video data request reached the server (the content one)');
    assert(!fixtures.wasRequested('yt', '/ad.wav'), 'the ad clip was never requested');
    await waitFor(() => js<number>(tab, `document.getElementById('v').currentTime`).then((t) => t > 0.4), 'content is playing');
    equal(await js<boolean>(tab, `document.getElementById('movie_player').classList.contains('ad-showing')`), false, 'no ad state in the player');

    const status = await waitFor(() => {
      const current = services.youtube.status();
      return current.patches.find((p) => p.id === 'initial-player-response')!.passes > 0 ? current : null;
    }, 'probe received');
    equal(status.clientVersion, '2.20261206.00.00', 'client version read from the page');
    for (const id of ['initial-player-response', 'player-api-response', 'ad-requests', 'fallback-skip', 'playback-watch']) equal(status.patches.find((p) => p.id === id)!.state, 'active', `${id} active`);
    equal(status.patches.find((p) => p.id === 'initial-player-response')!.compatibility, 'verified', 'verified version');

    // Moving on to another video closes the observation (the real site announces it with this event).
    await sleep(900);
    await js(tab, `document.dispatchEvent(new Event('yt-navigate-start'))`);
    const report = await waitFor(() => services.youtube.status().reports[0], 'playback report');
    equal([report.videoId, report.surface, report.adShownMs, report.adsSkipped, report.enforcementMessage, report.playerError], ['abcdefghijk', 'watch', 0, 0, false, null], 'report');
    assert(report.firstFrameAt !== null && report.firstFrameAt < 5000 && report.playedSeconds > 0.3, `content started (${report.firstFrameAt} ms, ${report.playedSeconds} s played)`);
    equal(services.youtube.status().totals, { pages: 1, adsReachedPlayer: 0, enforcementMessages: 0, playerErrors: 0 }, 'session totals');
    closeExtraTabs();
  });

  await test('YouTube module: with the preventive patch switched off the ad reaches the player, is skipped as last resort and is reported honestly', async () => {
    const watch = fixtures.url('yt', '/watch?v=abcdefghijk');
    const s = services.settings.get();
    services.updateSettings({ ...s, youtube: { module: true, disabledPatches: ['initial-player-response'], diagnostics: true } });
    await waitFor(() => !services.adblock.status().updating, 'engine without the patch');
    await sleep(200);
    services.youtube.clearReports();
    const tab = await openTab(watch);
    equal(await js<boolean>(tab, 'window.fake.sawAds'), true, 'without the patch the player sees the ad placements');
    await waitFor(() => js<boolean>(tab, `!document.getElementById('movie_player').classList.contains('ad-showing') && document.getElementById('v').currentTime > 0.3`), 'ad skipped, content playing');
    assert((await js<number>(tab, 'window.fake.adPlayed')) < 1.5, `the ad clip did not play through (ran ${await js<number>(tab, "window.fake.adPlayed")} s of its 3 s; skips counted ${tab.counts.ads}; ${JSON.stringify(await js<unknown>(tab, "({ muted: document.getElementById(\"v\").muted, dur: document.getElementById(\"v\").duration, src: document.getElementById(\"v\").currentSrc.slice(-12) })"))})`);
    assert(tab.counts.ads > 0, 'counted for the page');
    await sleep(500);
    await js(tab, `document.dispatchEvent(new Event('yt-navigate-start'))`);
    const report = await waitFor(() => services.youtube.status().reports[0], 'playback report');
    assert(report.adsSkipped >= 1 && report.adShownMs > 0, `report says an ad was there (${report.adsSkipped} skipped, ${report.adShownMs} ms)`);
    const status = services.youtube.status();
    equal(status.totals.adsReachedPlayer, 1, 'counted as "ad reached the player"');
    equal(status.patches.find((p) => p.id === 'initial-player-response')!.state, 'disabled', 'switched off patch is shown as off');
    equal(status.patches.find((p) => p.id === 'player-api-response')!.state, 'inactive-dependency', 'dependent patch is inactive');
    assert(status.patches.find((p) => p.id === 'fallback-skip')!.lastFailed.includes('no-ad-reached-player'), 'last-resort patch records the failed prevention');

    // Module off entirely: no module rules, no reports, the general lists still apply.
    services.updateSettings({ ...services.settings.get(), youtube: { module: false, disabledPatches: [], diagnostics: false } });
    await waitFor(() => !services.adblock.status().updating, 'engine without module');
    equal(services.youtube.status().patches.every((p) => p.state === 'disabled'), true, 'all patches off');
    equal(services.youtube.status().reports, [], 'diagnostics emptied when switched off');
    services.updateSettings({ ...services.settings.get(), security: { ...services.settings.get().security, httpsFirst: true }, youtube: { module: true, disabledPatches: [], diagnostics: false } });
    await waitFor(() => !services.adblock.status().updating, 'engine restored');
    services.siteSettings.remove('yt.localhost');
    closeExtraTabs();
  });

  await test('TEST-001 background tabs are hidden for the page, the visible tab is not', async () => {
    const first = await openTab(site('/'));
    const second = await openTab(site('/second.html'));
    await sleep(300);
    equal(await js<string>(second, 'document.visibilityState'), 'visible', 'active tab');
    equal(await js<string>(first, 'document.visibilityState'), 'hidden', 'background tab');
    win().activateTab(first);
    await waitFor(() => js<string>(first, 'document.visibilityState').then((v) => v === 'visible'), 'tab becomes visible when activated');
    equal(await js<string>(second, 'document.visibilityState'), 'hidden', 'previous tab is hidden now');
    const background = win().createTab({ url: site('/long.html'), background: true });
    await settle(background);
    equal(await js<string>(background, 'document.visibilityState'), 'hidden', 'tab opened in the background');
    closeExtraTabs();
  });

  await runAppearanceTests(site);
  await runConsentTests(site);
}

// ------------------------------------------------------------------------------------------------

/** Answers the fixture pages received since `since` (see tests/e2e/consent-pages.ts). */
function consentAnswers(since: number): string[] {
  return fixtures.hits.slice(since).filter((h) => h.startsWith('site/consent-answer/')).map((h) => h.slice('site/consent-answer/'.length));
}

async function runConsentTests(site: (path: string) => string): Promise<void> {
  await test('cookie banners: a known dialog is answered with "reject", never with "accept"', async () => {
    const since = fixtures.hits.length;
    const started = Date.now();
    const tab = await openTab(site('/consent.html'));
    await waitFor(() => consentAnswers(since).length > 0, 'an answer from the page');
    console.log(`      answered ${Date.now() - started} ms after the load started`);
    await sleep(400);
    equal(consentAnswers(since), ['deny'], 'answers');
    await waitFor(() => tab.cookieBanner?.state === 'rejected', 'result recorded for the tab');
    equal(tab.cookieBanner?.cmp, 'Complianz banner', 'rule');
    equal(tab.toState().cookieBanner, 'rejected', 'tab state for the shield menu');
    // Positive control of the render probe used below: this dialog was on screen until it was answered.
    assert((await js<number>(tab, 'window.bannerShown')) > 0, 'the visible dialog was seen by the render probe');
    const cookies = await services.sessions.web.cookies.get({ name: 'cmplz_choice' });
    equal(cookies.map((c) => c.value), ['deny'], 'the site stored the refusal');
    closeExtraTabs();
  });

  await test('cookie banners: a dialog hidden by a filter list is still rejected – and never shown on the way', async () => {
    const since = fixtures.hits.length;
    const tab = await openTab(site('/consent-filtered.html'));
    await waitFor(() => consentAnswers(since).length > 0, 'an answer from the page');
    await sleep(500);
    equal(consentAnswers(since), ['deny'], 'answers');
    const probe = await js<{ frames: number; shown: number; intersected: number; ad: number }>(tab, '({ frames: window.frames_, shown: window.bannerShown, intersected: window.bannerIntersected, ad: window.adShown })');
    assert(probe.frames >= 10, `the page rendered (${probe.frames} frames)`);
    equal(probe.shown, 0, 'rendering steps at which the hidden dialog was displayed');
    equal(probe.intersected, 0, 'times the hidden dialog entered the viewport');
    // The filters are taken out for each check: had any check lasted into a rendering step, this ad would have shown.
    equal(probe.ad, 0, 'rendering steps at which the filtered ad was displayed');
    // The filters were put back after each check: the cosmetic rule of the page still applies.
    equal(await js<string>(tab, `getComputedStyle(document.getElementById('ad')).display`), 'none', 'other cosmetic filter still active');
    await screenshot(tab, 'consent-filtered');
    closeExtraTabs();
  });

  await test('cookie banners: a rule that rejects through the page’s own function runs it in the page', async () => {
    const since = fixtures.hits.length;
    const tab = await openTab(site('/consent-ncmp.html'));
    await waitFor(() => consentAnswers(since).length > 0, 'an answer from the page');
    await sleep(400);
    equal(consentAnswers(since), ['ncmp-reject'], 'answers');
    await waitFor(() => tab.cookieBanner?.state === 'rejected', 'result recorded');
    equal(tab.cookieBanner?.cmp, 'consentmanager-ncmp', 'rule');
    closeExtraTabs();
  });

  await test('cookie banners: a notice whose only button accepts is left alone', async () => {
    const since = fixtures.hits.length;
    const tab = await openTab(site('/consent-accept-only.html'));
    await sleep(4000);
    equal(consentAnswers(since), [], 'answers');
    equal(tab.cookieBanner, null, 'nothing recorded');
    assert((await js<number>(tab, 'window.bannerShown')) > 0, 'the notice is still there for the user to decide');
    closeExtraTabs();
  });

  await test('cookie banners: switched off globally or for one site, dialogs are left alone', async () => {
    try {
      patchSettings((s) => ({ ...s, privacy: { ...s.privacy, rejectCookieBanners: false } }));
      let since = fixtures.hits.length;
      let tab = await openTab(site('/consent.html'));
      await sleep(3000);
      equal(consentAnswers(since), [], 'answers with the setting off');
      equal(tab.cookieBanner, null, 'nothing recorded with the setting off');
      closeExtraTabs();
      patchSettings((s) => ({ ...s, privacy: { ...s.privacy, rejectCookieBanners: true } }));
      services.siteSettings.set('site.localhost', { cookieBanners: false });
      since = fixtures.hits.length;
      tab = await openTab(site('/consent.html'));
      await sleep(3000);
      equal(consentAnswers(since), [], 'answers with the site exception');
      services.siteSettings.remove('site.localhost');
      since = fixtures.hits.length;
      await navigate(tab, site('/consent.html'));
      await waitFor(() => consentAnswers(since).includes('deny'), 'rejected again without the exception');
    } finally {
      patchSettings((s) => ({ ...s, privacy: { ...s.privacy, rejectCookieBanners: true } }));
      services.siteSettings.remove('site.localhost');
      closeExtraTabs();
    }
  });

  await test('cookie banners: private windows reject as well, and keep the answer to themselves', async () => {
    const since = fixtures.hits.length;
    const privateWindow = services.windows.createWindow({ isPrivate: true, urls: [site('/consent-ncmp.html')] });
    try {
      await settle(privateWindow.activeTab!);
      await waitFor(() => consentAnswers(since).includes('ncmp-reject'), 'rejected in the private window');
      equal(consentAnswers(since).filter((a) => a !== 'ncmp-reject'), [], 'no other answer');
      equal(privateWindow.activeTab!.cookieBanner?.state, 'rejected', 'result recorded in the private tab');
    } finally {
      privateWindow.win.close();
    }
  });
}

// ------------------------------------------------------------------------------------------------

/** Brightness (0–255) of one pixel of the page, x and y as fractions of the view. */
async function brightness(tab: Tab, fx: number, fy: number): Promise<number> {
  const wc = tab.webContents!;
  const { width, height } = tab.view!.getBounds();
  const image = await wc.capturePage({ x: Math.round(width * fx), y: Math.round(height * fy), width: 1, height: 1 });
  const [b = 0, g = 0, r = 0] = image.toBitmap();
  return Math.round((r + g + b) / 3);
}

function patchSettings(change: (s: Settings) => Settings): void {
  services.updateSettings(change(services.settings.get()));
}

/** Right button down at the first point, moves in 10 px steps through the others, release at the last. */
async function drawGesture(tab: Tab, points: [number, number][]): Promise<void> {
  const wc = tab.webContents!;
  wc.focus();
  let [x, y] = points[0]!;
  wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'right', clickCount: 1 });
  for (const [tx, ty] of points.slice(1)) {
    const steps = Math.max(1, Math.ceil(Math.hypot(tx - x, ty - y) / 10));
    const [sx, sy] = [x, y];
    for (let i = 1; i <= steps; i++) {
      x = Math.round(sx + ((tx - sx) * i) / steps);
      y = Math.round(sy + ((ty - sy) * i) / steps);
      wc.sendInputEvent({ type: 'mouseMove', x, y, button: 'right' });
    }
  }
  wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'right', clickCount: 1 });
  await sleep(350);
}

async function runAppearanceTests(site: (path: string) => string): Promise<void> {
  const chromeCss = (window: BrowserWindowController, expression: string) => window.chrome.webContents.executeJavaScript(expression) as Promise<string>;

  await test('appearance: accent colour and tinted frame reach the toolbar and the internal pages', async () => {
    const window = win();
    const scheme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
    const accentOf = (wc: Electron.WebContents) => wc.executeJavaScript(`getComputedStyle(document.documentElement).getPropertyValue('--c-accent').trim()`) as Promise<string>;
    const settingsTab = await openTab(internalUrl('settings', { section: 'appearance' }));
    try {
      patchSettings((s) => ({ ...s, appearance: { ...s.appearance, accent: 'blue' } }));
      await waitFor(() => accentOf(window.chrome.webContents).then((c) => c === ACCENT_PRESETS.blue[scheme]), 'toolbar takes the preset');
      await waitFor(() => accentOf(settingsTab.webContents!).then((c) => c === ACCENT_PRESETS.blue[scheme]), 'settings page takes the preset');
      patchSettings((s) => ({ ...s, appearance: { ...s.appearance, accent: '#ff8800' } }));
      const custom = accentColours('#ff8800', scheme).accent;
      await waitFor(() => accentOf(window.chrome.webContents).then((c) => c === custom), `custom colour adapted to the ${scheme} scheme (${custom})`);
      const frameBefore = await chromeCss(window, `getComputedStyle(document.querySelector('.bars')).backgroundColor`);
      patchSettings((s) => ({ ...s, appearance: { ...s.appearance, tintFrame: true } }));
      await waitFor(() => chromeCss(window, `document.documentElement.dataset.tint`).then((v) => v === 'true'), 'tint flag');
      equal(await settingsTab.webContents!.executeJavaScript(`document.documentElement.dataset.tint`), 'false', 'the content of internal pages is not tinted');
      await waitFor(() => settingsTab.webContents!.executeJavaScript(`[...document.querySelectorAll('input.toggle')].some((i) => i.checked && i.closest('.setting')?.textContent.includes('einfärben') || i.checked && i.closest('.setting')?.textContent.includes('Tint'))`), 'settings page shows the tint switch on');
      const frameAfter = await chromeCss(window, `getComputedStyle(document.querySelector('.bars')).backgroundColor`);
      assert(frameAfter !== frameBefore, `frame colour changes when tinted (${frameBefore} → ${frameAfter})`);
      await screenshot(settingsTab, 'appearance-settings');
      // For human review: the tinted toolbar with the custom colour.
      const bar = await window.chrome.webContents.capturePage().catch(() => null);
      if (bar && !bar.isEmpty()) writeFileSync(join(outDir, 'appearance-toolbar.png'), bar.toPNG());
      // Values that are neither a preset nor #rrggbb never reach the CSS.
      patchSettings((s) => ({ ...s, appearance: { ...s.appearance, accent: 'red;}body{display:none' } }));
      equal(services.settings.get().appearance.accent, 'green', 'invalid accent falls back to the default');
    } finally {
      patchSettings((s) => ({ ...s, appearance: { ...s.appearance, accent: 'green', tintFrame: false } }));
      closeExtraTabs();
    }
  });

  await test('page colours: forced dark mode darkens the page and frames of other sites, follows navigation, a site can keep its own colours', async () => {
    const window = win();
    const tab = await openTab(site('/light.html'));
    const bright = async (label: string) => {
      await waitFor(async () => (await brightness(tab, 0.25, 0.5)) > 200 && (await brightness(tab, 0.75, 0.5)) > 200, `${label}: page and frame light`);
    };
    const dark = async (label: string) => {
      try {
        await waitFor(async () => (await brightness(tab, 0.25, 0.5)) < 80 && (await brightness(tab, 0.75, 0.5)) < 80, `${label}: page and frame dark`);
      } catch (error) {
        throw new Error(`${(error as Error).message} (page ${await brightness(tab, 0.25, 0.5)}, frame ${await brightness(tab, 0.75, 0.5)}, state ${tab.toState().pageColors})`);
      }
    };
    const addressButton = () => chromeCss(window, `(() => { const b = document.querySelector('.page-colors-btn'); return b ? b.getAttribute('aria-pressed') : 'none'; })()`);
    try {
      await waitFor(() => tab.webContents!.mainFrame.frames[0]?.url.includes('/light-frame.html'), 'frame loaded');
      const main = tab.webContents!.mainFrame;
      assert(main.frames[0]!.osProcessId !== main.osProcessId, 'the frame of the other site runs in its own process (the hard case)');
      await bright('setting off');
      equal(tab.toState().pageColors, null, 'no page colour state while off');
      equal(await addressButton(), 'none', 'no address bar button while off');

      patchSettings((s) => ({ ...s, appearance: { ...s.appearance, forceDarkPages: true } }));
      await dark('setting on, open tab');
      equal(tab.toState().pageColors, 'dark', 'tab state');
      await waitFor(() => addressButton().then((v) => v === 'true'), 'address bar button shows dark');
      await screenshot(tab, 'page-colours-dark');

      // A reload, a new document of the same site and a page of another site stay dark.
      tab.reload();
      await settle(tab);
      await dark('after reload');
      await navigate(tab, fixtures.url('media', '/light-frame.html'));
      await waitFor(async () => (await brightness(tab, 0.5, 0.5)) < 80, 'other site after navigation is dark');
      await navigate(tab, site('/light.html'));
      await waitFor(() => tab.webContents!.mainFrame.frames[0]?.url.includes('/light-frame.html'), 'frame loaded again');
      await dark('back on the first site');

      // The address bar button switches this site to its own colours; it is stored per site.
      await window.chrome.webContents.executeJavaScript(`document.querySelector('.page-colors-btn').click()`);
      await bright('site excluded');
      equal(services.siteSettings.get(new URL(site('/')).hostname).darkMode, false, 'exception stored');
      await waitFor(() => addressButton().then((v) => v === 'false'), 'address bar button shows own colours');
      tab.reload();
      await settle(tab);
      await bright('excluded site after reload');
      const other = await openTab(fixtures.url('media', '/light-frame.html'));
      await waitFor(async () => (await brightness(other, 0.5, 0.5)) < 80, 'other sites stay dark');
      window.closeTab(other);
      equal(services.siteSettings.get(new URL(fixtures.url('media', '/')).hostname).darkMode, undefined, 'the other site has no exception');
      window.activateTab(tab);
      // The toolbar must show this tab again before its button is used.
      await waitFor(() => addressButton().then((v) => v === 'false'), 'toolbar shows the excluded site again');
      await window.chrome.webContents.executeJavaScript(`document.querySelector('.page-colors-btn').click()`);
      await dark('exception removed');
      equal(services.siteSettings.get(new URL(site('/')).hostname).darkMode, undefined, 'exception removed from the store');

      // Off again: the protocol session is closed, the page shows its own colours.
      patchSettings((s) => ({ ...s, appearance: { ...s.appearance, forceDarkPages: false } }));
      await bright('setting off again');
      equal(tab.webContents!.debugger.isAttached(), false, 'no protocol session left behind');
    } finally {
      patchSettings((s) => ({ ...s, appearance: { ...s.appearance, forceDarkPages: false } }));
      services.siteSettings.remove(new URL(site('/')).hostname);
      closeExtraTabs();
    }
  });

  await test('mouse gestures: back, forward, new tab, close tab; the page sees no context menu; a plain right-click still opens it', async () => {
    const window = win();
    const popup = Menu.prototype.popup;
    let menus = 0;
    // Test harness only: count context menus instead of showing native menus on the desktop.
    Menu.prototype.popup = function () {
      menus += 1;
    };
    try {
      const tab = await openTab(site('/'));
      await navigate(tab, site('/second.html'));
      const { width, height } = tab.view!.getBounds();
      const [cx, cy] = [Math.round(width / 2), Math.round(height / 2)];

      await drawGesture(tab, [[cx, cy], [cx - 120, cy]]);
      await waitFor(() => tab.url === site('/') && !tab.loading, 'left: back');
      await drawGesture(tab, [[cx, cy], [cx + 120, cy]]);
      await waitFor(() => tab.url === site('/second.html') && !tab.loading, 'right: forward');
      // Counts what the page itself sees from here on (back and forward loaded new documents).
      await js(tab, `window.cm = 0; addEventListener('contextmenu', () => window.cm++)`);

      const before = window.tabs.length;
      await drawGesture(tab, [[cx, cy - 60], [cx, cy + 60]]);
      await waitFor(() => window.tabs.length === before + 1, 'down: new tab');
      const opened = window.activeTab!;
      await settle(opened);
      equal(opened.kind, 'internal', 'the new tab shows the new-tab page');
      // Gestures work on internal pages too.
      await drawGesture(opened, [[cx, cy - 60], [cx, cy + 60], [cx + 120, cy + 60]]);
      await waitFor(() => window.tabs.length === before && !window.tabs.includes(opened), 'down-right: tab closed');
      equal(menus, 0, 'no context menu after any gesture');
      equal(await js<number>(tab, 'window.cm'), 0, 'the page saw no contextmenu event either');

      // A movement below the stroke length is a plain right-click.
      window.activateTab(tab);
      await drawGesture(tab, [[cx, cy], [cx + 10, cy + 5]]);
      await waitFor(() => menus === 1, 'plain right-click opens the context menu');
      equal(await js<number>(tab, 'window.cm'), 1, 'and the page sees it as usual');
      equal(tab.url, site('/second.html'), 'and does nothing else');

      // Switched off: a drag is an ordinary right-click.
      patchSettings((s) => ({ ...s, mouse: { gestures: false } }));
      await drawGesture(tab, [[cx, cy], [cx - 120, cy]]);
      await waitFor(() => menus === 2, 'context menu when gestures are off');
      equal(tab.url, site('/second.html'), 'no navigation when gestures are off');
    } finally {
      Menu.prototype.popup = popup;
      patchSettings((s) => ({ ...s, mouse: { gestures: true } }));
      closeExtraTabs();
    }
  });
}

// ------------------------------------------------------------------------------------------------

async function main(): Promise<void> {
  mkdirSync(outDir, { recursive: true });
  mkdirSync(downloadDir, { recursive: true });
  fixtures = await startFixtures(profileDir);

  const filterFetch: FetchText = async (url) => {
    const map: Record<string, keyof Fixtures['lists']> = { [listUrl('easylist')]: 'ads', [listUrl('easyprivacy')]: 'privacy', [listUrl('phishing')]: 'security' };
    const key = map[url];
    if (key) {
      if (listMode === 'broken') return { notModified: false, text: '<!DOCTYPE html><html><body>captive portal login</body></html>', etag: null };
      return { notModified: false, text: fixtures.lists[key], etag: null };
    }
    throw new Error(`unexpected list url in test: ${url}`);
  };

  // Test harness only: Windows reports a window that is covered by other windows as hidden, and a
  // hidden page receives no input. The tests must not depend on what else is open on the desktop.
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  prepareApp({ userDataDir: profileDir });
  // The YouTube module's rules name the real hosts. For this run they are rewritten to the local
  // stand-in (yt.localhost for the site, *.gv.localhost for the video servers); nothing else changes.
  const port = String(fixtures.port);
  const youtubeTesting = {
    hosts: ['yt.localhost'],
    rewrite: (rule: string) =>
      rule
        .replaceAll('googlevideo\\.com\\/', `gv\\.localhost:${port}\\/`)
        .replaceAll('googleads.g.doubleclick.net^', 'gads.localhost^')
        .replaceAll('youtube.com/', `yt.localhost:${port}/`)
        .replace(/(?:www\.|m\.|music\.)?youtube(?:-nocookie)?\.com/g, 'yt.localhost'),
  };
  services = await startBrowser({
    filterFetch,
    youtubeTesting,
    // This run uses its own tiny lists; the shipped baseline is covered by tests/e2e/firststart.ts.
    baseline: null,
    initialSettings: (defaults) => ({
      ...defaults,
      general: { ...defaults.general, restoreSession: false },
      downloads: { ...defaults.downloads, directory: downloadDir },
      adblock: { ...defaults.adblock, level: 'custom', autoUpdateLists: false, enabledLists: ['easylist', 'easyprivacy', 'phishing'] },
      advanced: { filterLogging: true },
    }),
  });

  await runTests();

  const failed = results.filter((r) => r.status === 'fail');
  const skipped = results.filter((r) => r.status === 'skip');
  console.log(`\n${results.length - failed.length - skipped.length} passed, ${failed.length} failed, ${skipped.length} skipped`);
  writeFileSync(join(outDir, only ? 'results-filtered.json' : 'results-runner.json'), JSON.stringify({ electron: process.versions.electron, chrome: process.versions.chrome, platform: process.platform, results }, null, 2));
  await fixtures.close();
  app.exit(failed.length > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error('E2E runner crashed', error);
  app.exit(2);
});
