/**
 * OpenNull Onion end-to-end tests, in a controlled environment: the Tor program is replaced by
 * tests/e2e/fake-tor.ts, which speaks Tor's control protocol and SOCKS5 and hosts a closed test
 * world (*.tortest, one .onion address) reachable only through its SOCKS port. Nothing here touches
 * the real Tor network.
 *
 *   ONION_PHASE  unset: the main suite | crash-1 / crash-2: browser crash with Tor running, then restart
 *   ONION_DIR    profile shared by the crash phases
 */
import { app, netLog, session as electronSession, type Session } from 'electron';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FILTER_CATALOG, type FetchText } from '@browser/filter-manager';
import { applySettingsPatch, internalUrl } from '@browser/shared';
import { prepareApp, startBrowser } from '../../apps/desktop/src/main/bootstrap.js';
import type { TorLaunch } from '../../apps/desktop/src/main/onion/onion-service.js';
import type { BrowserWindowController } from '../../apps/desktop/src/main/browser-window.js';
import type { Services } from '../../apps/desktop/src/main/services.js';
import type { Tab } from '../../apps/desktop/src/main/tab.js';
import { startFixtures, type Fixtures } from './fixtures.js';

interface Result {
  name: string;
  status: 'pass' | 'fail';
  detail: string;
  ms: number;
}
interface TorLogEntry {
  time: number;
  type: string;
  host?: string;
  atyp?: string;
  path?: string;
  signal?: string;
  pid?: number;
  owner?: number;
  reason?: string;
  cookie?: string;
  language?: string;
}

const phase = process.env.ONION_PHASE ?? '';
const outDir = join(process.cwd(), '.e2e-tmp');
const profileDir = phase ? process.env.ONION_DIR! : mkdtempSync(join(tmpdir(), 'browser-onion-'));
const torLog = join(profileDir, 'fake-tor.log');
const netLogFile = join(profileDir, 'netlog.json');
const ONION = 'abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuvwx.onion';
const results: Result[] = [];
let services!: Services;
let fixtures!: Fixtures;
let launch!: TorLaunch;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
async function waitFor<T>(probe: () => T | null | undefined | false | Promise<T | null | undefined | false>, label: string, timeout = 15_000): Promise<T> {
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
async function test(name: string, fn: () => Promise<void>): Promise<void> {
  const started = Date.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([fn(), new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('test timed out after 60 s')), 60_000)))]);
    results.push({ name, status: 'pass', detail: '', ms: Date.now() - started });
  } catch (error) {
    results.push({ name, status: 'fail', detail: error instanceof Error ? error.message : String(error), ms: Date.now() - started });
  } finally {
    clearTimeout(timer);
  }
  const last = results[results.length - 1]!;
  console.log(`${last.status === 'pass' ? 'PASS' : 'FAIL'}  ${name}${last.detail ? `  — ${last.detail}` : ''}  (${last.ms} ms)`);
}

function readTorLog(): TorLogEntry[] {
  if (!existsSync(torLog)) return [];
  return readFileSync(torLog, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as TorLogEntry);
}
/**
 * Position in the stand-in Tor's log. Entries are compared by position, never by time: the two
 * processes read the clock with different resolution on Windows (Node: about 15 ms steps).
 */
const mark = (): number => readTorLog().length;
const logSince = (position: number) => readTorLog().slice(position);
const socksSince = (position: number) => logSince(position).filter((e) => e.type === 'socks');
const leakHits = () => fixtures.hits.filter((h) => h.includes('/leak') || h.includes('onion-direct-probe'));
const fakePid = (): number => Number(readFileSync(join(profileDir, 'onion', 'fake-tor-pid'), 'utf8'));
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function onionWindows(): BrowserWindowController[] {
  return services.windows.windows.filter((w) => w.isOnion);
}
function normalWindow(): BrowserWindowController {
  const window = services.windows.windows.find((w) => w.scope === 'normal');
  if (!window) throw new Error('no normal window');
  return window;
}
async function settle(tab: Tab): Promise<void> {
  await sleep(60);
  await waitFor(() => !tab.loading, `load of ${tab.url}`);
  await sleep(60);
}
async function js<T>(tab: Tab, code: string): Promise<T> {
  const wc = tab.interstitial ? tab.interstitial.view.webContents : tab.webContents;
  if (!wc) throw new Error('tab has no contents');
  await waitFor(() => !wc.isDestroyed() && !wc.isLoading() && wc.getURL() !== '', 'contents ready for script');
  return wc.executeJavaScript(code, true) as Promise<T>;
}
async function connected(): Promise<void> {
  await services.onion.connect();
  await waitFor(() => services.onion.status().phase === 'connected', 'Tor connected');
  // The gate opens once the proxy of the open Onion session is confirmed.
  await sleep(150);
}
async function openOnionWindow(url?: string): Promise<{ window: BrowserWindowController; tab: Tab }> {
  const before = new Set(onionWindows());
  services.onion.newWindow(url);
  const window = await waitFor(() => onionWindows().find((w) => !before.has(w)), 'new Onion window');
  const tab = window.activeTab!;
  await settle(tab);
  return { window, tab };
}
async function cookieNames(target: Session): Promise<string[]> {
  return (await target.cookies.get({})).map((c) => `${c.domain}:${c.name}`);
}
/**
 * Plain-HTTP site in an Onion window: HTTPS-first tries https:// first (through Tor – the test world
 * has no TLS), then the warning page offers plain HTTP. Returns whether the warning appeared.
 */
