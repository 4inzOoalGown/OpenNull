// Shared code of the cross-browser measurements (scripts/compare/*.mjs).
//
// Every browser is started as a normal, visible desktop application with a fresh
// temporary profile and is driven from outside through its debugging protocol:
//   - Chromium browsers (this browser's development build, Edge, Brave): Chrome DevTools Protocol
//   - Firefox: WebDriver BiDi
// The same page scripts run in all of them, so the numbers are comparable.
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync, copyFileSync, cpSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * Path of the Electron binary to run development builds with.
 *
 * On Windows machines with NVIDIA capture software the GPU process of a program whose
 * executable path is very long (observed: 221 characters and more) exits with a stack-buffer
 * error as soon as audio starts (docs/BUG_REPORT.md, ENV-001). A checkout deep inside a user
 * profile hits that limit, an installed browser does not. To test and measure what users get,
 * the binary is run from a copy in a short path when the original path is long.
 */
export function electronBinary() {
  const require = createRequire(import.meta.url);
  const original = require('electron');
  if (process.platform !== 'win32' || original.length < 150) return original;
  const target = join(tmpdir(), `on-electron-${require('electron/package.json').version}`);
  const exe = join(target, 'electron.exe');
  if (!existsSync(exe)) cpSync(dirname(original), target, { recursive: true });
  return exe;
}
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function waitFor(probe, label, timeout = 30_000, step = 100) {
  const deadline = Date.now() + timeout;
  for (;;) {
    let value = null;
    try {
      value = await probe();
    } catch {
      /* page not ready */
    }
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timeout waiting for ${label}`);
    await sleep(step);
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function powershell(script) {
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
}

/** All processes of one browser instance, found through the profile directory on their command line. */
export function processStats(profileDir) {
  const needle = profileDir.replace(/'/g, "''");
  const out = powershell(
    `$n=[regex]::Escape('${needle}'); Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match $n } | ForEach-Object { $p = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue; if ($p) { '{0}|{1}|{2}|{3}|{4}' -f $_.ProcessId, ($_.KernelModeTime + $_.UserModeTime), $p.PrivateMemorySize64, $p.WorkingSet64, (($_.CommandLine -replace '.*--type=([a-z-]+).*','$1') -replace '^".*','browser') } }`,
  );
  const processes = out.split(/\r?\n/).filter(Boolean).map((line) => {
    const [pid, cpu100ns, privateBytes, workingSet, type] = line.split('|');
    return { pid: Number(pid), cpuMs: Number(cpu100ns) / 10_000, privateMB: Number(privateBytes) / 1048576, workingSetMB: Number(workingSet) / 1048576, type: /^[a-z-]+$/.test(type) ? type : 'browser' };
  });
  return {
    processes,
    count: processes.length,
    cpuMs: processes.reduce((a, p) => a + p.cpuMs, 0),
    privateMB: Math.round(processes.reduce((a, p) => a + p.privateMB, 0)),
    workingSetMB: Math.round(processes.reduce((a, p) => a + p.workingSetMB, 0)),
  };
}

/** GPU load of the given processes right now (Windows performance counters), in percent of one engine. */
export function gpuUtilisation(pids) {
  if (pids.length === 0) return null;
  try {
    const filter = pids.map((p) => `pid_${p}_`).join('|');
    const out = powershell(
      `$s=(Get-Counter '\\GPU Engine(*)\\Utilization Percentage' -ErrorAction SilentlyContinue).CounterSamples | Where-Object { $_.InstanceName -match '${filter}' }; ` +
        `$d=($s | Where-Object { $_.InstanceName -match 'engtype_3D' } | Measure-Object CookedValue -Sum).Sum; $v=($s | Where-Object { $_.InstanceName -match 'engtype_Video' } | Measure-Object CookedValue -Sum).Sum; '{0:F1}|{1:F1}' -f $d, $v`,
    ).trim();
    const [gpu3d, video] = out.replace(/,/g, '.').split('|').map(Number);
    return { gpu3dPercent: gpu3d, videoDecodePercent: video };
  } catch {
    return null;
  }
}

/** Puts the browser's windows above all others without taking the keyboard focus, so the pages count as visible. */
export function keepOnTop(pids, on = true) {
  if (pids.length === 0) return;
  try {
    powershell(
      `Add-Type @'\nusing System;using System.Runtime.InteropServices;\npublic class OnTop { [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f); }\n'@; ` +
        `foreach ($id in ${pids.join(',')}) { $p = Get-Process -Id $id -ErrorAction SilentlyContinue; if ($p -and $p.MainWindowHandle -ne [IntPtr]::Zero) { [void][OnTop]::SetWindowPos($p.MainWindowHandle, [IntPtr](${on ? -1 : -2}), 0, 0, 0, 0, 0x0013) } }`,
    );
  } catch {
    /* measurement continues; visibility is checked from inside the page */
  }
}

/**
 * Gives the top-level windows of a browser instance exactly the same position and outer size.
 * Command-line size options are not honoured the same way by every browser (this browser has none),
 * and the player picks its resolution from its size – so this is set from outside for all of them.
 */
export function setWindowBounds(pids, [x, y, width, height]) {
  if (pids.length === 0) return;
  try {
    powershell(
      `Add-Type @'
using System;using System.Runtime.InteropServices;
public class Bounds { [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c); }
'@; ` +
        `foreach ($id in ${pids.join(',')}) { $p = Get-Process -Id $id -ErrorAction SilentlyContinue; if ($p -and $p.MainWindowHandle -ne [IntPtr]::Zero) { [void][Bounds]::ShowWindow($p.MainWindowHandle, 9); [void][Bounds]::SetWindowPos($p.MainWindowHandle, [IntPtr]::Zero, ${x}, ${y}, ${width}, ${height}, 0x0014) } }`,
    );
  } catch {
    /* reported by the inner size check of the caller */
  }
}

