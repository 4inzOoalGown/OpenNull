/**
 * Live compatibility run against the public web with the REAL filter lists.
 * Not part of the automated test suite: results depend on the network and on
 * what the visited sites serve on that day.
 *
 *   npm run test:live            (all parts)
 *   LIVE_PARTS=youtube npm run test:live
 *
 * Every site is loaded exactly once per run; nothing is crawled.
 */
import { app } from 'electron';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareApp, startBrowser } from '../../apps/desktop/src/main/bootstrap.js';
import type { Services } from '../../apps/desktop/src/main/services.js';
import type { Tab } from '../../apps/desktop/src/main/tab.js';

const outDir = join(process.cwd(), '.e2e-live');
// Kept outside the repository: deep project paths would exceed Windows' MAX_PATH inside Chromium's storage folders.
const profileDir = join(tmpdir(), 'browser-live-profile');
const parts = new Set((process.env.LIVE_PARTS ?? 'compat,sites,adtest,youtube').split(','));
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

let services: Services;
const report: Record<string, unknown> = { date: new Date().toISOString(), electron: process.versions.electron, chromium: process.versions.chrome };

function win() {
  return services.windows.windows[0]!;
}
async function waitUntil(probe: () => boolean | Promise<boolean>, timeout: number): Promise<boolean> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await probe()) return true;
    await sleep(100);
  }
  return false;
}
async function open(url: string, settleMs = 3000, timeout = 25_000): Promise<Tab> {
  const tab = win().createTab({ url });
  await sleep(300);
  await waitUntil(() => !tab.loading, timeout);
  await sleep(settleMs);
  return tab;
}
function js<T>(tab: Tab, code: string): Promise<T> {
  return tab.webContents!.executeJavaScript(code, true) as Promise<T>;
}
async function shot(tab: Tab, name: string): Promise<void> {
  try {
    const wc = tab.interstitial ? tab.interstitial.view.webContents : tab.webContents;
    if (wc) writeFileSync(join(outDir, `${name}.png`), (await wc.capturePage()).toPNG());
  } catch {
    /* review aid only */
  }
}
function closeTabs(): void {
  for (const tab of win().tabs.slice(1)) win().closeTab(tab);
}

// ---------------------------------------------------------------------------- web platform probe

