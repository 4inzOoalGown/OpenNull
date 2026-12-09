/**
 * End-to-end tests that need the browser to stop and start again on the same
 * profile. scripts/run-e2e.mjs runs this file once per phase:
 *
 *   RESTART_SCENARIO  session | crash | clear-on-exit | downloads | downloads-crash
 *   RESTART_PHASE     1 (prepare, then quit or die) | 2 (start again and check)
 *   RESTART_DIR       profile + working directory shared by both phases
 *   RESTART_PORT      fixed port of the fixture server (addresses must survive the restart)
 */
import { app } from 'electron';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { internalUrl } from '@browser/shared';
import type { FetchText } from '@browser/filter-manager';
import { prepareApp, startBrowser } from '../../apps/desktop/src/main/bootstrap.js';
import type { BrowserWindowController } from '../../apps/desktop/src/main/browser-window.js';
import type { Services } from '../../apps/desktop/src/main/services.js';
import type { Tab } from '../../apps/desktop/src/main/tab.js';
import { startFixtures, type Fixtures } from './fixtures.js';

const scenario = process.env.RESTART_SCENARIO ?? 'session';
const phase = Number(process.env.RESTART_PHASE ?? '1');
const dir = process.env.RESTART_DIR ?? '';
const port = Number(process.env.RESTART_PORT ?? '0');
const outDir = join(process.cwd(), '.e2e-tmp');
const downloadDir = join(dir, 'downloads');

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
const site = (path: string) => fixtures.url('site', path);
const win = (): BrowserWindowController => services.windows.windows.find((w) => !w.isPrivate)!;
async function settle(tab: Tab): Promise<void> {
  await sleep(80);
  await waitFor(() => !tab.loading, `load of ${tab.url}`);
  await sleep(80);
}
const js = <T>(tab: Tab, code: string) => tab.webContents!.executeJavaScript(code, true) as Promise<T>;

function finish(): never | void {
  const failed = results.filter((r) => r.status === 'fail');
  writeFileSync(join(outDir, `results-restart-${scenario}-${phase}.json`), JSON.stringify({ scenario, phase, results }, null, 2));
  console.log(`${results.length - failed.length} passed, ${failed.length} failed (restart: ${scenario}, phase ${phase})`);
  if (failed.length > 0) app.exit(1);
}

// ------------------------------------------------------------------------------------------------ phase 1

async function prepare(): Promise<void> {
  const window = win();
  if (scenario === 'session' || scenario === 'crash') {
    await test(`${scenario}: prepare tabs with history, a pinned tab and a group`, async () => {
      const first = window.tabs[0]!;
      first.navigateInput(site('/'));
      await waitFor(() => first.kind === 'web' && !first.loading, 'first page');
      await js(first, `document.getElementById('l').click()`);
      await waitFor(() => first.url.endsWith('/second.html') && !first.loading, 'second page in first tab');
      const pinned = window.createTab({ url: site('/long.html'), background: true });
      await settle(pinned);
      window.setPinned(pinned, true);
      const grouped = window.createTab({ url: site('/landing.html?x=1'), background: true });
      await settle(grouped);
      window.setTabGroup(grouped, window.saveGroup(null, 'Work', 'blue'));
      window.activateTab(first);
      equal(window.tabs.map((t) => t.url), [site('/long.html'), site('/second.html'), site('/landing.html?x=1')], 'tab order (pinned first)');
    });
    finish();
    if (scenario === 'crash') {
      // Wait for the periodic session save, then die without any shutdown code running.
      await sleep(2600);
      process.kill(process.pid);
    } else {
      app.quit();
    }
    return;
  }

  if (scenario === 'clear-on-exit') {
    await test('clear-on-exit: prepare cookies, storage, history and open tabs', async () => {
      const s = services.settings.get();
      services.updateSettings({ ...s, privacy: { ...s.privacy, clearDataOnExit: true } });
      const tab = window.tabs[0]!;
      tab.navigateInput(site('/set-cookie'));
      await waitFor(() => tab.kind === 'web' && !tab.loading, 'cookie page');
      tab.loadUrl(site('/storage.html'));
      await settle(tab);
      await js(tab, `localStorage.setItem('k', 'must-go'); document.cookie = 'persistent=1; path=/; max-age=86400'`);
      const state = await js<{ cookie: string; ls: string }>(tab, 'window.readState()');
      assert(state.cookie.includes('sid=normal123') && state.cookie.includes('persistent=1') && state.ls === 'must-go', 'data exists before exit');
      assert(services.history.count() >= 2, 'history exists before exit');
      await settle(window.createTab({ url: site('/second.html') }));
      await services.sessions.web.cookies.flushStore();
    });
    finish();
    app.quit();
    return;
  }

  if (scenario === 'downloads' || scenario === 'downloads-crash') {
    await test(`${scenario}: start a slow download and an executable that stays unconfirmed`, async () => {
      const tab = window.tabs[0]!;
      tab.navigateInput(site('/'));
      await waitFor(() => tab.kind === 'web' && !tab.loading, 'page');
      tab.webContents!.downloadURL(site('/setup.exe'));
      await waitFor(() => services.downloads.list('normal').find((d) => d.filename === 'setup.exe' && d.receivedBytes === 2048 && d.status === 'awaiting-confirmation'), 'held executable');
      await waitFor(() => existsSync(join(downloadDir, 'setup.exe.unconfirmed')), 'parked file written');
      tab.webContents!.downloadURL(site('/slow.bin'));
      await waitFor(() => services.downloads.list('normal').find((d) => d.filename === 'slow.bin' && d.receivedBytes > 16_000 && d.status === 'progressing'), 'slow download running');
      await sleep(700); // let the progress reach the database
      console.log(`      files while downloading: ${readdirSync(downloadDir).join(', ')}`);
    });
    finish();
    if (scenario === 'downloads-crash') process.kill(process.pid);
    else app.quit();
  }
}