export function killProfile(profileDir) {
  try {
    const needle = profileDir.replace(/'/g, "''");
    powershell(`$n=[regex]::Escape('${needle}'); Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match $n } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`);
  } catch {
    /* already gone */
  }
}

// --------------------------------------------------------------------------------------------- protocols

class Connection {
  constructor(url) {
    this.url = url;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = [];
  }
  open() {
    return new Promise((resolve, reject) => {
      this.socket = new WebSocket(this.url);
      this.socket.addEventListener('open', () => resolve(this));
      this.socket.addEventListener('error', () => reject(new Error(`cannot connect to ${this.url}`)));
      this.socket.addEventListener('message', (event) => {
        const message = JSON.parse(event.data);
        if (message.id !== undefined && this.pending.has(message.id)) {
          const { resolve: done, reject: fail } = this.pending.get(message.id);
          this.pending.delete(message.id);
          if (message.error) fail(new Error(typeof message.error === 'string' ? `${message.error}: ${message.message}` : message.error.message));
          else done(message.result);
        } else {
          for (const listener of this.listeners) listener(message);
        }
      });
      this.socket.addEventListener('close', () => {
        for (const { reject: fail } of this.pending.values()) fail(new Error('connection closed'));
        this.pending.clear();
      });
    });
  }
  send(method, params = {}, extra = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params, ...extra }));
    });
  }
  close() {
    try {
      this.socket.close();
    } catch {
      /* ignore */
    }
  }
}

