import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { OnBeforeRequestListenerDetails, Session } from 'electron';
import { OFF_STATUS, hostnameOf, type OnionCheckResult, type OnionStatus } from '@browser/shared';
import type { Services } from '../services.js';
import { TorControl, parseKeyValues, type ControlReply } from './tor-control.js';

/** How the Tor program is started. Production: the bundled tor.exe; tests: a stand-in. */
export interface TorLaunch {
  command: string;
  args: string[];
  env?: Record<string, string>;
  /** Directory with geoip / geoip6 (optional). */
  dataDir?: string;
}

export interface OnionOptions {
  /** Replaces the bundled Tor program (tests). */
  launch?: TorLaunch;
  /** Address of the connection check (tests use a stand-in reachable only through the stand-in Tor). */
  checkUrl?: string;
  /** How long Tor may take to write its control port file. */
  startTimeoutMs?: number;
}

const CHECK_URL = 'https://check.torproject.org/api/ip';
/** Port 9 ("discard") on loopback: where an Onion session points while Tor is not running. Nothing listens there. */
const BLACKHOLE_PROXY = 'socks5://127.0.0.1:9';
const NETWORK_SCHEME = /^(?:https?|wss?):/i;
const LOG_LINES = 30;
/** Languages only; Chromium adds the weights (the header becomes "en-US,en;q=0.9"). */
export const ONION_ACCEPT_LANGUAGE = 'en-US,en';

/** Bundled Tor of this installation, if present. */
export function bundledTor(torDir: string): TorLaunch | null {
  const exe = join(torDir, 'tor', process.platform === 'win32' ? 'tor.exe' : 'tor');
  if (!existsSync(exe)) return null;
  return { command: exe, args: [], dataDir: join(torDir, 'data') };
}

/** Quotes a value for torrc (C-style string). */
function torrcString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * OpenNull Onion: runs the official Tor program as a child process and routes the Onion windows'
 * session through its SOCKS port.
 *
 * Fail-closed in three layers:
 *  1. The Onion session's only proxy is Tor's SOCKS5 port (Chromium resolves host names through
 *     SOCKS5, not locally). There is no DIRECT fallback; loopback is not bypassed either. While Tor is
 *     not running, the session points at a port where nothing listens.
 *  2. Every network request of the Onion session passes `gate()`: it is refused unless Tor reports a
 *     finished bootstrap and the session's proxy is confirmed to be the current SOCKS port.
 *  3. If Tor exits or its control connection breaks, the gate closes immediately.
 */
export class OnionService {
  private state: OnionStatus = { ...OFF_STATUS };
  private child: ChildProcess | null = null;
  private control: TorControl | null = null;
  private readonly proxyPort = new WeakMap<Session, number | null>();
  private pollTimer: NodeJS.Timeout | null = null;
  private starting: Promise<void> | null = null;
  private generation = 0;
  private readonly baseDir: string;

  constructor(private readonly services: Services, private readonly options: OnionOptions = {}, private readonly defaultLaunch: () => TorLaunch | null) {
    this.baseDir = join(services.userDataDir, 'onion');
    this.state.available = this.launch() !== null;
  }

  private launch(): TorLaunch | null {
    return this.options.launch ?? this.defaultLaunch();
  }

  status(): OnionStatus {
    return { ...this.state, log: [...this.state.log], windows: this.services.windows.windows.filter((w) => w.scope === 'onion').length };
  }

  get connected(): boolean {
    return this.state.phase === 'connected';
  }

  private update(patch: Partial<OnionStatus>): void {
    this.state = { ...this.state, ...patch };
    this.services.windows.broadcast('onion-status', this.status());
    this.services.windows.pushAllStates();
  }

  private addLog(line: string): void {
    const log = [...this.state.log, line.slice(0, 400)];
    this.state.log = log.slice(-LOG_LINES);
  }

  // ------------------------------------------------------------------ session hooks

  /** Called for every new Onion session before a window uses it. */
  configureSession(target: Session): void {
    this.proxyPort.set(target, null);
    // The same language header for every Onion user (as Tor Browser does), instead of the system language.
    // navigator.language inside pages still reports the system language (docs/ONION.md, limitations).
    target.setUserAgent(target.getUserAgent(), ONION_ACCEPT_LANGUAGE);
    // Chromium's own preconnects and DNS prefetching are not used: every connection is made on demand through the proxy.
    void this.applyProxy(target);
  }

