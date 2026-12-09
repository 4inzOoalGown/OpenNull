/**
 * Performance measurements inside the running browser (Electron main script).
 *
 *   npm run bench:browser                 (all parts)
 *   BENCH_PARTS=soak npm run bench:browser
 *
 * Parts:
 *   load  – page-load times of public pages with and without protection (cache cleared before every load)
 *   video – CPU usage of all browser processes while a YouTube video plays
 *   soak  – 300 open/close tab cycles against a local page, memory before and after
 *   consent – cost of answering cookie dialogs: a local page with six cross-site frames, loaded with the
 *             setting on and off in alternating order (load time, long tasks, CPU time of all renderers)
 *
 * Results are written to .e2e-live/bench-browser.json. Numbers depend on machine and network.
 */
import { app } from 'electron';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareApp, startBrowser } from '../../apps/desktop/src/main/bootstrap.js';
import type { Services } from '../../apps/desktop/src/main/services.js';
import type { Tab } from '../../apps/desktop/src/main/tab.js';

const outDir = join(process.cwd(), '.e2e-live');
const profileDir = join(tmpdir(), 'browser-live-profile');
const parts = new Set((process.env.BENCH_PARTS ?? 'load,video,soak').split(','));
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

let services: Services;
const report: Record<string, unknown> = { date: new Date().toISOString(), electron: process.versions.electron, chromium: process.versions.chrome };

const win = () => services.windows.windows[0]!;
const closeTabs = () => win().tabs.slice(1).forEach((tab) => win().closeTab(tab));
async function waitUntil(probe: () => boolean, timeout: number): Promise<boolean> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (probe()) return true;
    await sleep(50);
  }
  return false;
}
function setProtection(enabled: boolean): void {
  const s = services.settings.get();
  services.updateSettings({ ...s, adblock: { ...s.adblock, enabled } });
}
function totalMemoryMb(): number {
  return Math.round(app.getAppMetrics().reduce((sum, m) => sum + m.memory.workingSetSize, 0) / 1024);
}

// ------------------------------------------------------------------ page load

const LOAD_URLS = ['https://de.wikipedia.org/wiki/Webbrowser', 'https://www.spiegel.de/', 'https://www.chip.de/', 'https://www.theguardian.com/international', 'https://www.20min.ch/'];

async function measureLoad(url: string): Promise<{ domContentLoaded: number; load: number; requestsBlocked: number; transferKb: number } | null> {
  await services.sessions.web.clearCache();
  const tab = win().createTab({ url });
  await sleep(200);
  await waitUntil(() => !tab.loading, 40_000);
  await sleep(1500);
  const timing = await (tab.webContents!.executeJavaScript(
    `(() => { const n = performance.getEntriesByType('navigation')[0]; const r = performance.getEntriesByType('resource'); return n ? { dcl: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd), kb: Math.round((n.transferSize + r.reduce((s, e) => s + (e.transferSize || 0), 0)) / 1024) } : null; })()`,
  ) as Promise<{ dcl: number; load: number; kb: number } | null>).catch(() => null);
  const blocked = tab.counts.ads + tab.counts.trackers;
  closeTabs();
  await sleep(500);
  return timing && timing.load > 0 ? { domContentLoaded: timing.dcl, load: timing.load, requestsBlocked: blocked, transferKb: timing.kb } : null;
}

async function loadBenchmark(): Promise<void> {
  const rows: Record<string, unknown>[] = [];
  for (const url of LOAD_URLS) {
    const on: number[] = [];
    const off: number[] = [];
    const kbOn: number[] = [];
    const kbOff: number[] = [];
    let blocked = 0;
    // Alternate the order so connection reuse does not favour one side.
    for (const round of [0, 1, 2]) {
      for (const enabled of round % 2 === 0 ? [true, false] : [false, true]) {
        setProtection(enabled);
        const result = await measureLoad(url);
        if (!result) continue;
        (enabled ? on : off).push(result.load);
        (enabled ? kbOn : kbOff).push(result.transferKb);
        if (enabled) blocked = Math.max(blocked, result.requestsBlocked);
      }
    }
    setProtection(true);
    const row = { url, loadMsProtectedMedian: median(on), loadMsUnprotectedMedian: median(off), runsProtected: on, runsUnprotected: off, transferKbProtectedMedian: median(kbOn), transferKbUnprotectedMedian: median(kbOff), requestsBlocked: blocked };
    rows.push(row);
    console.log(`load ${url}: protected ${row.loadMsProtectedMedian} ms / ${row.transferKbProtectedMedian} KB, unprotected ${row.loadMsUnprotectedMedian} ms / ${row.transferKbUnprotectedMedian} KB, blocked ${blocked}`);
  }
  report.pageLoad = { method: 'Navigation Timing loadEventEnd, HTTP cache cleared before every load, 3 loads per mode in alternating order, cookie-less profile (consent dialogs shown)', rows };
}