/** One page of a Chromium browser. */
class CdpPage {
  constructor(connection, sessionId) {
    this.connection = connection;
    this.sessionId = sessionId;
  }
  send(method, params) {
    return this.connection.send(method, params, { sessionId: this.sessionId });
  }
  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: false });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  }
  async addStartupScript(source) {
    await this.send('Page.enable');
    await this.send('Page.addScriptToEvaluateOnNewDocument', { source });
  }
  /**
   * Records every network request of this page from now on. Returns a function that yields the list:
   * { url, type, method, status, bytes (as transferred), blocked (reason, if the browser itself blocked it), failed }.
   */
  /** `options.initiators`: keep who started each request (script stack), for request tracing. */
  async recordNetwork(options = {}) {
    const requests = new Map();
    this.connection.listeners.push((message) => {
      if (message.sessionId !== this.sessionId || !message.method?.startsWith('Network.')) return;
      const p = message.params;
      if (message.method === 'Network.requestWillBeSent') {
        // A redirect reuses the request id; keep the first entry and note the hop.
        const known = requests.get(p.requestId);
        if (known && p.redirectResponse) {
          known.redirects = (known.redirects ?? 0) + 1;
          known.url = p.request.url;
          return;
        }
        requests.set(p.requestId, {
          url: p.request.url, method: p.request.method, type: p.type, status: null, bytes: 0, blocked: null, failed: null,
          id: p.requestId, at: Math.round(p.timestamp * 1000), frameId: p.frameId, postBytes: p.request.postData ? p.request.postData.length : p.request.hasPostData ? -1 : 0,
          initiator: options.initiators ? summariseInitiator(p.initiator) : undefined,
        });
      }
      const entry = requests.get(p.requestId);
      if (!entry) return;
      if (message.method === 'Network.responseReceived') {
        entry.status = p.response.status;
        entry.protocol = p.response.protocol;
        entry.fromCache = Boolean(p.response.fromDiskCache || p.response.fromServiceWorker || p.response.fromPrefetchCache);
        const t = p.response.timing;
        // Phases in ms (Chromium resource timing, relative to requestTime); -1 means "did not happen" (reused connection).
        if (t) entry.timing = { requestTime: Math.round(t.requestTime * 1000), dns: t.dnsStart >= 0 ? +(t.dnsEnd - t.dnsStart).toFixed(1) : -1, connect: t.connectStart >= 0 ? +(t.connectEnd - t.connectStart).toFixed(1) : -1, tls: t.sslStart >= 0 ? +(t.sslEnd - t.sslStart).toFixed(1) : -1, send: +t.sendStart.toFixed(1), headers: +t.receiveHeadersEnd.toFixed(1) };
      } else if (message.method === 'Network.loadingFinished') {
        entry.bytes = p.encodedDataLength;
        entry.doneAt = Math.round(p.timestamp * 1000);
      }
      else if (message.method === 'Network.dataReceived') entry.bytes = Math.max(entry.bytes, (entry.received = (entry.received ?? 0) + p.encodedDataLength));
      else if (message.method === 'Network.loadingFailed') {
        entry.failed = p.errorText;
        entry.blocked = p.blockedReason ?? (p.errorText === 'net::ERR_BLOCKED_BY_CLIENT' ? 'client' : null);
      }
    });
    await this.send('Network.enable');
    // Async parents (setTimeout, promise, …) in initiator stacks need the debugger's async stack tracking.
    if (options.asyncStacks) {
      await this.send('Debugger.enable').catch(() => undefined);
      await this.send('Debugger.setAsyncCallStackDepth', { maxDepth: 16 }).catch(() => undefined);
    }
    return () => [...requests.values()];
  }
  /** Body of a recorded response as bytes (Chromium keeps it for a while after the request finished). */
  async responseBody(requestId) {
    const r = await this.send('Network.getResponseBody', { requestId });
    return Buffer.from(r.body, r.base64Encoded ? 'base64' : 'utf8');
  }
  async navigate(url) {
    await this.send('Page.navigate', { url });
  }
  /** A real (trusted) key press, as if typed by the user. */
  async pressKey(key, code, keyCode) {
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: keyCode });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode });
  }
  async click(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  }
}

/**
 * Initiator of a request in a compact, comparable form: type plus the innermost script frames (sync and
 * async parents, marked "-- <reason>"). Frames of injected scripts (scriptlet wrappers) are only counted,
 * so they cannot push the page's own frames out of the window.
 */
