/**
 * Proxy for web pages (Settings.proxy), end to end. Everything is local: a "direct" server that
 * answers every host with "direct:<host><path>", and two stand-in proxies (SOCKS5, and HTTP with a
 * login) that answer every host with "via-socks:…" / "via-http:…" and log what they were asked for.
 * The test pages use *.localhost names, which Chromium loads directly unless told otherwise; the
 * suite starts the browser with `proxy.proxyLoopback` so they are proxied like any other host.
 *
 * A page that says "direct:" while the proxy is on, or a hit on the direct server, is a leak.
 */
import { app } from 'electron';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { connect, createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FILTER_CATALOG, type FetchText } from '@browser/filter-manager';
import { applySettingsPatch, internalUrl, type SettingsPatch } from '@browser/shared';
import { prepareApp, startBrowser } from '../../apps/desktop/src/main/bootstrap.js';
import type { BrowserWindowController } from '../../apps/desktop/src/main/browser-window.js';
import type { Services } from '../../apps/desktop/src/main/services.js';
import type { Tab } from '../../apps/desktop/src/main/tab.js';

interface Result {
  name: string;
  status: 'pass' | 'fail';
  detail: string;
  ms: number;
}

const outDir = join(process.cwd(), '.e2e-tmp');
const profileDir = mkdtempSync(join(tmpdir(), 'browser-proxy-'));
const results: Result[] = [];
let services!: Services;

// Test credentials of the stand-in HTTP proxy; they exist only in this file.
const PROXY_USER = 'e2e-user';
const PROXY_PASSWORD = 'e2e-only-password';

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

// ------------------------------------------------------------------ the stand-ins

/** A page: its body text says who answered; it loads one image from a second host. */
function page(origin: string, host: string, path: string): string {
  const port = host.split(':')[1] ?? '';
  return `<!doctype html><title>${origin}</title><body><p id="who">${origin}:${host.split(':')[0]}${path}</p><img id="img" src="http://img.localhost:${port}/pixel.gif" onload="window.imgLoaded=true" onerror="window.imgLoaded=false"></body>`;
}
const GIF = Buffer.from('R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64');
function answer(origin: string, req: IncomingMessage, res: ServerResponse, host: string, path: string): void {
  if (path.endsWith('.gif')) {
    res.writeHead(200, { 'Content-Type': 'image/gif', 'Cache-Control': 'no-store' });
    res.end(GIF);
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
  res.end(page(origin, host, path));
}

/** Direct server: every request that arrives here was not proxied. */
const directHits: string[] = [];
const direct = createHttpServer((req, res) => {
  const host = req.headers.host ?? '';
  directHits.push(`${host.split(':')[0]}${req.url}`);
  answer('direct', req, res, host, req.url ?? '/');
});
direct.keepAliveTimeout = 60_000;

/** What the SOCKS stand-in serves: one HTTP server behind it, told the requested host by the SOCKS layer. */
const socksLog: { host: string; port: number; atyp: string }[] = [];
const socksWorld = createHttpServer((req, res) => answer('via-socks', req, res, req.headers.host ?? '', req.url ?? '/'));
const socks = createServer((client: Socket) => {
  let stage = 0;
  let buffer = Buffer.alloc(0);
  client.on('error', () => undefined);
  client.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    if (stage === 0) {
      if (buffer.length < 2 || buffer.length < 2 + buffer[1]!) return;
      buffer = buffer.subarray(2 + buffer[1]!);
      client.write(Buffer.from([5, 0]));
      stage = 1;
    }
    if (stage === 1) {
      if (buffer.length < 5) return;
      const atyp = buffer[3]!;
      let host = '';
      let offset = 4;
      if (atyp === 1) {
        if (buffer.length < 10) return;
        host = [...buffer.subarray(4, 8)].join('.');
        offset = 8;
      } else if (atyp === 3) {
        const len = buffer[4]!;
        if (buffer.length < 5 + len + 2) return;
        host = buffer.subarray(5, 5 + len).toString('utf8');
        offset = 5 + len;
      } else {
        return client.destroy();
      }
      const port = buffer.readUInt16BE(offset);
      const rest = buffer.subarray(offset + 2);
      stage = 2;
      socksLog.push({ host: host.toLowerCase(), port, atyp: atyp === 3 ? 'domain' : 'ipv4' });
      const address = socksWorld.address();
      if (!address || typeof address === 'string') return client.destroy();
      const target = connect({ host: '127.0.0.1', port: address.port }, () => {
        client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
        if (rest.length) target.write(rest);
        client.pipe(target);
        target.pipe(client);
      });
      target.on('error', () => client.destroy());
    }
  });
});