async function loadPlainHttp(tab: Tab, url: string): Promise<boolean> {
  tab.loadUrl(url);
  const outcome = await waitFor(() => (tab.interstitial?.info.kind === 'http' ? 'warning' : !tab.loading && !tab.interstitial && tab.url === url ? 'loaded' : null), `load of ${url}`);
  if (outcome === 'warning') {
    tab.interstitialProceed();
    await waitFor(() => !tab.interstitial && !tab.loading && tab.url === url, `plain HTTP load of ${url}`);
  }
  await sleep(60);
  return outcome === 'warning';
}

/** For human review only; a failed capture never fails a test. */
async function capture(wc: Electron.WebContents | undefined, name: string): Promise<void> {
  try {
    const image = await wc?.capturePage();
    if (image && !image.isEmpty()) writeFileSync(join(outDir, `onion-${name}.png`), image.toPNG());
  } catch {
    /* not painted yet */
  }
}

/** Computed `display` of an element, read over the DevTools protocol – works with page scripts switched off. */
async function displayOf(wc: Electron.WebContents, selector: string): Promise<string> {
  wc.debugger.attach('1.3');
  try {
    await wc.debugger.sendCommand('DOM.enable');
    await wc.debugger.sendCommand('CSS.enable');
    const { root } = (await wc.debugger.sendCommand('DOM.getDocument')) as { root: { nodeId: number } };
    const { nodeId } = (await wc.debugger.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector })) as { nodeId: number };
    if (!nodeId) return 'missing';
    const { computedStyle } = (await wc.debugger.sendCommand('CSS.getComputedStyleForNode', { nodeId })) as { computedStyle: { name: string; value: string }[] };
    return computedStyle.find((p) => p.name === 'display')?.value ?? '';
  } finally {
    wc.debugger.detach();
  }
}

function closeOnionWindows(): void {
  for (const window of onionWindows()) window.win.close();
}

// ------------------------------------------------------------------------------------------------

async function connectionFailures(): Promise<void> {
  await test('failure: Tor program cannot be started → "failed", the Onion window loads nothing, no direct connection', async () => {
    const real = launch.command;
    launch.command = join(profileDir, 'no-such-tor.exe');
    try {
      const { tab } = await openOnionWindow();
      await waitFor(() => services.onion.status().phase === 'failed', 'failed state');
      assert(/^start/.test(services.onion.status().error ?? ''), `error names the start (${services.onion.status().error})`);
      tab.loadUrl('http://site.tortest/');
      await waitFor(() => tab.interstitial?.info.kind === 'onion-offline', 'offline warning page');
      tab.loadUrl(fixtures.url('site', '/onion-direct-probe'));
      await sleep(800);
      equal(leakHits(), [], 'no request reached the test server directly');
    } finally {
      launch.command = real;
      closeOnionWindows();
    }
  });

  await test('failure: control-port authentication refused → "failed", nothing loads', async () => {
    launch.env!.FAKE_TOR_MODE = 'bad-cookie';
    const start = mark();
    try {
      const { tab } = await openOnionWindow('http://site.tortest/');
      await waitFor(() => services.onion.status().phase === 'failed', 'failed state');
      assert(/^control/.test(services.onion.status().error ?? ''), `error names the control connection (${services.onion.status().error})`);
      await waitFor(() => tab.interstitial?.info.kind === 'onion-offline', 'offline warning page');
      equal(socksSince(start).length, 0, 'no SOCKS request was made');
      await waitFor(() => !alive(fakePid()), 'the refused Tor process is gone', 5000);
    } finally {
      launch.env!.FAKE_TOR_MODE = 'ok';
      closeOnionWindows();
    }
  });

  await test('failure: Tor stuck while bootstrapping → requests refused, progress shown as reported', async () => {
    launch.env!.FAKE_TOR_MODE = 'stall';
    const start = mark();
    try {
      const { window, tab } = await openOnionWindow('http://site.tortest/');
      await waitFor(() => services.onion.status().phase === 'starting' && services.onion.status().progress === 10, 'progress 10 % as reported by Tor', 8000);
      await sleep(1500);
      equal(services.onion.status().phase, 'starting', 'still starting, never "connected"');
      assert(tab.interstitial?.info.kind === 'onion-offline', 'the page was stopped');
      equal(socksSince(start).length, 0, 'no SOCKS request while bootstrapping');
      const bar = await window.chrome.webContents.executeJavaScript(`document.querySelector('.onion-bar')?.textContent ?? ''`);
      assert(String(bar).includes('10 %'), `the window shows the progress (${bar})`);
      await capture(window.chrome.webContents, 'toolbar-connecting');
      await capture(tab.interstitial?.view.webContents, 'offline-warning');
      await services.onion.disconnect();
    } finally {
      launch.env!.FAKE_TOR_MODE = 'ok';
      closeOnionWindows();
    }
  });
}