function summariseInitiator(initiator) {
  if (!initiator) return null;
  const frames = [];
  let injected = 0;
  for (let stack = initiator.stack; stack && frames.length < 24; stack = stack.parent) {
    if (stack.description && frames.length) frames.push(`-- ${stack.description}`);
    for (const f of stack.callFrames ?? []) {
      if (frames.length >= 24) break;
      if (!f.url) {
        injected++;
        continue;
      }
      frames.push(`${f.functionName || '(anonymous)'} @ ${shortScriptUrl(f.url)}:${f.lineNumber + 1}:${f.columnNumber + 1}`);
    }
  }
  return { type: initiator.type, url: initiator.url ? shortScriptUrl(initiator.url) : undefined, injectedFrames: injected, frames };
}
function shortScriptUrl(url) {
  if (!url) return '(inline/injected)';
  try {
    const u = new URL(url);
    return `${u.hostname}${u.pathname}`.replace(/\/s\/player\/([0-9a-f]+)\//, '/s/player/$1/').slice(0, 90);
  } catch {
    return url.slice(0, 90);
  }
}

/** One tab of Firefox. */
class BidiPage {
  constructor(connection, context) {
    this.connection = connection;
    this.context = context;
  }
  async evaluate(expression) {
    // Results travel as JSON text so both protocols return plain values.
    const result = await this.connection.send('script.evaluate', { expression: `(async () => JSON.stringify(await (${expression})))()`, target: { context: this.context }, awaitPromise: true, resultOwnership: 'none' });
    if (result.type === 'exception') throw new Error(result.exceptionDetails?.text ?? 'script error');
    const value = result.result?.value;
    return value === undefined || value === 'undefined' ? undefined : JSON.parse(value);
  }
  async addStartupScript(source) {
    await this.connection.send('script.addPreloadScript', { functionDeclaration: `() => { ${source} }`, contexts: [this.context] });
  }
  /** Same result shape as CdpPage.recordNetwork. A request the browser (or an extension) stopped shows up as failed. */
  async recordNetwork() {
    const requests = new Map();
    this.connection.listeners.push((message) => {
      if (message.type !== 'event' || !message.method?.startsWith('network.')) return;
      const p = message.params;
      if (p.context !== this.context) return;
      const id = p.request?.request;
      if (message.method === 'network.beforeRequestSent') requests.set(id, { url: p.request.url, method: p.request.method, type: p.request.destination || p.request.initiatorType || 'other', status: null, bytes: 0, blocked: null, failed: null, at: p.timestamp });
      const entry = requests.get(id);
      if (!entry) return;
      if (message.method === 'network.responseCompleted') {
        entry.status = p.response.status;
        entry.bytes = p.response.bytesReceived ?? 0;
      } else if (message.method === 'network.fetchError') {
        entry.failed = p.errorText;
        entry.blocked = /BLOCKED|ABORT|CANCEL/i.test(p.errorText ?? '') ? 'client' : null;
      }
    });
    await this.connection.send('session.subscribe', { events: ['network.beforeRequestSent', 'network.responseCompleted', 'network.fetchError'], contexts: [this.context] });
    return () => [...requests.values()];
  }
  async navigate(url) {
    await this.connection.send('browsingContext.navigate', { context: this.context, url, wait: 'none' });
  }
  async pressKey(key) {
    const value = key.length === 1 ? key : { ArrowDown: '', Escape: '', Enter: '' }[key] ?? key;
    await this.connection.send('input.performActions', { context: this.context, actions: [{ type: 'key', id: 'kbd', actions: [{ type: 'keyDown', value }, { type: 'keyUp', value }] }] });
  }
  async click(x, y) {
    await this.connection.send('input.performActions', {
      context: this.context,
      actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [{ type: 'pointerMove', x: Math.round(x), y: Math.round(y) }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }] }],
    });
  }
}

// --------------------------------------------------------------------------------------------- browsers

const EDGE = `${process.env['ProgramFiles(x86)']}\\Microsoft\\Edge\\Application\\msedge.exe`;

