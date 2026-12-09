/**
 * OpenNull Onion against the REAL Tor network, with the bundled tor.exe (scripts/fetch-tor.mjs).
 * Not part of `npm run test:e2e` (needs the Internet and contacts the Tor network). Run by hand:
 *
 *   node scripts/build.mjs --e2e && <electron> apps/desktop/dist/e2e/onionlive.cjs
 *
 * Results: .e2e-tmp/results-onion-live.json. It records what was observed; it does not and cannot
 * prove anonymity.
 */
import { app, netLog } from 'electron';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareApp, startBrowser } from '../../apps/desktop/src/main/bootstrap.js';
import type { Services } from '../../apps/desktop/src/main/services.js';
import type { Tab } from '../../apps/desktop/src/main/tab.js';

/** The Tor Project's own onion service (torproject.org). */
const TORPROJECT_ONION = '2gzyxa5ihm7nsggfxnu52rck2vv4rvmdlkiu3zzui5du4xyclen53wid.onion';
const outDir = join(process.cwd(), '.e2e-tmp');
const profileDir = mkdtempSync(join(tmpdir(), 'browser-onion-live-'));
const netLogFile = join(profileDir, 'netlog.json');
const results: { name: string; status: 'pass' | 'fail'; detail: string; ms: number }[] = [];
const observations: Record<string, unknown> = {};
let services!: Services;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
async function waitFor<T>(probe: () => T | null | undefined | false | Promise<T | null | undefined | false>, label: string, timeout = 60_000): Promise<T> {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timeout waiting for ${label}`);
    await sleep(100);
  }
}
function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`assertion failed: ${message}`);
}
async function test(name: string, fn: () => Promise<void>): Promise<void> {
  const started = Date.now();
  try {
    await fn();
    results.push({ name, status: 'pass', detail: '', ms: Date.now() - started });
  } catch (error) {
    results.push({ name, status: 'fail', detail: error instanceof Error ? error.message : String(error), ms: Date.now() - started });
  }
  const last = results[results.length - 1]!;
  console.log(`${last.status === 'pass' ? 'PASS' : 'FAIL'}  ${name}${last.detail ? `  — ${last.detail}` : ''}  (${last.ms} ms)`);
}
async function loaded(tab: Tab, url: string, timeout = 90_000): Promise<void> {
  tab.loadUrl(url);
  await waitFor(() => !tab.loading && (tab.interstitial || tab.webContents?.getURL()), `load of ${url}`, timeout);
  assert(!tab.interstitial, `${url} showed a warning page (${tab.interstitial?.info.kind}: ${tab.interstitial?.info.detail})`);
}

async function main(): Promise<void> {
  mkdirSync(outDir, { recursive: true });
  prepareApp({ userDataDir: profileDir });
  await app.whenReady();
  await netLog.startLogging(netLogFile, { captureMode: 'default' });
  services = await startBrowser({ noInitialWindows: true, initialSettings: (d) => ({ ...d, general: { ...d.general, restoreSession: false } }) });
  let tab!: Tab;

  await test('bootstrap: the bundled Tor connects to the Tor network', async () => {
    assert(services.onion.status().available, 'bundled tor.exe present');
    const started = Date.now();
    services.onion.newWindow();
    await waitFor(() => services.onion.status().phase === 'connected' || services.onion.status().phase === 'failed', 'Tor connected', 180_000);
    const status = services.onion.status();
    assert(status.phase === 'connected', `phase ${status.phase}, error ${status.error}, log ${status.log.join(' | ')}`);
    observations.bootstrapSeconds = Math.round((Date.now() - started) / 100) / 10;
    observations.torVersion = status.torVersion;
    observations.builtCircuits = status.builtCircuits;
    tab = services.windows.windows.find((w) => w.isOnion)!.activeTab!;
  });

  await test('check: check.torproject.org reports the request as coming from Tor (API and page)', async () => {
    const result = await services.onion.check();
    observations.check = result;
    assert(result.isTor === true, `check result ${JSON.stringify(result)}`);
    await loaded(tab, 'https://check.torproject.org/');
    const text = await tab.webContents!.executeJavaScript('document.body.innerText');
    observations.checkPageFirstLine = String(text).split('\n').find((l: string) => l.trim()) ?? '';
    assert(/Congratulations/i.test(String(text)), `page says: ${observations.checkPageFirstLine}`);
  });

  await test('onion service: the Tor Project\'s onion address loads', async () => {
    await loaded(tab, `http://${TORPROJECT_ONION}/`);
    observations.onionTitle = tab.webContents!.getTitle();
    assert(tab.toState().connection === 'onion', 'connection state onion');
  });

  await test('WebRTC: no ICE candidate with an address on a real page', async () => {
    const candidates = (await tab.webContents!.executeJavaScript(`new Promise((resolve) => {
      const found = [];
      const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
      pc.createDataChannel('x');
      pc.onicecandidate = (e) => { if (e.candidate) found.push(e.candidate.candidate); };
      pc.createOffer().then((o) => pc.setLocalDescription(o));
      setTimeout(() => resolve(found), 4000);
    })`)) as string[];
    observations.webrtcCandidates = candidates.length;
    const leaking = candidates.filter((c) => /(\d{1,3}\.){3}\d{1,3}|[0-9a-f]{1,4}(:[0-9a-f]{0,4}){2,}/i.test(c.split(' ')[4] ?? ''));
    assert(leaking.length === 0, `candidates with addresses: ${leaking.join(' | ')}`);
  });

  await test('identity: after "new identity" the check still reports Tor (exit may change)', async () => {
    const before = (observations.check as { ip: string | null }).ip;
    await services.onion.newIdentity();
    await sleep(1500);
    const result = await services.onion.check();
    observations.checkAfterNewIdentity = result;
    observations.exitChanged = result.ip !== before;
    assert(result.isTor === true, `check result ${JSON.stringify(result)}`);
  });

  await test('DNS: no resolver job for any name visited through Tor', async () => {
    await netLog.stopLogging();
    const data = JSON.parse(readFileSync(netLogFile, 'utf8')) as { constants: { logEventTypes: Record<string, number> }; events: { type: number; params?: unknown }[] };
    const names = new Map(Object.entries(data.constants.logEventTypes).map(([name, id]) => [id, name]));
    const jobs = data.events.filter((e) => names.get(e.type) === 'HOST_RESOLVER_MANAGER_JOB').map((e) => (e.params as { host?: string } | undefined)?.host ?? '').filter(Boolean);
    observations.resolverJobs = [...new Set(jobs)];
    const leaks = jobs.filter((h) => /torproject\.org|\.onion/.test(h));
    assert(leaks.length === 0, `resolver jobs: ${leaks.join(', ')}`);
  });

  await test('shutdown: disconnect ends the bundled tor.exe', async () => {
    const running = () =>
      Number(
        execFileSync('powershell', ['-NoProfile', '-Command', `@(Get-CimInstance Win32_Process -Filter "Name='tor.exe'" | Where-Object { $_.ExecutablePath -like '*vendor*tor*' }).Count`], { encoding: 'utf8' }).trim(),
      );
    assert(running() >= 1, 'bundled tor.exe running before');
    await services.onion.disconnect();
    assert(services.onion.status().phase === 'off', 'phase off');
    await waitFor(() => running() === 0, 'tor.exe gone', 10_000);
  });

  console.log(JSON.stringify(observations, null, 2));
  writeFileSync(join(outDir, 'results-onion-live.json'), JSON.stringify({ electron: process.versions.electron, chrome: process.versions.chrome, date: new Date().toISOString(), observations, results }, null, 2));
  services.onion.shutdown();
  try {
    rmSync(profileDir, { recursive: true, force: true });
  } catch {
    /* temp folder */
  }
  app.exit(results.some((r) => r.status === 'fail') ? 1 : 0);
}

main().catch((error) => {
  console.error('live Onion test crashed', error);
  app.exit(2);
});