async function connectedTests(): Promise<void> {
  let window!: BrowserWindowController;
  let tab!: Tab;

  await test('connect: status follows Tor; an idle Onion window makes no network request at all', async () => {
    ({ window, tab } = await openOnionWindow());
    await connected();
    const status = services.onion.status();
    assert(status.torVersion?.startsWith('0.4.9.99-fake'), `version from Tor (${status.torVersion})`);
    assert(status.socksPort, 'SOCKS port from Tor');
    equal(status.progress, 100, 'bootstrap 100 %');
    equal(status.builtCircuits, 2, 'built circuits as reported');
    equal(tab.kind, 'internal', 'the new Onion window shows the new-tab page');
    const since = mark();
    await sleep(2500);
    equal(socksSince(since).map((e) => e.host), [], 'no connection through Tor while idle');
    equal(leakHits(), [], 'no direct connection while idle');
    const chip = await window.chrome.webContents.executeJavaScript(`document.querySelector('.onion-chip')?.textContent ?? ''`);
    assert(String(chip).includes('Onion'), `the window is marked as Onion window (${chip})`);
    await capture(window.chrome.webContents, 'toolbar-connected');
    await capture(tab.webContents ?? undefined, 'newtab');
    const panel = window.createTab({ url: internalUrl('onion') });
    await settle(panel);
    await sleep(300);
    await capture(panel.webContents ?? undefined, 'panel');
    window.closeTab(panel);
  });

  await test('routing: pages load only through the SOCKS proxy, host names go to Tor unresolved, local and direct probes never arrive', async () => {
    const since = mark();
    const warned = await loadPlainHttp(tab, 'http://site.tortest/');
    assert(warned, 'HTTPS-first tried https:// first and warned before plain HTTP');
    equal(await js<string>(tab, `document.getElementById('h').textContent`), 'hello through the stand-in Tor', 'page from the closed test world');
    const socks = socksSince(since);
    assert(socks.some((e) => e.host === 'site.tortest' && (e as { port?: number }).port === 443), 'the HTTPS attempt also went through Tor');
    const request = readTorLog().filter((e) => e.type === 'http' && e.host === 'site.tortest').pop();
    equal(request?.language, 'en-US,en;q=0.9', 'uniform language header, not the system language');
    const site = socks.find((e) => e.host === 'site.tortest');
    assert(site, 'request for site.tortest went through SOCKS');
    equal(site.atyp, 'domain', 'host name passed to Tor, not resolved locally');
    equal(socks.filter((e) => e.host?.endsWith('tortest') && e.atyp !== 'domain').length, 0, 'no locally resolved address for a test host');
    // The page's probes: loopback, *.localhost and a literal IP all went to the proxy (and were refused there).
    await waitFor(() => socksSince(since).some((e) => e.host === '127.0.0.1') && socksSince(since).some((e) => e.host === 'leak.localhost'), 'probes reached the proxy');
    equal(leakHits(), [], 'no probe reached the test server directly');
  });

  await test('user proxy: does not apply to Onion windows – they keep loading through Tor while the proxy points nowhere', async () => {
    const before = services.settings.get();
    services.updateSettings(applySettingsPatch(before, { proxy: { enabled: true, type: 'socks5', host: '127.0.0.1', port: 9 } }));
    try {
      await sleep(150);
      const since = mark();
      tab.loadUrl('http://site.tortest/?proxy-on');
      await settle(tab);
      equal(tab.interstitial?.info.kind ?? null, null, 'no error page');
      equal(await js<string>(tab, `document.getElementById('h').textContent`), 'hello through the stand-in Tor', 'page from the closed test world');
      // The test world exists only behind the stand-in Tor (an open Tor connection may be reused, so no new SOCKS entry is required).
      assert(logSince(since).some((e) => e.type === 'http' && e.host === 'site.tortest'), 'request reached the world behind Tor');
      equal(tab.webContents!.getWebRTCIPHandlingPolicy(), 'disable_non_proxied_udp', 'WebRTC policy unchanged');
    } finally {
      services.updateSettings(applySettingsPatch(services.settings.get(), { proxy: { enabled: false } }));
    }
  });

  await test('.onion: loads in the Onion window; in a normal window it is stopped without any request and offered in an Onion window', async () => {
    tab.loadUrl(`http://${ONION}/`);
    await settle(tab);
    equal(await js<string>(tab, `document.getElementById('h').textContent`), 'hello from an onion service', 'onion service page');
    equal(tab.toState().connection, 'onion', 'connection state');
    const since = mark();
    const normal = normalWindow();
    const other = normal.createTab({ url: `http://${ONION}/` });
    await waitFor(() => other.interstitial?.info.kind === 'onion-only', 'warning page in the normal window');
    equal(socksSince(since).length, 0, 'the normal window sent nothing to Tor');
    const before = onionWindows().length;
    other.interstitialProceed();
    const opened = await waitFor(() => onionWindows().length === before + 1 && onionWindows().find((w) => w !== window), 'opened in an Onion window');
    await waitFor(() => opened.activeTab?.url === `http://${ONION}/` && !opened.activeTab.loading, 'onion page in the new Onion window');
    opened.win.close();
    normal.closeTab(other);
  });

  await test('content blocker: network rule, cosmetic rule and counters work in Onion windows; the blocked host is never contacted', async () => {
    const since = mark();
    await loadPlainHttp(tab, 'http://site.tortest/');
    await waitFor(() => js<string>(tab, `getComputedStyle(document.getElementById('banner')).display`).then((d) => d === 'none'), 'cosmetic filter hides the banner');
    await waitFor(() => tab.counts.ads > 0, 'blocked ad counted');
    equal(socksSince(since).filter((e) => e.host === 'adnet.tortest').length, 0, 'ad host never contacted');
    const stats = services.stats.snapshot();
    assert(!JSON.stringify(stats).includes('tortest'), 'no persistent statistics for Onion pages');
  });

  await test('WebRTC: no ICE candidate carries an address', async () => {
    await loadPlainHttp(tab, 'http://site.tortest/webrtc');
    await waitFor(() => js<boolean>(tab, 'window.webrtcDone'), 'ICE gathering', 8000);
    const candidates = await js<string[]>(tab, 'window.candidates');
    const leaking = candidates.filter((c) => /(\d{1,3}\.){3}\d{1,3}|[0-9a-f]{1,4}(:[0-9a-f]{0,4}){2,}/i.test(c.split(' ')[4] ?? ''));
    equal(leaking, [], 'candidates with an IP address');
    const sdp = await js<string>(tab, 'window.sdp ?? ""');
    const addresses = (sdp.match(/(\d{1,3}\.){3}\d{1,3}/g) ?? []).filter((a) => a !== '0.0.0.0' && a !== '127.0.0.1');
    equal(addresses, [], 'addresses in the session description');
  });

  await test('isolation: cookies and storage of Onion, private and normal windows are separate; Onion data lives in memory only', async () => {
    await loadPlainHttp(tab, 'http://site.tortest/cookie');
    await loadPlainHttp(tab, 'http://site.tortest/storage');
    const onionSession = window.session;
    const privateWindow = services.windows.createWindow({ isPrivate: true, urls: [fixtures.url('site', '/set-cookie')] });
    await settle(privateWindow.activeTab!);
    const normal = normalWindow().createTab({ url: fixtures.url('site', '/') });
    await settle(normal);
    assert(onionSession !== privateWindow.session && onionSession !== services.sessions.web, 'three different sessions');
    equal(onionSession.getStoragePath(), null, 'Onion session stores nothing on disk');
    const onionCookies = await cookieNames(onionSession);
    assert(onionCookies.some((c) => c.endsWith(':onion_sid')), `Onion cookie present (${onionCookies})`);
    assert(!onionCookies.some((c) => c.endsWith(':sid')), 'no cookie of the private window in the Onion session');
    assert(!(await cookieNames(privateWindow.session)).some((c) => c.includes('tortest')), 'no Onion cookie in the private session');
    assert(!(await cookieNames(services.sessions.web)).some((c) => c.includes('tortest')), 'no Onion cookie in the normal session');
    equal(await normal.webContents!.executeJavaScript('localStorage.getItem("where")'), null, 'no Onion storage in the normal window');
    // Location is never granted in Onion windows, and nobody is asked.
    const geo = await js<string>(tab, `new Promise((r) => navigator.geolocation.getCurrentPosition(() => r('granted'), (e) => r('denied:' + e.code), { timeout: 3000 }))`);
    equal(geo, 'denied:1', 'geolocation refused');
    equal(services.permissions.pendingRequests().length, 0, 'no permission prompt');
    privateWindow.win.close();
    normalWindow().closeTab(normal);
  });

  await test('identity: "new circuit" signals Tor and keeps cookies; "new identity" closes the Onion windows, discards all Onion data, opens a fresh window', async () => {
    const since = mark();
    await services.onion.newCircuit();
    await waitFor(() => logSince(since).some((e) => e.type === 'signal' && e.signal === 'NEWNYM'), 'NEWNYM sent');
    assert((await cookieNames(window.session)).some((c) => c.endsWith(':onion_sid')), 'cookie kept after a new circuit');
    const oldSession = window.session;
    const oldWindows = onionWindows();
    await services.onion.newIdentity();
    await waitFor(() => oldWindows.every((w) => w.win.isDestroyed()), 'old Onion windows closed');
    const fresh = await waitFor(() => onionWindows()[0], 'fresh Onion window');
    assert(fresh.session !== oldSession, 'new session');
    // The old windows finish closing after the new one exists; that must not release the new session.
    await sleep(800);
    assert(services.sessions.current('onion') === fresh.session, 'the new session survives the old windows closing');
    equal(await cookieNames(fresh.session), [], 'no cookies in the new identity');
    equal(await cookieNames(oldSession), [], 'old Onion session emptied');
    equal(logSince(since).filter((e) => e.type === 'signal' && e.signal === 'NEWNYM').length, 2, 'NEWNYM for both actions');
    window = fresh;
    tab = fresh.activeTab!;
    await settle(tab);
    // The plain-HTTP decision of the old identity is gone as well: the warning comes again.
    assert(await loadPlainHttp(tab, 'http://site.tortest/'), 'HTTP decision forgotten with the old identity');
    const lastHttp = readTorLog().filter((e) => e.type === 'http' && e.host === 'site.tortest').pop();
    equal(lastHttp?.cookie, '', 'the site sees no old cookie');
  });

  await test('identity: "new identity" with only Onion windows open does not quit the browser', async () => {
    let quitting = false;
    const onQuit = () => (quitting = true);
    app.on('before-quit', onQuit);
    const normals = services.windows.windows.filter((w) => w.scope === 'normal');
    for (const w of normals) w.win.close();
    await waitFor(() => services.windows.windows.every((w) => w.isOnion), 'only Onion windows left');
    try {
      await services.onion.newIdentity();
      await sleep(1000);
      assert(!quitting, 'the browser did not start to quit');
      equal(onionWindows().length, 1, 'one fresh Onion window');
      window = onionWindows()[0]!;
      tab = window.activeTab!;
      await settle(tab);
    } finally {
      app.removeListener('before-quit', onQuit);
      services.windows.createWindow({ isPrivate: false });
    }
  });

  await test('check: the result is exactly what the check service answered, fetched through Tor', async () => {
    const since = mark();
    const result = await services.onion.check();
    equal([result.isTor, result.ip, result.error], [true, '203.0.113.7', null], 'check result');
    assert(socksSince(since).some((e) => e.host === 'check.tortest' && e.atyp === 'domain'), 'check went through SOCKS');
  });

  await test('settings: with JavaScript switched off, Onion pages run no script; switched on again, they do', async () => {
    const ran = () => readTorLog().filter((e) => e.type === 'http' && e.path === '/js-ran').length;
    services.updateSettings({ ...services.settings.get(), onion: { ...services.settings.get().onion, javascript: false } });
    const before = ran();
    await loadPlainHttp(tab, 'http://site.tortest/js');
    await sleep(800);
    equal(ran(), before, 'no script ran');
    services.updateSettings({ ...services.settings.get(), onion: { ...services.settings.get().onion, javascript: true } });
    await loadPlainHttp(tab, 'http://site.tortest/js');
    await waitFor(() => ran() > before, 'script runs again');
    // Normal windows are not affected by the Onion setting at any time.
    equal(services.settings.get().onion.javascript, true, 'setting restored');
  });

  await test('cookie dialogs: rejected in Onion windows too, the answer travels through Tor', async () => {
    const since = mark();
    await loadPlainHttp(tab, 'http://site.tortest/consent');
    await waitFor(() => logSince(since).some((e) => e.type === 'http' && e.path?.startsWith('/consent-answer/')), 'an answer from the page');
    await sleep(400);
    equal(logSince(since).filter((e) => e.type === 'http' && e.path?.startsWith('/consent-answer/')).map((e) => e.path), ['/consent-answer/deny'], 'answers');
    await waitFor(() => tab.cookieBanner?.state === 'rejected', 'result recorded for the Onion tab');
    equal(leakHits(), [], 'nothing reached the test machine directly');
  });

  await test('strict "display only": no cookie in either direction, no script, no web storage; earlier Onion data is deleted and open pages lose their scripts at once', async () => {
    const http = (since: number, path: string) => logSince(since).filter((e) => e.type === 'http' && e.host === 'site.tortest' && e.path === path);
    const setStrict = (strict: boolean) => services.updateSettings({ ...services.settings.get(), onion: { ...services.settings.get().onion, strict } });
    try {
      // Before: a cookie and web storage exist, and the open page runs its script.
      await loadPlainHttp(tab, 'http://site.tortest/cookie');
      await loadPlainHttp(tab, 'http://site.tortest/storage');
      assert((await cookieNames(window.session)).some((c) => c.endsWith(':onion_sid')), 'cookie stored before');
      let since = mark();
      await loadPlainHttp(tab, 'http://site.tortest/js');
      await waitFor(() => http(since, '/js-ran').length > 0, 'script runs before');

      since = mark();
      const viewBefore = tab.webContents;
      setStrict(true);
      await waitFor(() => tab.webContents !== viewBefore && tab.webContents !== null, 'the open Onion page is rebuilt at once');
      await settle(tab);
      await waitFor(() => cookieNames(window.session).then((c) => c.length === 0), 'earlier cookies deleted');
      await waitFor(() => http(since, '/js').length > 0, 'the page loads again');
      await sleep(800);
      equal(http(since, '/js-ran').length, 0, 'no script ran after switching on');

      // Cookies: a cookie in the jar is not sent, a cookie from the site is not kept.
      await window.session.cookies.set({ url: 'http://site.tortest/', name: 'planted', value: '1' });
      since = mark();
      await loadPlainHttp(tab, 'http://site.tortest/cookie');
      equal(http(since, '/cookie').map((e) => e.cookie), [''], 'Cookie header the site received');
      await window.session.cookies.remove('http://site.tortest/', 'planted');
      await sleep(200);
      equal(await cookieNames(window.session), [], 'Set-Cookie not stored');

      // The content blocker keeps working without page scripts: network rule and cosmetic rule.
      since = mark();
      await loadPlainHttp(tab, 'http://site.tortest/');
      equal(socksSince(since).filter((e) => e.host === 'adnet.tortest').length, 0, 'ad host never contacted in strict mode');
      equal(await displayOf(tab.webContents!, '#banner'), 'none', 'cosmetic filter hides the banner in strict mode');

      // No dialog handling either: there is nothing to keep an answer in.
      since = mark();
      await loadPlainHttp(tab, 'http://site.tortest/consent');
      await sleep(2500);
      equal(logSince(since).filter((e) => e.type === 'http' && e.path?.startsWith('/consent-answer/')).length, 0, 'no answer to the cookie dialog');
      equal(tab.cookieBanner, null, 'nothing recorded');

      // Storage: the page that writes it runs no script; checked from outside strict mode afterwards.
      await loadPlainHttp(tab, 'http://site.tortest/storage');
      await capture(tab.webContents ?? undefined, 'strict');
      // Switching strict mode off reloads the open page with scripts – leave the storage page first.
      await loadPlainHttp(tab, 'http://site.tortest/cookie');
    } finally {
      setStrict(false);
    }
    await settle(tab);
    const since = mark();
    await loadPlainHttp(tab, 'http://site.tortest/storage-check');
    await waitFor(() => logSince(since).some((e) => e.type === 'http' && e.path?.startsWith('/storage-value/')), 'storage check ran');
    equal(logSince(since).filter((e) => e.path?.startsWith('/storage-value/')).map((e) => e.path), ['/storage-value/none'], 'web storage after strict mode (earlier value deleted, nothing written)');
    // Off again: cookies work as before.
    await loadPlainHttp(tab, 'http://site.tortest/cookie');
    assert((await cookieNames(window.session)).some((c) => c.endsWith(':onion_sid')), 'cookies stored again once strict mode is off');
    equal(leakHits(), [], 'nothing reached the test machine directly');
  });

  await test('letterboxing: the page area is rounded to 200 × 100 px steps', async () => {
    const { width, height } = tab.view!.getBounds();
    assert(width % 200 === 0 && height % 100 === 0, `view ${width} × ${height}`);
    const inner = await js<number[]>(tab, '[innerWidth, innerHeight]');
    assert(inner[0]! % 200 === 0 && inner[1]! % 100 === 0, `page sees ${inner.join(' × ')}`);
  });

  await test('crash: a renderer crash in an Onion tab is contained and the tab loads through Tor again', async () => {
    await loadPlainHttp(tab, 'http://site.tortest/');
    tab.webContents!.forcefullyCrashRenderer();
    await waitFor(() => tab.crashed && tab.interstitial?.info.kind === 'crash', 'crash page');
    tab.reload();
    await waitFor(() => !tab.interstitial && !tab.loading && tab.url === 'http://site.tortest/', 'reloaded');
    equal(await js<string>(tab, `document.getElementById('h').textContent`), 'hello through the stand-in Tor', 'page back');
    equal(services.onion.status().phase, 'connected', 'Tor unaffected');
  });

  await test('failure: Tor dies while connected → the gate closes at once, no direct fallback, reconnect restores loading', async () => {
    const pid = fakePid();
    process.kill(pid);
    await waitFor(() => services.onion.status().phase === 'failed', 'failed after Tor exit');
    tab.loadUrl('http://site.tortest/');
    await waitFor(() => tab.interstitial?.info.kind === 'onion-offline', 'offline warning page');
    tab.loadUrl(fixtures.url('site', '/onion-direct-probe'));
    await sleep(1000);
    equal(leakHits(), [], 'no request reached the test server directly');
    tab.loadUrl(`http://${ONION}/`);
    await waitFor(() => tab.interstitial?.info.kind === 'onion-offline', 'offline page again');
    tab.interstitialProceed(); // "Connect to Tor"
    await waitFor(() => services.onion.status().phase === 'connected', 'reconnected');
    await waitFor(() => !tab.interstitial && tab.url === `http://${ONION}/` && !tab.loading, 'waiting tab loaded by itself');
    assert(fakePid() !== pid, 'a new Tor process');
  });

  await test('disconnect: Tor stops, the Onion window loads nothing afterwards', async () => {
    const pid = fakePid();
    await services.onion.disconnect();
    equal(services.onion.status().phase, 'off', 'off');
    await waitFor(() => !alive(pid), 'Tor process gone', 5000);
    tab.loadUrl('http://site.tortest/');
    await waitFor(() => tab.interstitial?.info.kind === 'onion-offline', 'offline warning page');
    closeOnionWindows();
  });

  await test('unexpected requests: across the whole run, Tor only saw the test hosts, and nothing reached the test server from an Onion window', async () => {
    const hosts = new Set(readTorLog().filter((e) => e.type === 'socks').map((e) => e.host));
    // Resource hints of the test page (dns-prefetch, preconnect) may be connected through Tor – that is not a leak.
    const expected = new Set(['site.tortest', ONION, 'check.tortest', '127.0.0.1', 'leak.localhost', '198.51.100.1', 'stun.tortest', 'prefetch-hint.tortest', 'preconnect-hint.tortest', 'anchor-hint.tortest']);
    const unexpected = [...hosts].filter((h) => !expected.has(h!));
    equal(unexpected, [], 'unexpected destinations through Tor');
    equal(leakHits(), [], 'direct requests from Onion windows');
  });

  await test('DNS: no resolver job (system or DNS-over-HTTPS lookup) for a Tor-only name; a deliberate lookup is the positive control', async () => {
    // Positive controls: a lookup that really goes to the system resolver (an .invalid name, RFC 6761),
    // and a dns-prefetch hint in a normal window (shows whether this Chromium acts on such hints at all).
    await services.sessions.web.resolveHost('dns-probe.opennull.invalid').catch(() => undefined);
    const prefetch = normalWindow().createTab({ url: fixtures.url('site', '/prefetch.html') });
    await settle(prefetch);
    await sleep(1500);
    normalWindow().closeTab(prefetch);
    await netLog.stopLogging();
    const data = JSON.parse(readFileSync(netLogFile, 'utf8')) as { constants: { logEventTypes: Record<string, number> }; events: { type: number; source: { id: number }; params?: unknown }[] };
    const names = new Map(Object.entries(data.constants.logEventTypes).map(([name, id]) => [id, name]));
    // A HOST_RESOLVER_MANAGER_JOB is what turns into a query (system resolver or DNS task); cache-only
    // lookups Chromium makes for response origins create none and send nothing.
    const jobs = data.events.filter((e) => names.get(e.type) === 'HOST_RESOLVER_MANAGER_JOB').map((e) => JSON.stringify(e.params ?? {}));
    assert(jobs.some((p) => p.includes('dns-probe.opennull.invalid')), `positive control: the deliberate lookup is a resolver job (${jobs.length} jobs)`);
    // Without the fix (blink-settings dnsPrefetchingEnabled=false, bootstrap.ts) this hint produced a resolver
    // job here and so did the Onion page's hint – the Onion one a DNS lookup outside Tor.
    const prefetchJobs = jobs.filter((p) => p.includes('prefetch-probe.opennull.invalid')).length;
    equal(prefetchJobs, 0, 'DNS prefetching is off in normal windows as well');
    // The Onion test page carried dns-prefetch, preconnect and a link to Tor-only names: none was resolved locally.
    const leaks = jobs.filter((p) => p.includes('tortest') || p.includes('.onion'));
    equal(leaks, [], 'resolver jobs for Tor-only names');
    const cacheOnly = data.events.filter((e) => names.get(e.type) === 'HOST_RESOLVER_MANAGER_REQUEST' && /tortest|\.onion/.test(JSON.stringify(e.params ?? {}))).length;
    console.log(`      (cache-only lookups for Tor-only names, no query sent: ${cacheOnly})`);
  });
}