/**
 * Known browsers. `dir` is where the portable copies were unpacked (scripts/compare/README.md).
 *  kind "cdp" / "bidi" selects the protocol; `label` goes into the reports.
 */
export function browserCatalog(portableDir) {
  const electron = electronBinary();
  return {
    // OPENNULL_APP_DIR: a frozen copy of the built app (scripts/compare/snapshot-app.mjs), so a long
    // measurement keeps measuring the same build while the source tree changes.
    opennull: { label: process.env.OPENNULL_APP_DIR ? `OpenNull (development build, snapshot ${basename(process.env.OPENNULL_APP_DIR)})` : 'OpenNull (development build of this source tree)', kind: 'cdp', exe: electron, appArgs: [process.env.OPENNULL_APP_DIR ?? join(root, 'apps', 'desktop')], opennull: true },
    // The released 0.1.0 (installed silently into a temp folder) as "previous filter engine" reference.
    // It blocks autoplay everywhere and applies that setting only to new tabs, so the measurement
    // switches the setting off and opens the page in a new tab.
    opennull010: { label: 'OpenNull 0.1.0 (released build, previous engine and scriptlet library)', kind: 'cdp', exe: join(tmpdir(), 'on-v010', 'OpenNull.exe'), opennull: true, legacy: true },
    edge: { label: 'Microsoft Edge', kind: 'cdp', exe: EDGE },
    brave: { label: 'Brave', kind: 'cdp', exe: join(portableDir, 'brave', 'brave.exe') },
    firefox: { label: 'Firefox + uBlock Origin', kind: 'bidi', exe: join(portableDir, 'firefox', 'core', 'firefox.exe'), extension: join(portableDir, 'dl', 'ublock.xpi') },
  };
}

const FIREFOX_PREFS = {
  'browser.shell.checkDefaultBrowser': false,
  'browser.aboutwelcome.enabled': false,
  'browser.startup.homepage_override.mstone': 'ignore',
  'datareporting.policy.dataSubmissionEnabled': false,
  'datareporting.healthreport.uploadEnabled': false,
  'toolkit.telemetry.reportingpolicy.firstRun': false,
  'app.update.enabled': false,
  'app.update.auto': false,
  'browser.tabs.warnOnClose': false,
  'browser.sessionstore.resume_from_crash': false,
  // Same condition as the Chromium browsers: media may start without a click.
  'media.autoplay.default': 0,
  'media.autoplay.blocking_policy': 0,
  'remote.active-protocols': 1,
  // Profile-installed, signed add-on is enabled without a prompt.
  'extensions.autoDisableScopes': 0,
  'extensions.enabledScopes': 15,
};

/**
 * Starts a browser with a fresh profile and returns a handle:
 *   page       the single tab that is driven
 *   profileDir where its processes can be found
 *   stats(), close()
 * `options.url` is opened at start; `options.env` and `options.args` are added to the launch.
 */
export async function launch(spec, options = {}) {
  if (!existsSync(spec.exe)) throw new Error(`${spec.label}: executable not found at ${spec.exe}`);
  const profileDir = options.profileDir ?? mkdtempSync(join(tmpdir(), 'cmp-'));
  const removeProfile = !options.profileDir;
  try {
    return await launchInto(spec, { ...options, profileDir, removeProfile });
  } catch (error) {
    // A launch that fails halfway must not leave a running browser behind (it would distort every later measurement).
    killProfile(profileDir);
    await sleep(1200);
    if (removeProfile) rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    throw error;
  }
}