/** HTTP proxy (absolute-form requests) that wants a login. */
const httpProxyLog: { host: string; path: string; authorized: boolean }[] = [];
const httpProxy = createHttpServer((req, res) => {
  let target: URL;
  try {
    target = new URL(req.url ?? '');
  } catch {
    res.writeHead(400).end();
    return;
  }
  const expected = `Basic ${Buffer.from(`${PROXY_USER}:${PROXY_PASSWORD}`).toString('base64')}`;
  const authorized = req.headers['proxy-authorization'] === expected;
  httpProxyLog.push({ host: target.hostname, path: target.pathname, authorized });
  if (!authorized) {
    res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="e2e proxy"', 'Content-Type': 'text/plain' });
    res.end('login required');
    return;
  }
  answer('via-http', req, res, target.host, target.pathname);
});

function listen(server: Server | ReturnType<typeof createServer>): Promise<number> {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port)));
}

// ------------------------------------------------------------------ helpers

let directPort = 0;
let socksPort = 0;
let httpProxyPort = 0;
let closedPort = 0;
const url = (host: string, path: string) => `http://${host}.localhost:${directPort}${path}`;

function normalWindow(): BrowserWindowController {
  const window = services.windows.windows.find((w) => w.scope === 'normal');
  if (!window) throw new Error('no normal window');
  return window;
}
function setProxy(patch: SettingsPatch['proxy']): void {
  services.updateSettings(applySettingsPatch(services.settings.get(), { proxy: patch }));
}
async function load(tab: Tab, target: string): Promise<void> {
  tab.loadUrl(target);
  await sleep(60);
  await waitFor(() => !tab.loading, `load of ${target}`);
  await sleep(60);
}
async function who(tab: Tab): Promise<string> {
  const wc = tab.webContents;
  if (!wc || tab.interstitial) return `interstitial:${tab.interstitial?.info.kind ?? '?'}`;
  await waitFor(() => wc.executeJavaScript('window.imgLoaded !== undefined', true), 'image of the page');
  return wc.executeJavaScript(`document.getElementById('who')?.textContent + (window.imgLoaded ? '+img' : '-img')`, true) as Promise<string>;
}
const mark = () => ({ direct: directHits.length, socks: socksLog.length, http: httpProxyLog.length });
const since = (m: ReturnType<typeof mark>) => ({ direct: directHits.slice(m.direct), socks: socksLog.slice(m.socks), http: httpProxyLog.slice(m.http) });

// ------------------------------------------------------------------ tests