  private async applyProxy(target: Session): Promise<void> {
    const port = this.connected ? this.state.socksPort : null;
    this.proxyPort.set(target, null);
    await target.setProxy({
      mode: 'fixed_servers',
      proxyRules: port ? `socks5://127.0.0.1:${port}` : BLACKHOLE_PROXY,
      // "<-loopback>" removes Chromium's implicit bypass for localhost: even local addresses go to Tor (which refuses them).
      proxyBypassRules: '<-loopback>',
    });
    await target.closeAllConnections();
    // Only now is the proxy known to be in place.
    this.proxyPort.set(target, port);
  }

  gate(target: Session, details: OnBeforeRequestListenerDetails): boolean {
    if (!NETWORK_SCHEME.test(details.url)) return true;
    const port = this.proxyPort.get(target);
    const open = this.connected && port !== null && port !== undefined && port === this.state.socksPort;
    if (!open && details.resourceType === 'mainFrame' && details.webContentsId !== undefined) {
      const tab = this.services.windows.tabByWebContentsId(details.webContentsId);
      const url = details.url;
      // "Connect": once Tor is ready, every tab still showing this page loads its address (retryWaitingTabs).
      tab?.pageContext.showInterstitial({ kind: 'onion-offline', url, host: hostnameOf(url), detail: '', canProceed: true }, () => void this.connect());
    }
    return open;
  }

  // ------------------------------------------------------------------ life cycle

  connect(): Promise<void> {
    if (this.state.phase === 'connected') return Promise.resolve();
    this.starting ??= this.start().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private async start(): Promise<void> {
    const launch = this.launch();
    if (!launch) {
      this.update({ ...OFF_STATUS, phase: 'failed', available: false, error: 'tor-missing' });
      return;
    }
    const generation = ++this.generation;
    this.update({ ...OFF_STATUS, available: true, phase: 'starting', summary: '', log: [] });
    const dir = this.baseDir;
    const portFile = join(dir, 'control-port');
    const cookieFile = join(dir, 'control-cookie');
    try {
      mkdirSync(join(dir, 'data'), { recursive: true });
      rmSync(portFile, { force: true });
      // Only our options count: an empty defaults file, so a torrc of another Tor installation is never read.
      const torrc = [
        'SocksPort 127.0.0.1:auto',
        'ControlPort 127.0.0.1:auto',
        `ControlPortWriteToFile ${torrcString(portFile)}`,
        'CookieAuthentication 1',
        `CookieAuthFile ${torrcString(cookieFile)}`,
        `DataDirectory ${torrcString(join(dir, 'data'))}`,
        'ClientOnly 1',
        'AvoidDiskWrites 1',
        // Tor exits by itself when this process is gone (crash, kill), so no Tor is left running.
        `__OwningControllerProcess ${process.pid}`,
        'Log notice stdout',
        ...(launch.dataDir && existsSync(join(launch.dataDir, 'geoip')) ? [`GeoIPFile ${torrcString(join(launch.dataDir, 'geoip'))}`, `GeoIPv6File ${torrcString(join(launch.dataDir, 'geoip6'))}`] : []),
      ];
      writeFileSync(join(dir, 'torrc'), `${torrc.join('\n')}\n`);
      writeFileSync(join(dir, 'torrc-defaults'), '');
    } catch (error) {
      return this.fail(generation, `setup: ${(error as Error).message}`);
    }

    const child = spawn(launch.command, [...launch.args, '-f', join(dir, 'torrc'), '--defaults-torrc', join(dir, 'torrc-defaults')], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, ...launch.env },
    });
    this.child = child;
    let output = '';
    const onOutput = (chunk: Buffer) => {
      output = (output + chunk.toString('utf8')).slice(-8192);
      const lines = output.split(/\r?\n/);
      output = lines.pop() ?? '';
      for (const line of lines) if (/\[(warn|err)\]/i.test(line)) this.addLog(line.trim());
    };
    child.stdout?.on('data', onOutput);
    child.stderr?.on('data', onOutput);
    child.on('error', (error) => this.fail(generation, `start: ${error.message}`));
    child.on('exit', (code, signal) => {
      if (this.child === child) this.child = null;
      if (generation === this.generation && this.state.phase !== 'stopping' && this.state.phase !== 'off') this.fail(generation, `exited: ${signal ?? code}`);
    });