async function launchInto(spec, options) {
  const profileDir = options.profileDir;
  const port = await freePort();
  const size = options.size ?? (TEST_SCREEN ? [TEST_SCREEN[2], TEST_SCREEN[3]] : [1600, 1000]);
  let child;
  let page;
  let connection;
  /** Filled at the end of this function; declared early because process events refer to it. */
  const handle = { exited: null };

  if (spec.kind === 'cdp') {
    const args = [
      ...(spec.appArgs ?? []),
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      '--no-first-run', '--no-default-browser-check', '--mute-audio',
      `--window-size=${size[0]},${size[1]}`, `--window-position=${DEFAULT_BOUNDS[0]},${DEFAULT_BOUNDS[1]}`,
      // `options.sessionRestore`: OpenNull restores the previous session (restart tests); measurements start empty.
      ...(spec.opennull ? (options.sessionRestore ? [] : ['--no-session-restore']) : ['--autoplay-policy=no-user-gesture-required', '--disable-session-crashed-bubble', '--hide-crash-restore-bubble']),
      ...(options.args ?? []),
      ...(spec.opennull ? ['--', options.url ?? 'https://example.com/'] : [options.url ?? 'https://example.com/']),
    ];
    // `options.log`: file that receives the browser's own console output (diagnosis of crashes).
    const logFd = options.log ? openSync(options.log, 'w') : null;
    child = spawn(spec.exe, args, { stdio: logFd === null ? 'ignore' : ['ignore', logFd, logFd], env: { ...process.env, ...(options.env ?? {}) }, detached: false });
    child.on('exit', (code, signal) => {
      handle.exited = { code, signal };
    });
    const version = await waitFor(() => fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json()), `${spec.label} debugging port`, 40_000, 200);
    connection = await new Connection(version.webSocketDebuggerUrl).open();
    let preferNewTarget = null;
    const settingsPatch = spec.legacy ? { tabs: { blockAutoplay: false }, ...(options.settingsPatch ?? {}) } : options.settingsPatch;
    if (spec.opennull && settingsPatch) {
      // This browser's settings are changed the way its own settings page does it: through the toolbar's API.
      const toolbar = await waitFor(async () => {
        const { targetInfos } = await connection.send('Target.getTargets');
        return targetInfos.find((t) => t.url.startsWith('opennull://chrome'));
      }, 'toolbar target', 20_000, 200);
      const { sessionId: toolbarSession } = await connection.send('Target.attachToTarget', { targetId: toolbar.targetId, flatten: true });
      // The toolbar document may still be loading; its bridge exists from its first script on.
      await waitFor(async () => (await connection.send('Runtime.evaluate', { expression: `typeof window.browser === 'object' && typeof window.browser.invoke === 'function'`, returnByValue: true }, { sessionId: toolbarSession })).result?.value === true, 'toolbar bridge', 20_000, 200);
      const result = await connection.send('Runtime.evaluate', { expression: `window.browser.invoke('settings.patch', ${JSON.stringify(settingsPatch)}).then(() => 'ok')`, awaitPromise: true, returnByValue: true }, { sessionId: toolbarSession });
      if (result.result?.value !== 'ok') throw new Error(`settings patch failed: ${JSON.stringify(result.exceptionDetails ?? result.result)}`);
      if (spec.legacy) {
        const before = new Set((await connection.send('Target.getTargets')).targetInfos.map((t) => t.targetId));
        await connection.send('Runtime.evaluate', { expression: `window.browser.invoke('tabs.create', { url: ${JSON.stringify(options.url ?? 'https://example.com/')} }).then(() => 'ok')`, awaitPromise: true, returnByValue: true }, { sessionId: toolbarSession });
        preferNewTarget = before;
      }
      await connection.send('Target.detachFromTarget', { sessionId: toolbarSession });
      await sleep(1500);
    }
    const wanted = new URL(options.url ?? 'https://example.com/').hostname;
    const target = await waitFor(async () => {
      const { targetInfos } = await connection.send('Target.getTargets');
      return targetInfos.find((t) => t.type === 'page' && /^https?:/.test(t.url) && (!preferNewTarget || !preferNewTarget.has(t.targetId)) && (new URL(t.url).hostname.endsWith(wanted.replace(/^www\./, '')) || t.url.includes('consent.')));
    }, `${spec.label} page target`, 40_000, 200);
    const { sessionId } = await connection.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
    page = new CdpPage(connection, sessionId);
    await page.send('Runtime.enable');
    page.browserVersion = version.Browser;
  } else {
    mkdirSync(join(profileDir, 'extensions'), { recursive: true });
    if (spec.extension && options.withExtension !== false) copyFileSync(spec.extension, join(profileDir, 'extensions', 'uBlock0@raymondhill.net.xpi'));
    writeFileSync(join(profileDir, 'user.js'), Object.entries(FIREFOX_PREFS).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n'));
    child = spawn(spec.exe, ['-profile', profileDir, '-no-remote', '-new-instance', `--remote-debugging-port=${port}`, '-width', String(size[0]), '-height', String(size[1]), ...(options.args ?? []), options.url ?? 'https://example.com/'], { stdio: 'ignore' });
    connection = await waitFor(() => new Connection(`ws://127.0.0.1:${port}/session`).open(), `${spec.label} BiDi port`, 60_000, 300);
    const session = await connection.send('session.new', { capabilities: {} });
    const tree = await waitFor(async () => {
      const { contexts } = await connection.send('browsingContext.getTree', {});
      return contexts.length ? contexts : null;
    }, 'firefox tab', 30_000);
    page = new BidiPage(connection, tree[0].context);
    page.browserVersion = `Firefox/${session.capabilities?.browserVersion ?? '?'}`;
  }

  Object.assign(handle, {
    spec,
    page,
    profileDir,
    version: page.browserVersion,
    stats: () => processStats(profileDir),
    onTop: (on = true) => keepOnTop(processStats(profileDir).processes.map((p) => p.pid), on),
    /**
     * OpenNull only: calls the browser's own API the way its own pages do. `scope` "chrome" uses the toolbar;
     * "page" uses an internal page (methods such as the filter log are only open to those), opened once in a
     * background tab so the measured tab stays in front.
     */
    async invoke(method, arg = null, scope = 'chrome') {
      if (!spec.opennull || spec.kind !== 'cdp') throw new Error('invoke is only available for OpenNull');
      const find = async (prefix) => (await connection.send('Target.getTargets')).targetInfos.find((t) => t.url.startsWith(prefix));
      let target = await find(scope === 'page' ? 'opennull://protection' : 'opennull://chrome');
      if (!target && scope === 'page') {
        await handle.invoke('tabs.create', { url: 'opennull://protection/', background: true });
        target = await waitFor(() => find('opennull://protection'), 'internal page', 15_000, 200);
      }
      if (!target) throw new Error(`${scope} target not found`);
      const { sessionId } = await connection.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
      await waitFor(async () => (await connection.send('Runtime.evaluate', { expression: `typeof window.browser === 'object' && typeof window.browser.invoke === 'function'`, returnByValue: true }, { sessionId })).result?.value === true, 'page bridge', 15_000, 200);
      try {
        const result = await connection.send('Runtime.evaluate', { expression: `window.browser.invoke(${JSON.stringify(method)}, ${JSON.stringify(arg)})`, awaitPromise: true, returnByValue: true }, { sessionId });
        if (result.exceptionDetails) throw new Error(`${method} failed: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`);
        return result.result?.value;
      } finally {
        await connection.send('Target.detachFromTarget', { sessionId }).catch(() => undefined);
      }
    },
    /** Same outer window size for every browser; returns the page's inner size afterwards. */
    async normalizeSize(bounds = DEFAULT_BOUNDS) {
      setWindowBounds(processStats(profileDir).processes.map((p) => p.pid), bounds);
      await sleep(800);
      return page.evaluate('({ innerWidth, innerHeight, devicePixelRatio })').catch(() => null);
    },
    async close() {
      connection?.close();
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      killProfile(profileDir);
      await sleep(1200);
      if (options.removeProfile) rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    },
  });
  return handle;
}