// ------------------------------------------------------------------------------------------------

async function crashPhase1(): Promise<void> {
  const { tab } = await openOnionWindow(`http://${ONION}/`);
  await connected();
  await waitFor(() => !tab.interstitial && tab.url === `http://${ONION}/` && !tab.loading, 'page loaded');
  writeFileSync(join(profileDir, 'crash-tor-pid'), String(fakePid()));
  writeFileSync(join(profileDir, 'crash-browser-pid'), String(process.pid));
  // Wait for the periodic session save (it must leave the Onion window out), then die without any shutdown code running.
  await sleep(2600);
  process.kill(process.pid);
}

async function crashPhase2(): Promise<void> {
  await test('restart after a crash: the Tor of the crashed browser is gone, no Onion window or Onion data comes back', async () => {
    const pid = Number(readFileSync(join(profileDir, 'crash-tor-pid'), 'utf8'));
    await waitFor(() => !alive(pid), 'Tor of the crashed browser gone', 10_000);
    // Two independent layers end Tor with the browser: Windows ends the child process together with its
    // parent (Node starts children in a job object), and Tor watches its owning process (__OwningControllerProcess).
    const browserPid = Number(readFileSync(join(profileDir, 'crash-browser-pid'), 'utf8'));
    const start = readTorLog().find((e) => e.type === 'start' && e.pid === pid);
    equal(start?.owner, browserPid, 'Tor was told which process owns it');
    const log = readTorLog();
    const exit = log.slice(start ? log.indexOf(start) : 0).find((e) => e.type === 'exit');
    console.log(`      (Tor ended by ${exit ? `itself: ${exit.reason}` : 'the operating system together with the browser'})`);
    equal(services.onion.status().phase, 'off', 'Tor not started by itself');
    await waitFor(() => services.windows.windows.some((w) => w.tabs.some((t) => t.url === fixtures.url('site', '/'))), 'the normal window of the crashed run is restored');
    equal(services.windows.windows.filter((w) => w.scope !== 'normal').length, 0, 'no Onion or private window restored');
    const restoredUrls = services.windows.windows.flatMap((w) => w.tabs.map((t) => t.url));
    assert(!restoredUrls.some((u) => u.includes('tortest')), `no Onion page in the restored session (${restoredUrls})`);
    const persisted = await electronSession.fromPartition('persist:web').cookies.get({});
    assert(!persisted.some((c) => c.domain?.includes('tortest')), 'no Onion cookie on disk');
  });
}