async function run(): Promise<void> {
  const window = normalWindow();
  let tab!: Tab;

  await test('start with the proxy on: the very first page and its image load through SOCKS5, host names unresolved, nothing direct', async () => {
    const before = mark();
    // Right after start: the session's proxy may still be being applied; the request has to wait for it.
    tab = window.createTab({ url: url('geo', '/first') });
    await sleep(60);
    await waitFor(() => !tab.loading, 'first load');
    equal(await who(tab), 'via-socks:geo.localhost/first+img', 'page and image');
    const seen = since(before);
    equal(seen.direct, [], 'requests that reached the direct server');
    assert(seen.socks.some((e) => e.host === 'geo.localhost' && e.atyp === 'domain'), `SOCKS saw geo.localhost as a name (${JSON.stringify(seen.socks)})`);
    assert(seen.socks.some((e) => e.host === 'img.localhost' && e.atyp === 'domain'), 'SOCKS saw the image host as a name');
    console.log(`      requests that waited for the proxy configuration at start: ${services.pipeline.heldForProxy}`);
  });

  await test('WebRTC: while the proxy is on, tabs may only use the proxy', async () => {
    equal(tab.webContents!.getWebRTCIPHandlingPolicy(), 'disable_non_proxied_udp', 'policy with proxy');
  });

  await test('switched off: the same tab loads directly again, the proxy sees nothing, WebRTC back to the user choice', async () => {
    setProxy({ enabled: false });
    const before = mark();
    await load(tab, url('geo', '/off'));
    equal(await who(tab), 'direct:geo.localhost/off+img', 'page and image');
    equal(since(before).socks, [], 'SOCKS requests');
    equal(tab.webContents!.getWebRTCIPHandlingPolicy(), 'default_public_interface_only', 'policy without proxy');
  });

  await test('switched on with an open direct connection: the next request does not reuse it, it goes through the proxy', async () => {
    // The direct server keeps the connection of the last test open (keep-alive 60 s).
    setProxy({ enabled: true });
    const before = mark();
    await load(tab, url('geo', '/again'));
    equal(await who(tab), 'via-socks:geo.localhost/again+img', 'page and image');
    equal(since(before).direct, [], 'requests that reached the direct server');
  });

  await test('exceptions: a listed site and its subdomains connect directly, its image host (not listed) through the proxy', async () => {
    setProxy({ exceptions: ['geo.localhost'] });
    try {
      const before = mark();
      await load(tab, url('www.geo', '/listed'));
      equal(await who(tab), 'direct:www.geo.localhost/listed+img', 'page');
      const seen = since(before);
      // The site's own icon belongs to the listed host as well.
      equal(seen.direct.filter((h) => !h.endsWith('/favicon.ico')), ['www.geo.localhost/listed'], 'direct requests');
      equal([...new Set(seen.socks.map((e) => e.host))], ['img.localhost'], 'proxied hosts');
    } finally {
      setProxy({ exceptions: [] });
    }
  });

  await test('proxy down: the page is not loaded, nothing goes direct, the error page names the proxy; back up, "try again" loads through it', async () => {
    setProxy({ port: closedPort });
    const before = mark();
    await load(tab, url('geo', '/down'));
    await waitFor(() => tab.interstitial?.info.kind === 'proxy', 'proxy error page');
    equal(tab.interstitial!.info.host, `socks5://127.0.0.1:${closedPort}`, 'server named on the page');
    const text = await waitFor(() => tab.interstitial!.view.webContents.executeJavaScript('document.body.innerText', true).then((t: string) => t.includes('127.0.0.1') && t), 'error page text');
    assert(/nicht direkt verbunden|did not connect directly/.test(text), 'the page says no direct connection was made');
    console.log(`      network error: ${tab.interstitial!.info.detail}`);
    equal(since(before).direct, [], 'requests that reached the direct server');
    // A plain-HTTP address of a public site: HTTPS-first tries https:// first, and that attempt fails at the
    // proxy. The page must say "proxy", not "no secure connection available".
    await load(tab, 'http://geo.example/plain');
    await waitFor(() => tab.interstitial?.info.kind, 'error page');
    equal(tab.interstitial!.info.kind, 'proxy', 'error page for a failed HTTPS-first attempt');
    await load(tab, url('geo', '/down'));
    await waitFor(() => tab.interstitial?.info.kind === 'proxy', 'proxy error page again');
    setProxy({ port: socksPort });
    tab.interstitialProceed();
    await sleep(60);
    await waitFor(() => !tab.loading && !tab.interstitial, 'reload');
    equal(await who(tab), 'via-socks:geo.localhost/down+img', 'after "try again"');
  });

  await test('HTTP proxy with a login: the trusted prompt asks for the proxy, the answer reaches it, then pages load through it', async () => {
    setProxy({ type: 'http', port: httpProxyPort });
    const before = mark();
    tab.loadUrl(url('geo', '/http'));
    const request = await waitFor(() => services.auth.pendingRequests().find((r) => r.tabId === tab.id), 'login prompt');
    equal(request.isProxy, true, 'prompt is for the proxy');
    equal(request.host, `127.0.0.1:${httpProxyPort}`, 'prompt names the proxy, not the site');
    services.auth.respond(request.requestId, { username: PROXY_USER, password: PROXY_PASSWORD });
    await sleep(60);
    await waitFor(() => !tab.loading, 'load after login');
    equal(await who(tab), 'via-http:geo.localhost/http+img', 'page and image');
    const seen = since(before);
    equal(seen.direct, [], 'requests that reached the direct server');
    assert(seen.http.some((e) => e.authorized && e.host === 'geo.localhost'), 'authorized request for the page');
    assert(seen.http.some((e) => e.authorized && e.host === 'img.localhost'), 'image through the same login, without a second prompt');
    setProxy({ type: 'socks5', port: socksPort });
  });

  await test('private windows use the proxy as well', async () => {
    const before = new Set(services.windows.windows);
    services.windows.createWindow({ isPrivate: true, urls: [url('private', '/p')] });
    const privateWindow = await waitFor(() => services.windows.windows.find((w) => !before.has(w)), 'private window');
    const privateTab = privateWindow.activeTab!;
    await sleep(60);
    await waitFor(() => !privateTab.loading, 'private load');
    equal(await who(privateTab), 'via-socks:private.localhost/p+img', 'page and image');
    // Switching the proxy off applies to the open private session too.
    setProxy({ enabled: false });
    const start = mark();
    await load(privateTab, url('private', '/off'));
    equal(await who(privateTab), 'direct:private.localhost/off+img', 'after switching off');
    assert(since(start).direct.includes('private.localhost/off'), 'the page reached the direct server');
    privateWindow.win.close();
    setProxy({ enabled: true });
  });

  await test('settings page: an address as VPN providers show it is taken over; the tab strip shows that the proxy is on', async () => {
    setProxy({ enabled: false, host: '127.0.0.1', type: 'http', port: 1 });
    const settingsTab = window.createTab({ url: internalUrl('settings', { section: 'proxy' }) });
    await sleep(60);
    await waitFor(() => !settingsTab.loading, 'settings page');
    const wc = settingsTab.webContents!;
    await waitFor(() => wc.executeJavaScript(`!!document.querySelector('input[placeholder^="socks5://"]')`), 'server field');
    await wc.executeJavaScript(`(() => { const i = document.querySelector('input[placeholder^="socks5://"]'); i.focus(); i.select(); })()`);
    wc.insertText(`socks5://127.0.0.1:${socksPort}`);
    await wc.executeJavaScript(`document.querySelector('input[placeholder^="socks5://"]').blur()`);
    await waitFor(() => services.settings.get().proxy.port === socksPort, 'port taken over');
    equal({ type: services.settings.get().proxy.type, host: services.settings.get().proxy.host }, { type: 'socks5', host: '127.0.0.1' }, 'type and host');
    // Invalid input changes nothing and says why.
    await wc.executeJavaScript(`(() => { const i = document.querySelector('input[placeholder^="socks5://"]'); i.focus(); i.select(); })()`);
    wc.insertText('http://user:pw@evil.example:8080');
    await wc.executeJavaScript(`document.querySelector('input[placeholder^="socks5://"]').blur()`);
    await waitFor(() => wc.executeJavaScript(`!!document.querySelector('[role="alert"]')`), 'error message');
    equal(services.settings.get().proxy.host, '127.0.0.1', 'host after invalid input');
    const chip = () => window.chrome.webContents.executeJavaScript(`!!document.querySelector('.proxy-chip')`) as Promise<boolean>;
    equal(await chip(), false, 'no chip while off');
    await wc.executeJavaScript(`[...document.querySelectorAll('.setting')].find((s) => /alle Webseiten|all web sites/.test(s.textContent)).querySelector('input').click()`);
    await waitFor(() => services.settings.get().proxy.enabled, 'switched on from the page');
    await waitFor(chip, 'chip in the tab strip');
    try {
      const image = await wc.capturePage();
      if (!image.isEmpty()) writeFileSync(join(outDir, 'proxy-settings.png'), image.toPNG());
    } catch {
      /* for human review only */
    }
    window.closeTab(settingsTab);
  });

  await test('across the run: the direct server saw only what was meant to go direct', async () => {
    const unexpected = directHits.filter((h) => !/^(geo|img|private)\.localhost\/(off|pixel\.gif|favicon\.ico)$/.test(h) && !/^www\.geo\.localhost\/(listed|favicon\.ico)$/.test(h));
    equal(unexpected, [], 'unexpected direct requests');
  });
}