/** Answers a consent wall (YouTube / Google) with "reject all", if one is shown. Returns true if it clicked. */
export async function rejectConsent(page) {
  // Two forms exist: a separate page on consent.youtube.com / consent.google.com, and a dialog inside
  // the YouTube page itself. While the dialog is open YouTube keeps every video paused, so a
  // measurement without an answer would only measure the dialog.
  const clicked = await page
    .evaluate(
      `(() => {
        const wanted = /alle ablehnen|ablehnen|reject all|reject the use|reject|tout refuser/i;
        const label = (x) => x.innerText || x.value || x.getAttribute('aria-label') || '';
        const onConsentHost = /consent\\./.test(location.hostname);
        const dialog = document.querySelector('ytd-consent-bump-v2-lightbox, tp-yt-paper-dialog #content.ytd-consent-bump-v2-lightbox');
        const scope = onConsentHost ? document : dialog;
        if (!scope) return false;
        const b = [...scope.querySelectorAll('button, input[type=submit]')].find((x) => wanted.test(label(x)));
        if (b) b.click();
        return b ? (onConsentHost ? 'page' : 'dialog') : false;
      })()`,
    )
    .catch(() => false);
  if (clicked) await sleep(4000);
  return clicked;
}

/** True while YouTube's in-page consent dialog is open (it pauses playback). */
export function consentDialogOpen(page) {
  return page.evaluate(`(() => { const d = document.querySelector('ytd-consent-bump-v2-lightbox'); return !!d && d.getBoundingClientRect().height > 0; })()`).catch(() => false);
}