// ------------------------------------------------------------------------------------------------ phase 2

async function check(): Promise<void> {
  if (scenario === 'session' || scenario === 'crash') {
    await test(`${scenario}: tabs, pin, group and the active tab come back; only the active tab is loaded`, async () => {
      const window = win();
      equal(services.windows.previousRunCrashed, scenario === 'crash', 'crash detection');
      equal(window.tabs.map((t) => t.url), [site('/long.html'), site('/second.html'), site('/landing.html?x=1')], 'tabs restored in order');
      equal(window.tabs.map((t) => t.pinned), [true, false, false], 'pinned state');
      assert(window.tabs[2]!.groupId !== null && window.groups.some((g) => g.id === window.tabs[2]!.groupId && g.name === 'Work'), 'group restored');
      assert(window.activeTab === window.tabs[1], 'active tab');
      equal(window.tabs.map((t) => t.discarded), [true, false, true], 'only the active tab has a renderer');
    });
    await test(`${scenario}: the restored tab has its back/forward history`, async () => {
      const tab = win().activeTab!;
      await waitFor(() => !tab.loading && tab.webContents?.getURL() === site('/second.html'), 'restored page loaded');
      equal(await js<string>(tab, 'document.title'), 'Second', 'page content');
      assert(tab.toState().canGoBack, 'back is available after the restart');
      tab.goBack();
      await waitFor(() => tab.webContents?.getURL() === site('/') && !tab.loading, 'back to the page before');
      assert(tab.toState().canGoForward, 'forward available');
      // A sleeping tab wakes up when it is selected.
      const pinned = win().tabs[0]!;
      win().activateTab(pinned);
      await waitFor(() => !pinned.discarded && !pinned.loading && pinned.title === 'Find', 'pinned tab woke up');
    });
    if (scenario === 'crash') {
      await test('crash: the session is restored even when "restore session" is switched off, and the user is told', async () => {
        equal(services.settings.get().general.restoreSession, false, 'setting is off in this scenario');
        const tab = win().createTab({});
        await settle(tab);
        equal(tab.url, internalUrl('newtab'), 'new-tab page');
        const context = (await tab.webContents!.executeJavaScript(`window.browser.invoke('page.context', null)`)) as { restoredAfterCrash: boolean };
        equal(context.restoredAfterCrash, true, 'new-tab page knows about the crash');
      });
    }
  }

  if (scenario === 'clear-on-exit') {
    await test('clear-on-exit: cookies, storage, history and the tab list are really gone after a normal exit', async () => {
      const window = win();
      equal(services.settings.get().privacy.clearDataOnExit, true, 'setting itself survived');
      equal(services.history.count(), 0, 'history is empty');
      equal(window.tabs.map((t) => t.url), [internalUrl('newtab')], 'no tab of the last session reopened');
      equal((await services.sessions.web.cookies.get({})).length, 0, 'no cookie left');
      const tab = window.tabs[0]!;
      tab.navigateInput(site('/storage.html'));
      await waitFor(() => tab.kind === 'web' && !tab.loading, 'storage page');
      equal(await js<{ cookie: string; ls: string | null }>(tab, 'window.readState()'), { cookie: '', ls: null }, 'page sees neither cookie nor storage');
    });
  }

  if (scenario === 'downloads' || scenario === 'downloads-crash') {
    await test(`${scenario}: unfinished downloads are reported correctly and leave no half-written files`, async () => {
      const list = services.downloads.list('normal');
      const slow = list.find((d) => d.filename === 'slow.bin');
      const exe = list.find((d) => d.filename === 'setup.exe');
      assert(slow && exe, 'both entries still listed');
      equal(slow.status, 'interrupted', 'running download → interrupted');
      equal(exe.status, 'cancelled', 'unconfirmed executable → cancelled');
      assert(slow.endedAt !== null && exe.endedAt !== null, 'both have an end time');
      const files = existsSync(downloadDir) ? readdirSync(downloadDir) : [];
      equal(files, [], 'download directory holds no leftover of the unfinished downloads');
      // Nothing is "active" any more: the toolbar shows no running download.
      equal(list.filter((d) => d.status === 'progressing' || d.status === 'paused' || d.status === 'awaiting-confirmation').length, 0, 'no entry pretends to be running');
    });
  }
  finish();
  app.quit();
}

async function main(): Promise<void> {
  if (!dir || !port) throw new Error('RESTART_DIR and RESTART_PORT are required');
  mkdirSync(outDir, { recursive: true });
  mkdirSync(downloadDir, { recursive: true });
  fixtures = await startFixtures(dir, port);
  const offline: FetchText = async () => {
    throw new Error('offline');
  };
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  prepareApp({ userDataDir: join(dir, 'profile') });
  services = await startBrowser({
    filterFetch: offline,
    baseline: null,
    readyTimeoutMs: 300,
    // Only the first phase writes settings; the second one must find them on disk.
    initialSettings: phase === 1
      ? (defaults) => ({
          ...defaults,
          general: { ...defaults.general, restoreSession: scenario !== 'crash' },
          downloads: { ...defaults.downloads, directory: downloadDir },
          adblock: { ...defaults.adblock, enabled: false },
        })
      : undefined,
  });
  await waitFor(() => win()?.tabs.length > 0, 'window');
  if (phase === 1) await prepare();
  else await check();
}

main().catch((error) => {
  console.error('restart runner crashed', error);
  app.exit(2);
});