async function main(): Promise<void> {
  mkdirSync(outDir, { recursive: true });
  directPort = await listen(direct);
  await listen(socksWorld);
  socksPort = await listen(socks);
  httpProxyPort = await listen(httpProxy);
  // A port nobody listens on: taken, then released.
  const probe = createServer();
  closedPort = await listen(probe);
  await new Promise<void>((resolve) => probe.close(() => resolve()));

  const listUrl = (id: string) => FILTER_CATALOG.find((l) => l.id === id)!.url;
  const lists: Record<string, string> = {
    [listUrl('easylist')]: '! Title: proxy test ads\n||adnet.localhost^',
    [listUrl('easyprivacy')]: '! Title: proxy test privacy\n||tracker.localhost^',
    [listUrl('phishing')]: '! Title: proxy test security\n||phish.localhost^',
  };
  const filterFetch: FetchText = async (target) => {
    const text = lists[target];
    if (text === undefined) throw new Error(`unexpected list url in test: ${target}`);
    return { notModified: false, text, etag: null };
  };
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  prepareApp({ userDataDir: profileDir });
  await app.whenReady();
  services = await startBrowser({
    filterFetch,
    baseline: null,
    proxy: { proxyLoopback: true },
    initialSettings: (defaults) => ({
      ...defaults,
      general: { ...defaults.general, restoreSession: false, language: 'de' },
      adblock: { ...defaults.adblock, level: 'custom', autoUpdateLists: false, enabledLists: ['easylist', 'easyprivacy', 'phishing'] },
      proxy: { enabled: true, type: 'socks5', host: '127.0.0.1', port: socksPort, exceptions: [] },
    }),
  });
  await waitFor(() => services.adblock.engines !== null, 'filters ready', 30_000).catch((error: unknown) => {
    console.error('filter status', JSON.stringify(services.adblock.status()).slice(0, 2000));
    throw error;
  });
  await waitFor(() => services.windows.windows.length > 0, 'first window');

  await run();

  const failed = results.filter((r) => r.status === 'fail');
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
  writeFileSync(join(outDir, 'results-proxy.json'), JSON.stringify({ electron: process.versions.electron, chrome: process.versions.chrome, platform: process.platform, results }, null, 2));
  for (const server of [direct, socksWorld, socks, httpProxy]) {
    (server as Server).closeAllConnections?.();
    server.close();
  }
  try {
    rmSync(profileDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  } catch {
    /* Windows may still hold a file; the folder is in the temp directory */
  }
  app.exit(failed.length > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error('Proxy E2E crashed', error);
  app.exit(2);
});