export function median(values) {
  const sorted = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : null;
}

export function machineInfo() {
  try {
    return powershell(`'{0}; {1}; {2} GB RAM; {3}; {4} Hz' -f (Get-CimInstance Win32_Processor).Name.Trim(), ((Get-CimInstance Win32_VideoController | Where-Object CurrentRefreshRate).Name -join ' + '), [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory/1GB), (Get-CimInstance Win32_OperatingSystem).Caption, ((Get-CimInstance Win32_VideoController | Where-Object CurrentRefreshRate).CurrentRefreshRate -join '/')`).trim();
  } catch {
    return 'unknown';
  }
}

/**
 * The measurements need pages that are really shown. While the display sleeps, Windows reports every
 * window as hidden. This wakes the display (a one-pixel mouse movement, immediately undone) and keeps
 * it on until the returned function is called. No power setting is changed permanently.
 */
/**
 * OPENNULL_TEST_SCREEN="x,y,width,height": open every measured window in this rectangle (e.g. a secondary
 * monitor), so measurements do not cover the screen someone is working on.
 */
const TEST_SCREEN = (() => {
  const parts = (process.env.OPENNULL_TEST_SCREEN ?? '').split(',').map(Number);
  return parts.length === 4 && parts.every(Number.isFinite) ? parts : null;
})();
const DEFAULT_BOUNDS = TEST_SCREEN ?? [40, 40, 1600, 1000];

/** Keeps the display from sleeping (a sleeping display makes Windows report every window as hidden). Never touches the mouse. */
export function keepDisplayAwake() {
  const script =
    `Add-Type @'\nusing System;using System.Runtime.InteropServices;\npublic class Awake { [DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f); [DllImport("user32.dll")] public static extern void mouse_event(uint f, int dx, int dy, uint d, UIntPtr e); }\n'@; ` +
    `while ($true) { [void][Awake]::SetThreadExecutionState(2147483651); Start-Sleep -Seconds 20 }`;
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { stdio: 'ignore', windowsHide: true });
  return () => {
    try {
      child.kill();
    } catch {
      /* ignore */
    }
  };
}

/**
 * Waits until YouTube's consent question (separate page or in-page dialog) has appeared and
 * answers it with "reject all". On a fresh profile it shows up several seconds after the first
 * page. Returns how it was answered ('page', 'dialog') or false if none appeared in time.
 */
export async function settleConsent(page, timeoutMs = 25_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const answered = await rejectConsent(page);
    if (answered) {
      await waitFor(async () => !(await consentDialogOpen(page)) && !(await page.evaluate('/consent\./.test(location.hostname)').catch(() => true)), 'consent to close', 15_000, 500).catch(() => undefined);
      return answered;
    }
    await sleep(1000);
  }
  return false;
}