async function compatProbe(): Promise<void> {
  const server = createServer((req, res) => {
    if (req.url === '/sw.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript' });
      res.end('self.addEventListener("fetch", () => {});');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<!doctype html><title>compat</title><body>compat</body>');
  });
  // Minimal WebSocket echo (RFC 6455) – enough to prove the transport works.
  server.on('upgrade', (req, socket) => {
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.on('data', (frame: Buffer) => {
      const length = frame[1]! & 0x7f;
      if ((frame[0]! & 0x0f) !== 1 || length > 125) return;
      const mask = frame.subarray(2, 6);
      const payload = Buffer.from(frame.subarray(6, 6 + length).map((b, i) => b ^ mask[i % 4]!));
      socket.write(Buffer.concat([Buffer.from([0x81, payload.length]), payload]));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const tab = await open(`http://site.localhost:${port}/`, 500);
  report.compat = await js(
    tab,
    `(async () => {
      const r = {};
      const safe = async (name, fn) => { try { r[name] = await fn(); } catch (e) { r[name] = 'error: ' + (e && e.name || e); } };
      await safe('webassembly', () => WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])));
      await safe('webgl', () => !!document.createElement('canvas').getContext('webgl'));
      await safe('webgl2', () => !!document.createElement('canvas').getContext('webgl2'));
      await safe('webgpu', async () => ('gpu' in navigator ? !!(await navigator.gpu.requestAdapter()) : false));
      await safe('indexedDB', () => new Promise((res) => { const q = indexedDB.open('probe'); q.onsuccess = () => res(true); q.onerror = () => res(false); }));
      await safe('localStorage', () => { localStorage.setItem('a', '1'); return localStorage.getItem('a') === '1'; });
      await safe('cookies', () => { document.cookie = 'probe=1'; return document.cookie.includes('probe=1'); });
      await safe('serviceWorker', () => navigator.serviceWorker.register('/sw.js').then(() => true));
      await safe('webrtc', () => { new RTCPeerConnection().close(); return true; });
      await safe('websocket', () => new Promise((res) => { const ws = new WebSocket('ws://site.localhost:${port}/ws'); ws.onopen = () => ws.send('ping'); ws.onmessage = (e) => res(e.data === 'ping'); ws.onerror = () => res(false); setTimeout(() => res('timeout'), 4000); }));
      await safe('webAudio', () => typeof AudioContext === 'function');
      await safe('pictureInPicture', () => document.pictureInPictureEnabled);
      await safe('fullscreenApi', () => document.fullscreenEnabled);
      const v = document.createElement('video');
      r.codecs = {
        h264: v.canPlayType('video/mp4; codecs="avc1.42E01E"'), aac: v.canPlayType('audio/mp4; codecs="mp4a.40.2"'), hevc: v.canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"'),
        vp9: v.canPlayType('video/webm; codecs="vp9"'), av1: v.canPlayType('video/mp4; codecs="av01.0.05M.08"'), opus: v.canPlayType('audio/webm; codecs="opus"'),
      };
      await safe('widevineDrm', () => navigator.requestMediaKeySystemAccess('com.widevine.alpha', [{ initDataTypes: ['cenc'], videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"' }] }]).then(() => true));
      r.userAgent = navigator.userAgent;
      r.webdriver = navigator.webdriver;
      return r;
    })()`,
  );
  server.close();
  closeTabs();
}

// ---------------------------------------------------------------------------- public sites

const SITES: [name: string, url: string][] = [
  ['wikipedia', 'https://de.wikipedia.org/wiki/Webbrowser'],
  ['duckduckgo', 'https://duckduckgo.com/?q=open+source+browser'],
  ['google', 'https://www.google.com/search?q=open+source+browser'],
  ['bing', 'https://www.bing.com/search?q=open+source+browser'],
  ['reddit', 'https://www.reddit.com/r/browsers/'],
  ['github-login', 'https://github.com/login'],
  ['spiegel', 'https://www.spiegel.de/'],
  ['guardian', 'https://www.theguardian.com/international'],
  ['20min', 'https://www.20min.ch/'],
  ['chip', 'https://www.chip.de/'],
  ['amazon', 'https://www.amazon.de/'],
  ['x', 'https://x.com/explore'],
];

async function visitSites(): Promise<void> {
  const out: Record<string, unknown>[] = [];
  for (const [name, url] of SITES) {
    const errors: string[] = [];
    const tab = win().createTab({ url });
    tab.webContents?.on('console-message', (event) => {
      if (event.level === 'error' && errors.length < 5) errors.push(event.message.slice(0, 160));
    });
    await sleep(300);
    const loaded = await waitUntil(() => !tab.loading, 30_000);
    await sleep(4000);
    let page: Record<string, unknown> = {};
    try {
      page = tab.interstitial ? {} : await js(tab, `({ readyState: document.readyState, textLength: document.body ? document.body.innerText.length : 0, images: document.images.length, iframes: document.querySelectorAll('iframe').length, hiddenByFilters: [...document.querySelectorAll('[class*="ad"],[id*="ad"]')].filter((e) => getComputedStyle(e).display === 'none').length })`);
    } catch (error) {
      page = { evalError: String(error) };
    }
    out.push({ name, url, finalUrl: tab.url, title: tab.title.slice(0, 80), loaded, interstitial: tab.interstitial?.info.kind ?? null, crashed: tab.crashed, blocked: { ...tab.counts }, popupsBlocked: tab.blockedPopups.length, consoleErrors: errors.length, firstConsoleError: errors[0] ?? null, ...page });
    await shot(tab, `site-${name}`);
    console.log(`site ${name}: loaded=${loaded} title="${tab.title.slice(0, 50)}" ads=${tab.counts.ads} trackers=${tab.counts.trackers} text=${String(page.textLength)}`);
    closeTabs();
  }
  report.sites = out;
}

// ---------------------------------------------------------------------------- ad-block test page

async function adBlockTestPage(): Promise<void> {
  const tab = await open('https://d3ward.github.io/toolz/adblock.html', 20_000, 30_000);
  const text = await js<string>(tab, `document.body.innerText.replace(/\\s+/g, ' ').slice(0, 1500)`);
  const summary = await js<Record<string, unknown>>(tab, `({ blockedDots: document.querySelectorAll('.test.blocked, [class*="blocked"]').length, notBlockedDots: document.querySelectorAll('.test.notblocked, [class*="notblocked"]').length })`);
  report.adtest = { url: tab.url, counts: { ...tab.counts }, summary, text };
  await shot(tab, 'adtest');
  console.log(`adtest: ads=${tab.counts.ads} trackers=${tab.counts.trackers} :: ${text.slice(0, 200)}`);
  closeTabs();
}

// ---------------------------------------------------------------------------- YouTube

interface Sample {
  t: number;
  ad: boolean;
  time: number;
  paused: boolean;
  ready: number;
  width: number;
  src: boolean;
}

const PROBE = `(() => {
  const p = document.querySelector('#movie_player, .html5-video-player');
  const v = p && p.querySelector('video');
  if (!p || !v) return null;
  const r = p.getBoundingClientRect();
  return { ad: p.classList.contains('ad-showing') || p.classList.contains('ad-interrupting'), time: v.currentTime, paused: v.paused, ready: v.readyState, width: v.videoWidth, src: !!v.currentSrc, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), error: !!p.querySelector('.ytp-error'), adModules: document.querySelectorAll('.ytp-ad-module *').length, enforcement: !!document.querySelector('ytd-enforcement-message-view-model, tp-yt-paper-dialog ytd-enforcement-message-view-model') };
})()`;

async function watch(videoId: string, label: string, seconds: number): Promise<Record<string, unknown>> {
  const tab = win().createTab({ url: `https://www.youtube.com/watch?v=${videoId}` });
  await sleep(500);
  await waitUntil(() => !tab.loading, 30_000);
  if (tab.url.includes('consent.')) {
    await js(tab, `(() => { const b = [...document.querySelectorAll('button')].find((x) => /ablehnen|reject|refuser/i.test(x.innerText)); if (b) b.click(); return !!b; })()`).catch(() => false);
    await sleep(3000);
    await waitUntil(() => !tab.loading && tab.url.includes('/watch'), 20_000);
  }
  const ready = await waitUntil(async () => (await js<unknown>(tab, PROBE).catch(() => null)) !== null, 20_000);
  if (!ready) {
    await shot(tab, `youtube-${label}-noplayer`);
    closeTabs();
    return { videoId, label, url: tab.url, playerFound: false };
  }
  // Observation only – no click, no play() call. (The probes below run with a user-gesture flag,
  // which satisfies the autoplay policy just like a user's first click on the page would.)
  const startedBy = 'observation';
  const samples: Sample[] = [];
  const started = Date.now();
  let extra: Record<string, unknown> = {};
  while (Date.now() - started < seconds * 1000) {
    await sleep(500);
    const s = await js<(Sample & { error: boolean; adModules: number; enforcement: boolean }) | null>(tab, PROBE).catch(() => null);
    if (!s) continue;
    samples.push({ t: Math.round((Date.now() - started) / 100) / 10, ad: s.ad, time: Math.round(s.time * 10) / 10, paused: s.paused, ready: s.ready, width: s.width, src: s.src });
    extra = { playerError: s.error, enforcementMessage: s.enforcement };
  }
  await shot(tab, `youtube-${label}`);
  const adSamples = samples.filter((s) => s.ad).length;
  const contentSamples = samples.filter((s) => !s.ad);
  const adPlaying = samples.filter((s) => s.ad && !s.paused).length;
  const firstContent = contentSamples.find((s) => s.time > 0.3 && !s.paused);
  const lastContent = contentSamples[contentSamples.length - 1];
  const title = await js<string>(tab, 'document.title').catch(() => '');
  const pageAds = await js<Record<string, number>>(tab, `({ sidebarAds: document.querySelectorAll('ytd-ad-slot-renderer, ytd-promoted-sparkles-web-renderer, #player-ads > *, ytd-companion-slot-renderer').length, visibleSidebarAds: [...document.querySelectorAll('ytd-ad-slot-renderer, ytd-promoted-sparkles-web-renderer, #player-ads > *, ytd-companion-slot-renderer')].filter((e) => e.offsetParent !== null && e.getBoundingClientRect().height > 0).length, comments: document.querySelectorAll('ytd-comments').length, related: document.querySelectorAll('ytd-compact-video-renderer, yt-lockup-view-model').length })`).catch(() => ({}));
  const result = {
    videoId, label, title: title.slice(0, 70), playerFound: true, startedBy,
    samples: samples.length, adSamples, secondsWithAdShowing: adSamples * 0.5, secondsAdActuallyPlaying: adPlaying * 0.5,
    contentStartedAfterSeconds: firstContent?.t ?? null,
    contentPositionAtEnd: lastContent?.time ?? null, pausedAtEnd: lastContent?.paused ?? null, videoWidth: lastContent?.width ?? 0,
    fallbackSkips: tab.counts.ads, blockedRequests: { ...tab.counts }, ...extra, ...pageAds,
    timeline: samples.filter((_, i) => i % 4 === 0).map((s) => `${s.t}s:${s.ad ? 'AD' : 'video'}@${s.time}${s.paused ? '(paused)' : ''}`).join(' '),
  };
  console.log(`youtube ${label} ${videoId}: startedBy=${startedBy} adSamples=${adSamples}/${samples.length} adPlaying=${adPlaying} started=${String(result.contentStartedAfterSeconds)}s pos=${String(result.contentPositionAtEnd)} width=${result.videoWidth} visibleSidebarAds=${String((pageAds as Record<string, number>).visibleSidebarAds)}`);
  closeTabs();
  return result;
}

async function youtube(): Promise<void> {
  // Long-running, heavily monetised public videos.
  const videos = ['kJQP7kiw5Fk', '9bZkp7q19f0', 'JGwWNGJdvx8', 'OPf0YbXqDm0'];
  const runs: Record<string, unknown>[] = [];
  for (const id of videos) runs.push(await watch(id, `protected-${id}`, 30));

  // Other YouTube surfaces: must stay functional.
  const home = await open('https://www.youtube.com/', 5000);
  const homeInfo = await js<Record<string, number>>(home, `({ videos: document.querySelectorAll('ytd-rich-item-renderer, yt-lockup-view-model').length, adSlots: [...document.querySelectorAll('ytd-ad-slot-renderer, ytd-in-feed-ad-layout-renderer, ytd-banner-promo-renderer, #masthead-ad')].filter((e) => e.offsetParent !== null && e.getBoundingClientRect().height > 0).length })`).catch(() => ({}));
  await shot(home, 'youtube-home');
  closeTabs();
  const search = await open('https://www.youtube.com/results?search_query=open+source+browser', 5000);
  const searchInfo = await js<Record<string, number>>(search, `({ results: document.querySelectorAll('ytd-video-renderer').length, adSlots: [...document.querySelectorAll('ytd-ad-slot-renderer, ytd-promoted-sparkles-web-renderer, ytd-search-pyv-renderer')].filter((e) => e.offsetParent !== null && e.getBoundingClientRect().height > 0).length })`).catch(() => ({}));
  await shot(search, 'youtube-search');
  closeTabs();
  const shorts = await open('https://www.youtube.com/shorts/', 6000);
  if (shorts.url.includes('consent.')) {
    await js(shorts, `(() => { const b = [...document.querySelectorAll('button')].find((x) => /ablehnen|reject|refuser/i.test(x.innerText)); if (b) b.click(); return !!b; })()`).catch(() => false);
    await sleep(8000);
  }
  const shortsInfo = await js<Record<string, unknown>>(shorts, `({ url: location.href, players: document.querySelectorAll('ytd-reel-video-renderer, ytd-shorts video').length, adReels: document.querySelectorAll('ytd-ad-slot-renderer').length })`).catch(() => ({}));
  await shot(shorts, 'youtube-shorts');
  closeTabs();

  // Baseline without protection – shows whether YouTube served ads to this session at all.
  const s = services.settings.get();
  services.updateSettings({ ...s, adblock: { ...s.adblock, enabled: false } });
  const baseline: Record<string, unknown>[] = [];
  for (const id of videos.slice(0, 2)) baseline.push(await watch(id, `unprotected-${id}`, 30));
  services.updateSettings({ ...services.settings.get(), adblock: { ...services.settings.get().adblock, enabled: true } });

  report.youtube = { protected: runs, home: homeInfo, search: searchInfo, shorts: shortsInfo, unprotectedBaseline: baseline };
}

// ---------------------------------------------------------------------------- diagnosis helper

async function youtubeDebug(): Promise<void> {
  const s = services.settings.get();
  const variant = process.env.YT_VARIANT ?? 'full';
  services.updateSettings({ ...s, advanced: { filterLogging: true }, adblock: { ...s.adblock, scriptlets: variant !== 'noscriptlets', cosmetic: variant !== 'nocosmetic' } });
  const tab = win().createTab({ url: 'https://www.youtube.com/watch?v=kJQP7kiw5Fk' });
  const messages: string[] = [];
  tab.webContents!.on('console-message', (event) => {
    if ((event.level === 'error' || event.level === 'warning') && messages.length < 25) messages.push(`${event.level}: ${event.message.slice(0, 300)} @${event.sourceId.slice(-60)}:${event.lineNumber}`);
  });
  await sleep(12_000);
  const state = await js<unknown>(tab, `({ url: location.href, player: !!document.querySelector('#movie_player'), video: !!document.querySelector('video'), ytd: !!document.querySelector('ytd-app'), ytcfg: typeof window.ytcfg, initialData: typeof window.ytInitialData, initialPlayer: typeof window.ytInitialPlayerResponse, scripts: document.scripts.length })`).catch((e) => String(e));
  console.log(`ytdebug variant=${variant} state=${JSON.stringify(state)}`);
  for (const m of messages) console.log(`ytdebug console ${m}`);
  const log = services.pipeline.getLog().filter((e) => e.tabId === tab.id);
  const summary = new Map<string, number>();
  for (const e of log) {
    const key = `${e.action} ${e.type} ${e.url.split('?')[0]!.slice(0, 90)} <= ${e.filter.slice(0, 70)}`;
    summary.set(key, (summary.get(key) ?? 0) + 1);
  }
  for (const [key, count] of [...summary.entries()].slice(0, 40)) console.log(`ytdebug net x${count} ${key}`);
  closeTabs();
}

/** Pure observation of the player, no interaction at all. YT_AUTOPLAY=allow lifts the autoplay restriction. */
async function youtubeObserve(): Promise<void> {
  const s = services.settings.get();
  const variant = process.env.YT_VARIANT ?? 'full';
  services.updateSettings({
    ...s,
    tabs: { ...s.tabs, blockAutoplay: process.env.YT_AUTOPLAY !== 'allow' },
    adblock: { ...s.adblock, enabled: variant !== 'off', scriptlets: variant !== 'noscriptlets', youtubeFallback: variant !== 'nofallback' && variant !== 'noscriptlets-nofallback' },
  });
  if (process.env.YT_SCRIPTLET_DEBUG) {
    // Diagnosis only: report scriptlets that throw, with a hint which rule they belong to.
    const engine = services.adblock.engines!.content;
    const original = engine.getInitialCosmetics.bind(engine);
    engine.getInitialCosmetics = (url, options) => {
      const result = original(url, options);
      return { ...result, scripts: result.scripts.map((script, i) => `try {
${script}
} catch (e) { console.error('SCRIPTLET_ERROR #${i} ' + e + ' :: ' + ${JSON.stringify(script.slice(-330, -110).replace(/\s+/g, ' '))}); }`) };
    };
  }
  const tab = win().createTab({ url: `https://www.youtube.com/watch?v=${process.env.YT_VIDEO ?? 'kJQP7kiw5Fk'}` });
  const errors: string[] = [];
  tab.webContents!.on('console-message', (event) => {
    if (event.level === 'error' && errors.length < 40) errors.push(event.message.slice(0, 330));
  });
  const started = Date.now();
  const lines: string[] = [];
  while (Date.now() - started < Number(process.env.YT_SECONDS ?? 40) * 1000) {
    await sleep(2000);
    const state = await js<string>(
      tab,
      `(() => {
        const p = document.querySelector('#movie_player');
        const v = p && p.querySelector('video');
        if (!p || !v) return 'no player';
        const vis = (sel) => { const e = p.querySelector(sel); return !!e && e.offsetParent !== null && getComputedStyle(e).display !== 'none'; };
        let state = '?';
        try { state = String(p.getPlayerState()); } catch (e) { state = 'err'; }
        return 'state=' + state + ' ad=' + p.classList.contains('ad-showing') + ' paused=' + v.paused + ' t=' + v.currentTime.toFixed(1) + ' ready=' + v.readyState + ' net=' + v.networkState + ' buffered=' + v.buffered.length + ' muted=' + v.muted + ' spinner=' + vis('.ytp-spinner') + ' bigPlay=' + vis('.ytp-large-play-button') + ' cls=' + [...p.classList].filter((c) => /mode|ad-|buffering|unstarted|paused|playing/.test(c)).join(',');
      })()`,
    ).catch((e) => `eval failed: ${String(e)}`);
    lines.push(`${Math.round((Date.now() - started) / 1000)}s ${state}`);
  }
  console.log(`ytobserve variant=${variant} autoplay=${process.env.YT_AUTOPLAY ?? 'block'} fallbackSkips=${tab.counts.ads}`);
  for (const line of lines) console.log(`ytobserve ${line}`);
  for (const e of errors) console.log(`ytobserve console-error ${e}`);
  await shot(tab, `ytobserve-${variant}`);
  closeTabs();
}

// ----------------------------------------------------------------------------

async function main(): Promise<void> {
  mkdirSync(outDir, { recursive: true });
  mkdirSync(profileDir, { recursive: true });
  prepareApp({ userDataDir: profileDir });
  services = await startBrowser({
    initialSettings: (d) => ({ ...d, general: { ...d.general, restoreSession: false }, advanced: { filterLogging: false }, tabs: { ...d.tabs, hibernateInactive: false } }),
  });
  const started = Date.now();
  const ready = await waitUntil(() => services.adblock.engines !== null && !services.adblock.status().updating, 240_000);
  const status = services.adblock.status();
  report.filters = {
    ready, waitedMs: Date.now() - started, networkFilters: status.networkFilters, cosmeticFilters: status.cosmeticFilters, compileMs: status.compileMs, loadMs: status.loadMs, lastError: status.lastError,
    lists: status.lists.filter((l) => l.enabled).map((l) => ({ id: l.id, bytes: l.bytes, rules: l.networkFilters + l.cosmeticFilters, unsupported: l.unsupported, version: l.version, error: l.error })),
  };
  console.log(`filters: ready=${ready} network=${status.networkFilters} cosmetic=${status.cosmeticFilters} compileMs=${String(status.compileMs)} loadMs=${String(status.loadMs)} error=${String(status.lastError)}`);
  if (!ready) throw new Error('filter lists not ready');

  if (parts.has('compat')) await compatProbe();
  if (parts.has('sites')) await visitSites();
  if (parts.has('adtest')) await adBlockTestPage();
  if (parts.has('youtube')) await youtube();
  if (parts.has('ytdebug')) await youtubeDebug();
  if (parts.has('ytobserve')) await youtubeObserve();

  writeFileSync(join(outDir, `report-${[...parts].join('-')}.json`), JSON.stringify(report, null, 2));
  console.log('live run finished');
  app.exit(0);
}

main().catch((error) => {
  console.error('live run failed', error);
  writeFileSync(join(outDir, 'report-failed.json'), JSON.stringify({ ...report, error: String(error) }, null, 2));
  app.exit(1);
});