// ------------------------------------------------------------------ video

async function videoCpu(): Promise<void> {
  const tab: Tab = win().createTab({ url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ' });
  await sleep(500);
  await waitUntil(() => !tab.loading, 30_000);
  // The probe carries a user-gesture flag, like the user's first click on the page.
  const playing = async () => (await tab.webContents!.executeJavaScript(`(() => { const v = document.querySelector('#movie_player video'); return !!v && !v.paused && v.currentTime > 1 && !document.querySelector('#movie_player').classList.contains('ad-showing'); })()`, true).catch(() => false)) as boolean;
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline && !(await playing())) await sleep(1000);
  if (!(await playing())) {
    report.video = { error: 'video did not start within 45 s' };
    closeTabs();
    return;
  }
  app.getAppMetrics(); // resets the CPU sampling interval
  const samples: number[] = [];
  for (let i = 0; i < 30; i++) {
    await sleep(1000);
    samples.push(app.getAppMetrics().reduce((sum, m) => sum + m.cpu.percentCPUUsage, 0));
  }
  const info = (await tab.webContents!.executeJavaScript(`(() => { const v = document.querySelector('#movie_player video'); const q = v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : null; return { width: v.videoWidth, height: v.videoHeight, dropped: q ? q.droppedVideoFrames : null, total: q ? q.totalVideoFrames : null }; })()`).catch(() => null)) as Record<string, number> | null;
  report.video = {
    method: 'Sum of percentCPUUsage of all browser processes (100 = one logical core), sampled once per second for 30 s of playback',
    cpuPercentMean: Math.round((samples.reduce((a, b) => a + b, 0) / samples.length) * 10) / 10,
    cpuPercentMax: Math.round(Math.max(...samples) * 10) / 10,
    logicalCores: (await import('node:os')).cpus().length,
    resolution: info ? `${info.width}x${info.height}` : null,
    droppedFrames: info?.dropped ?? null,
    totalFrames: info?.total ?? null,
    memoryMb: totalMemoryMb(),
  };
  console.log(`video: ${JSON.stringify(report.video)}`);
  closeTabs();
}

// ------------------------------------------------------------------ soak

async function soak(): Promise<void> {
  const body = `<!doctype html><title>soak</title><body>${'<p>Lorem ipsum dolor sit amet, consectetur adipiscing elit.</p>'.repeat(200)}<script>window.data = Array.from({ length: 20000 }, (_, i) => ({ i, s: 'x' + i }));</script></body>`;
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://soak.localhost:${(server.address() as AddressInfo).port}/`;
  const cycles = 300;
  const tabsBefore = win().tabs.length;
  const checkpoints: { cycle: number; mainRssMb: number; totalMb: number; processes: number }[] = [];
  const snapshot = (cycle: number) => checkpoints.push({ cycle, mainRssMb: Math.round(process.memoryUsage().rss / 1048576), totalMb: totalMemoryMb(), processes: app.getAppMetrics().length });
  // Warm-up, so one-time allocations are not counted as growth.
  for (let i = 0; i < 20; i++) {
    const tab = win().createTab({ url: `${url}?warm=${i}` });
    await waitUntil(() => !tab.loading, 10_000);
    win().closeTab(tab);
  }
  await sleep(3000);
  snapshot(0);
  const started = Date.now();
  let failures = 0;
  for (let i = 1; i <= cycles; i++) {
    const tab = win().createTab({ url: `${url}?n=${i}` });
    await sleep(30);
    if (!(await waitUntil(() => !tab.loading, 10_000))) failures += 1;
    win().closeTab(tab);
    if (i % 100 === 0) {
      await sleep(3000);
      snapshot(i);
    }
  }
  server.close();
  const first = checkpoints[0]!;
  const last = checkpoints[checkpoints.length - 1]!;
  report.soak = {
    method: `${cycles} cycles of opening a tab, loading a local page and closing it; memory read after a 3 s pause`,
    cycles, seconds: Math.round((Date.now() - started) / 1000), loadFailures: failures, tabsBefore, tabsLeftOpen: win().tabs.length,
    checkpoints, mainProcessGrowthMb: last.mainRssMb - first.mainRssMb, totalGrowthMb: last.totalMb - first.totalMb, processesBefore: first.processes, processesAfter: last.processes,
  };
  console.log(`soak: ${JSON.stringify(report.soak)}`);
}

// ------------------------------------------------------------------

// ------------------------------------------------------------------ cookie dialogs

const spread = (values: number[]) => {
  const v = [...values].sort((a, b) => a - b);
  const q = (p: number) => Math.round(v[Math.floor(p * (v.length - 1))]! * 10) / 10;
  return { n: v.length, median: q(0.5), p10: q(0.1), p90: q(0.9) };
};

async function consentCost(): Promise<void> {
  let port = 0;
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    if (url.pathname === '/frame') return res.end('<!doctype html><html><body><p>frame content</p></body></html>');
    const frames = Array.from({ length: 6 }, (_, i) => `<iframe src="http://f${i}.localhost:${port}/frame"></iframe>`).join('');
    res.end(`<!doctype html><html><head><title>bench</title></head><body><h1>page</h1><p>${'text '.repeat(400)}</p>${frames}
<script>window.longTasks = 0; new PerformanceObserver((list) => { for (const e of list.getEntries()) window.longTasks += e.duration; }).observe({ type: 'longtask', buffered: true });</script></body></html>`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  const url = `http://bench.localhost:${port}/`;
  const cpuSeconds = () => app.getAppMetrics().filter((m) => m.type === 'Tab').reduce((sum, m) => sum + (m.cpu.cumulativeCPUUsage ?? 0), 0);
  const runs: Record<'on' | 'off', { load: number[]; longTasks: number[]; cpuMs: number[] }> = { on: { load: [], longTasks: [], cpuMs: [] }, off: { load: [], longTasks: [], cpuMs: [] } };
  const rounds = Number(process.env.BENCH_ROUNDS ?? 24);
  for (let round = 0; round < rounds + 1; round++) {
    for (const mode of round % 2 ? (['on', 'off'] as const) : (['off', 'on'] as const)) {
      const s = services.settings.get();
      services.updateSettings({ ...s, privacy: { ...s.privacy, rejectCookieBanners: mode === 'on' } });
      const cpuBefore = cpuSeconds();
      const tab = win().createTab({ url });
      await sleep(100);
      await waitUntil(() => !tab.loading, 20_000);
      await sleep(3000);
      const wc = tab.webContents!;
      const page = (await wc.executeJavaScript(`({ load: performance.getEntriesByType('navigation')[0].loadEventEnd, longTasks: window.longTasks })`)) as { load: number; longTasks: number };
      const cpuMs = (cpuSeconds() - cpuBefore) * 1000;
      win().closeTab(tab);
      await sleep(300);
      if (round === 0) continue; // warm-up
      runs[mode].load.push(page.load);
      runs[mode].longTasks.push(page.longTasks);
      runs[mode].cpuMs.push(cpuMs);
    }
  }
  server.close();
  const result = Object.fromEntries((['off', 'on'] as const).map((mode) => [mode, { loadMs: spread(runs[mode].load), longTaskMs: spread(runs[mode].longTasks), rendererCpuMs: spread(runs[mode].cpuMs) }]));
  report.consent = result;
  console.log('consent', JSON.stringify(result, null, 1));
}

async function main(): Promise<void> {
  mkdirSync(outDir, { recursive: true });
  mkdirSync(profileDir, { recursive: true });
  prepareApp({ userDataDir: profileDir });
  services = await startBrowser({ initialSettings: (d) => ({ ...d, general: { ...d.general, restoreSession: false }, tabs: { ...d.tabs, hibernateInactive: false } }) });
  if (!(await waitUntil(() => services.adblock.engines !== null && !services.adblock.status().updating, 240_000))) throw new Error('filters not ready');
  if (parts.has('soak')) await soak();
  if (parts.has('load')) await loadBenchmark();
  if (parts.has('video')) await videoCpu();
  if (parts.has('consent')) await consentCost();
  writeFileSync(join(outDir, `bench-browser-${[...parts].join('-')}.json`), JSON.stringify(report, null, 2));
  console.log('bench finished');
  app.exit(0);
}

main().catch((error) => {
  console.error('bench failed', error);
  app.exit(1);
});