    // Tor writes its control port once it listens.
    const deadline = Date.now() + (this.options.startTimeoutMs ?? 30_000);
    let port = 0;
    while (Date.now() < deadline && generation === this.generation && this.child === child) {
      try {
        const match = /PORT=127\.0\.0\.1:(\d+)/.exec(readFileSync(portFile, 'utf8'));
        if (match) {
          port = Number(match[1]);
          break;
        }
      } catch {
        /* not written yet */
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (generation !== this.generation || this.child !== child) return;
    if (!port) return this.fail(generation, 'no-control-port');

    try {
      const control = await TorControl.open(port);
      this.control = control;
      control.onClose = () => {
        if (this.control === control) this.control = null;
        if (generation === this.generation && this.state.phase !== 'stopping' && this.state.phase !== 'off') this.fail(generation, 'control-closed');
      };
      control.onEvent = (reply) => this.onEvent(reply);
      const cookie = readFileSync(cookieFile);
      await control.command(`AUTHENTICATE ${cookie.toString('hex')}`);
      // The control connection owns Tor: if it closes (this process ends), Tor exits.
      await control.command('TAKEOWNERSHIP');
      const version = await control.getInfo('version');
      const listeners = await control.getInfo('net/listeners/socks');
      const socks = /127\.0\.0\.1:(\d+)/.exec(listeners);
      if (!socks) return this.fail(generation, 'no-socks-port');
      await control.command('SETEVENTS STATUS_CLIENT CIRC WARN ERR');
      this.update({ torVersion: version.split(' ')[0] ?? version, socksPort: Number(socks[1]) });
      this.pollTimer = setInterval(() => void this.poll(generation), 500);
      await this.poll(generation);
    } catch (error) {
      return this.fail(generation, `control: ${(error as Error).message}`);
    }
  }

  private async poll(generation: number): Promise<void> {
    const control = this.control;
    if (!control || generation !== this.generation) return;
    try {
      const phase = parseKeyValues(await control.getInfo('status/bootstrap-phase'));
      const progress = Number(phase.PROGRESS ?? 0);
      const established = (await control.getInfo('status/circuit-established')) === '1';
      const circuits = await control.getInfo('circuit-status');
      const built = circuits.split('\n').filter((line) => / BUILT /.test(` ${line} `)).length;
      if (generation !== this.generation) return;
      const ready = progress >= 100 && established;
      if (ready && this.state.phase === 'starting') {
        this.state.phase = 'connected';
        // Point every open Onion session at the now known SOCKS port; the gate opens once that is confirmed.
        const current = this.services.sessions.current('onion');
        if (current) await this.applyProxy(current);
        this.retryWaitingTabs();
      } else if (!ready && this.state.phase === 'connected') {
        // Tor lost its circuits (network gone). Requests are refused until Tor is ready again.
        this.state.phase = 'starting';
      }
      this.update({ progress, summary: phase.SUMMARY ?? '', builtCircuits: built });
    } catch {
      /* the control connection reports its own failure */
    }
  }

  /** Tabs that were stopped because Tor was not ready load their address now. */
  private retryWaitingTabs(): void {
    for (const window of this.services.windows.windows) {
      if (!window.isOnion) continue;
      for (const tab of window.tabs) {
        const info = tab.interstitial?.info;
        if (info?.kind === 'onion-offline') tab.loadUrl(info.url, { traversal: true });
      }
    }
  }

  private onEvent(reply: ControlReply): void {
    const text = reply.lines.join(' ');
    if (/^(WARN|ERR) /.test(text)) {
      this.addLog(text);
      this.services.windows.broadcast('onion-status', this.status());
    }
  }

  private fail(generation: number, error: string): void {
    if (generation !== this.generation) return;
    // First close the gate (phase), then repoint the session: applyProxy reads the phase.
    this.state.phase = 'failed';
    this.generation += 1;
    this.stopPolling();
    this.closeOnionConnections();
    const child = this.child;
    this.child = null;
    this.control?.close();
    this.control = null;
    if (child && child.exitCode === null) child.kill();
    this.update({ phase: 'failed', error, progress: 0, builtCircuits: 0, socksPort: null });
  }

  private stopPolling(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  /** Open sockets of the Onion session go away with Tor; nothing may linger on an old circuit. */
  private closeOnionConnections(): void {
    const current = this.services.sessions.current('onion');
    if (current) void this.applyProxy(current).catch(() => undefined);
  }

  async disconnect(): Promise<void> {
    if (this.state.phase === 'off') return;
    this.generation += 1;
    this.update({ phase: 'stopping' });
    this.stopPolling();
    const child = this.child;
    const control = this.control;
    this.child = null;
    this.control = null;
    try {
      await control?.command('SIGNAL HALT');
    } catch {
      /* Tor may already be gone */
    }
    control?.close();
    if (child && child.exitCode === null) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          child.kill();
          resolve();
        }, 5000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    this.closeOnionConnections();
    this.update({ ...OFF_STATUS, available: this.launch() !== null });
  }

  /** Application exit: Tor must not outlive the browser. Synchronous on purpose. */
  shutdown(): void {
    this.generation += 1;
    this.stopPolling();
    this.control?.close();
    this.control = null;
    if (this.child && this.child.exitCode === null) this.child.kill();
    this.child = null;
  }

  // ------------------------------------------------------------------ identity

  /** New circuits for new connections; open connections of the Onion session are closed. Cookies stay. */
  async newCircuit(): Promise<void> {
    if (!this.control || !this.connected) throw new Error('not connected');
    await this.control.command('SIGNAL NEWNYM');
    const current = this.services.sessions.current('onion');
    if (current) await current.closeAllConnections();
    this.update({ lastNewnym: Date.now() });
  }

  /**
   * Discards the Onion session with all its data, requests new circuits, opens a fresh Onion window and
   * then closes the old ones. In that order: closing the old windows first would quit the browser when
   * they were its only windows. The old windows' late "closed" events do not touch the new session
   * (WebSessions.release only counts windows of the current session).
   */
  async newIdentity(): Promise<void> {
    const old = this.services.windows.windows.filter((w) => w.scope === 'onion');
    // Nothing of the old identity may load while it is being taken apart.
    for (const window of old) for (const tab of window.tabs) tab.stop();
    await this.services.sessions.discard('onion');
    if (this.control && this.connected) {
      await this.control.command('SIGNAL NEWNYM');
      this.update({ lastNewnym: Date.now() });
    }
    this.newWindow();
    for (const window of old) if (!window.win.isDestroyed()) window.win.close();
  }

  newWindow(url?: string): void {
    this.services.windows.createWindow({ isPrivate: true, onion: true, urls: url ? [url] : undefined });
    void this.connect();
  }

  // ------------------------------------------------------------------ verification

  /**
   * Asks check.torproject.org – through the Onion session, i.e. through Tor – whether the request
   * arrived from a Tor exit. This is the only place the browser claims anything about the exit.
   */
  async check(): Promise<OnionCheckResult> {
    const time = Date.now();
    if (!this.connected) return { time, isTor: null, ip: null, error: 'not-connected' };
    const borrowed = this.services.sessions.current('onion') === null;
    const target = this.services.sessions.acquire('onion');
    try {
      if (this.proxyPort.get(target) !== this.state.socksPort) await this.applyProxy(target);
      const response = await target.fetch(this.options.checkUrl ?? CHECK_URL, { credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(30_000) });
      if (!response.ok) return { time, isTor: null, ip: null, error: `http ${response.status}` };
      const body = (await response.json()) as { IsTor?: unknown; IP?: unknown };
      if (typeof body.IsTor !== 'boolean') return { time, isTor: null, ip: null, error: 'unexpected answer' };
      const ip = typeof body.IP === 'string' && body.IP.length <= 64 ? body.IP : null;
      return { time, isTor: body.IsTor, ip, error: null };
    } catch (error) {
      return { time, isTor: null, ip: null, error: (error as Error).message.slice(0, 200) };
    } finally {
      if (borrowed) void this.services.sessions.release('onion', target);
    }
  }
}