// ------------------------------------------------------------------------------------------------

async function main(): Promise<void> {
  mkdirSync(outDir, { recursive: true });
  const fixedPort = Number(process.env.ONION_PORT ?? '0') || undefined;
  fixtures = await startFixtures(profileDir, fixedPort);
  const listUrl = (id: string) => FILTER_CATALOG.find((l) => l.id === id)!.url;
  const lists: Record<string, string> = {
    [listUrl('easylist')]: ['! Title: onion test ads', '||adnet.tortest^', 'site.tortest##.ad-banner'].join('\n'),
    [listUrl('easyprivacy')]: '! Title: onion test privacy',
    [listUrl('phishing')]: '! Title: onion test security',
  };
  const filterFetch: FetchText = async (url) => {
    const text = lists[url];
    if (text === undefined) throw new Error(`unexpected list url in test: ${url}`);
    return { notModified: false, text, etag: null };
  };
  launch = {
    command: process.execPath,
    args: [join(__dirname, 'faketor.cjs')],
    env: { ELECTRON_RUN_AS_NODE: '1', FAKE_TOR_MODE: 'ok', FAKE_TOR_LOG: torLog, FAKE_TOR_FIXTURE_PORT: String(fixtures.port) },
  };
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  prepareApp({ userDataDir: profileDir });
  await app.whenReady();
  if (!phase) await netLog.startLogging(netLogFile, { captureMode: 'default' });
  services = await startBrowser({
    filterFetch,
    baseline: null,
    noInitialWindows: phase === 'crash-1' ? true : undefined,
    onion: { launch, checkUrl: 'http://check.tortest/api/ip', startTimeoutMs: 8000 },
    initialSettings: (defaults) => ({
      ...defaults,
      general: { ...defaults.general, restoreSession: true },
      adblock: { ...defaults.adblock, level: 'custom', autoUpdateLists: false, enabledLists: ['easylist', 'easyprivacy', 'phishing'] },
    }),
  });
  await waitFor(() => services.adblock.engines !== null, 'filters ready', 30_000);

  if (phase === 'crash-1') {
    services.windows.createWindow({ isPrivate: false, urls: [fixtures.url('site', '/')] });
    await crashPhase1();
    return;
  }
  if (phase === 'crash-2') await crashPhase2();
  else {
    await connectionFailures();
    await connectedTests();
  }

  const failed = results.filter((r) => r.status === 'fail');
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
  const name = phase ? `results-onion-${phase}.json` : 'results-onion.json';
  writeFileSync(join(outDir, name), JSON.stringify({ electron: process.versions.electron, chrome: process.versions.chrome, platform: process.platform, results }, null, 2));
  services.onion.shutdown();
  await fixtures.close();
  if (!phase) {
    try {
      rmSync(profileDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    } catch {
      /* Windows may still hold a file of the just closed sessions; the folder is in the temp directory */
    }
  }
  app.exit(failed.length > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error('Onion E2E crashed', error);
  app.exit(2);
});
