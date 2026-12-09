import { app, Menu, nativeTheme, net } from 'electron';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { AppDatabase, BookmarkStore, DownloadStore, HistoryStore, KeyValueStore, PermissionStore, SettingsStore, SiteSettingsStore, StatsStore } from '@browser/database';
import { createTextFetcher, type FetchText } from '@browser/filter-manager';
import { BRANDING, isHttpUrl, type Settings } from '@browser/shared';
import { AdblockService } from './adblock-service.js';
import { AuthService } from './auth.js';
import { ConsentRules, installConsentIpc } from './consent.js';
import { installContentIpc } from './content-ipc.js';
import { DownloadService } from './downloads.js';
import { installApiIpc } from './ipc.js';
import { OnionService, bundledTor, type OnionOptions } from './onion/onion-service.js';
import { PATHS } from './paths.js';
import { PermissionService } from './permissions.js';
import { ProxyService, webRtcPolicyFor, type ProxyOptions } from './proxy.js';
import { registerInternalScheme } from './protocol.js';
import { RequestPipeline } from './request-pipeline.js';
import type { Services } from './services.js';
import { WebSessions } from './web-sessions.js';
import { WindowManager } from './window-manager.js';
import { YouTubeService } from './youtube-service.js';
import { runShutdownSteps } from './shutdown-steps.js';

export interface StartOptions {
  /** Overrides the profile directory (tests). */
  userDataDir?: string;
  /** Replaces network access for filter lists (tests). */
  filterFetch?: FetchText;
  /** Compile filter engines in-process instead of the utility process (tests). */
  inlineCompile?: boolean;
  /** Do not open any window automatically (tests). */
  noInitialWindows?: boolean;
  /** Initial settings applied before anything starts (tests). */
  initialSettings?: (defaults: Settings) => Settings;
  /** Replaces the shipped scriptlet library (tests). */
  scriptletLibrary?: { path: string; sha256: string };
  /** Replaces the shipped filter baseline; null starts without one (tests). */
  baseline?: { manifestPath: string; dataDir: string } | null;
  /** How long web requests wait for the first filter engine (tests). */
  readyTimeoutMs?: number;
  /** Replaces the filter compiler process and its time limit (tests of a compiler that hangs). */
  filterWorker?: { path: string; timeoutMs: number };
  /** Points the YouTube module at a local stand-in page (tests). */
  youtubeTesting?: { hosts: string[]; rewrite: (rule: string) => string };
  /** OpenNull Onion: stand-in Tor and check address (tests). */
  onion?: OnionOptions;
  /** Proxy for web pages (tests). */
  proxy?: ProxyOptions;
}

function urlsFromArgv(argv: string[]): string[] {
  return argv.slice(1).filter((arg) => isHttpUrl(arg) && arg.length < 4096);
}

/**
 * DNS prefetching off in every page process. Electron hands a page's DNS hints (<link rel="dns-prefetch">)
 * straight to the host resolver, ignoring the session's proxy: in an Onion window that was a DNS lookup
 * outside Tor (found by tests/e2e/onion.ts). In normal windows it let pages trigger lookups for hosts
 * that are never loaded. Appended after any value given on the command line, so it cannot be switched back on.
 */
function disableDnsPrefetching(): void {
  const ours = 'dnsPrefetchingEnabled=false';
  const given = app.commandLine.getSwitchValue('blink-settings');
  app.commandLine.appendSwitch('blink-settings', given ? `${given},${ours}` : ours);
}

/** Things that must happen before Electron's `ready` event. */
export function prepareApp(options: StartOptions = {}): void {
  app.setName(BRANDING.productName);
  if (options.userDataDir) app.setPath('userData', options.userDataDir);
  // Portable build: keep the profile next to the executable instead of in the user's AppData.
  else if (process.env.PORTABLE_EXECUTABLE_DIR) app.setPath('userData', join(process.env.PORTABLE_EXECUTABLE_DIR, `${BRANDING.productName}-Data`));
  registerInternalScheme();
  disableDnsPrefetching();
  // No remote debugging port, no default menu with developer shortcuts for the trusted UI.
  Menu.setApplicationMenu(null);
}

export async function startBrowser(options: StartOptions = {}): Promise<Services> {
  const userDataDir = app.getPath('userData');
  mkdirSync(userDataDir, { recursive: true });
  const { db, recoveredFrom } = AppDatabase.open(join(userDataDir, 'browser.db'));
  if (recoveredFrom) console.warn(`[database] damaged database moved to ${recoveredFrom}; started with a fresh one`);
  const kv = new KeyValueStore(db);
  const settingsStore = new SettingsStore(kv);
  if (options.initialSettings) settingsStore.save(options.initialSettings(settingsStore.get()));

  // Must be decided before the GPU process starts.
  if (!settingsStore.get().performance.hardwareAcceleration) app.disableHardwareAcceleration();

  await app.whenReady();
  nativeTheme.themeSource = settingsStore.get().appearance.theme;

  const services = {
    userDataDir,
    db,
    kv,
    settings: settingsStore,
    bookmarks: new BookmarkStore(db),
    history: new HistoryStore(db),
    downloadStore: new DownloadStore(db),
    permissionStore: new PermissionStore(db),
    siteSettings: new SiteSettingsStore(db),
    stats: new StatsStore(db, kv),
  } as Services;

  services.updateSettings = (next: Settings): Settings => {
    const previous = services.settings.get();
    const saved = services.settings.save(next);
    if (previous.appearance.theme !== saved.appearance.theme) services.windows.applyTheme();
    const youtubeChanged = JSON.stringify(previous.youtube) !== JSON.stringify(saved.youtube);
    if (youtubeChanged) services.youtube.onSettingsChanged(previous.youtube.disabledPatches);
    if (youtubeChanged || JSON.stringify(previous.adblock) !== JSON.stringify(saved.adblock)) services.adblock.onSettingsChanged();
    if (youtubeChanged) services.windows.broadcast('youtube-status', services.youtube.status());
    if (previous.tabs.blockAutoplay !== saved.tabs.blockAutoplay || previous.onion.javascript !== saved.onion.javascript || previous.onion.strict !== saved.onion.strict) services.windows.onWebPreferencesChanged();
    if (!previous.onion.strict && saved.onion.strict) {
      // "Display only" has to hold for every open Onion page at once, not from its next load on:
      // their scripts stop now, and what Onion pages stored before goes too.
      for (const window of services.windows.windows) if (window.isOnion) for (const tab of window.tabs) tab.enforceCurrentPreferences();
      void services.sessions.current('onion')?.clearStorageData().catch(() => undefined);
    }
    if (previous.onion.letterboxing !== saved.onion.letterboxing) for (const window of services.windows.windows) if (window.isOnion) window.relayout();
    if (previous.appearance.forceDarkPages !== saved.appearance.forceDarkPages) services.windows.refreshPageColors();
    const proxyChanged = JSON.stringify(previous.proxy) !== JSON.stringify(saved.proxy);
    if (proxyChanged) services.proxy.applyAll();
    if (webRtcPolicyFor(previous) !== webRtcPolicyFor(saved)) {
      const policy = webRtcPolicyFor(saved);
      // Onion windows keep their own, strictest policy.
      for (const window of services.windows.windows) if (!window.isOnion) for (const tab of window.tabs) if (tab.kind === 'web') tab.webContents?.setWebRTCIPHandlingPolicy(policy);
    }
    services.windows.broadcast('settings-changed', saved);
    return saved;
  };

  services.windows = new WindowManager(services);
  services.pipeline = new RequestPipeline(services, services.windows.pageContext);
  services.permissions = new PermissionService(services);
  services.auth = new AuthService(services);
  services.youtube = new YouTubeService(services, options.youtubeTesting ?? null);
  services.downloads = new DownloadService(services);
  services.onion = new OnionService(services, options.onion, () => bundledTor(PATHS.torDir));
  // Before the sessions: the normal session gets its proxy configuration when it is created.
  services.proxy = new ProxyService(services, options.proxy);
  services.sessions = new WebSessions(services);
  services.sessions.onionHooks = { configure: (target) => services.onion.configureSession(target), gate: (target, details) => services.onion.gate(target, details) };

  const systemSession = services.sessions.system;
  const fetchText = options.filterFetch ?? createTextFetcher((url, init) => net.fetch(url, { ...init, session: systemSession } as RequestInit) as never);
  // Loads engines synchronously (profile cache, else the shipped baseline) – protection exists before any window does.
  services.adblock = new AdblockService({
    dir: join(userDataDir, 'filters'),
    getSettings: () => services.settings.get(),
    fetchText,
    onChange: () => {
      services.windows.broadcast('adblock-status', services.adblock.status());
      services.windows.pushAllStates();
    },
    inlineCompile: options.inlineCompile === true,
    workerPath: options.filterWorker?.path ?? PATHS.filterWorker,
    compileTimeoutMs: options.filterWorker?.timeoutMs,
    scriptletLibraryPath: options.scriptletLibrary?.path ?? PATHS.scriptletLibrary,
    scriptletSha256: options.scriptletLibrary?.sha256,
    baseline: options.baseline === undefined ? { manifestPath: PATHS.baselineManifest, dataDir: PATHS.baselineData } : options.baseline,
    readyTimeoutMs: options.readyTimeoutMs,
    builtinLists: () => services.youtube.builtinLists(),
  });

  installApiIpc(services);
  installContentIpc(services);
  installConsentIpc(services, new ConsentRules(PATHS.consentRules));

  // ---- application-wide hardening
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event) => event.preventDefault());
    // Default for anything that is not explicitly wired as a tab: no new windows.
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  });
  // Client certificates are never sent automatically.
  app.on('select-client-certificate', (event, _wc, _url, _list, callback) => {
    event.preventDefault();
    (callback as (certificate?: Electron.Certificate) => void)();
  });
  // Invalid TLS certificates are always rejected (no listener calls callback(true)).
  nativeTheme.on('updated', () => services.windows.applyTheme());
  const flushTimer = setInterval(() => services.stats.flush(), 5000);
  flushTimer.unref();

  app.on('second-instance', (_event, argv) => {
    const urls = urlsFromArgv(argv);
    const window = services.windows.focusedWindow();
    if (!window) {
      services.windows.createWindow({ isPrivate: false, urls });
      return;
    }
    if (urls.length) urls.forEach((url) => window.createTab({ url }));
    if (window.win.isMinimized()) window.win.restore();
    window.win.focus();
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('activate', () => {
    if (services.windows.windows.length === 0) services.windows.createWindow({ isPrivate: false });
  });
  let cleanedUp = false;
  let wiping: 'no' | 'running' | 'done' = 'no';
  app.on('before-quit', (event) => {
    if (cleanedUp) return;
    // "Clear on exit": deleting cookies, cache and storage is asynchronous. Hold the exit until it
    // is done (at most a few seconds) – otherwise the process would be gone before anything was deleted.
    if (services.settings.get().privacy.clearDataOnExit && wiping !== 'done') {
      event.preventDefault();
      if (wiping === 'running') return;
      wiping = 'running';
      for (const window of [...services.windows.windows]) window.win.hide();
      const timeout = new Promise<void>((resolve) => setTimeout(resolve, 8000));
      void Promise.race([services.sessions.clearWebData({ cookies: true, cache: true, storage: true }).then(() => services.sessions.web.flushStorageData()), timeout])
        .catch((error: unknown) => console.error('[shutdown] clearing data failed', error))
        .finally(() => {
          wiping = 'done';
          app.quit();
        });
      return;
    }
    cleanedUp = true;
    // Order matters. This event comes first, then every window closes (and stores its bounds),
    // then 'will-quit'. The session is saved here, while all windows still exist, and frozen –
    // otherwise the windows closing one after another would overwrite it with fewer and fewer tabs.
    runShutdownSteps([
      ['tor', () => services.onion.shutdown()],
      ['downloads', () => services.downloads.shutdown()],
      ['session', () => services.windows.markCleanExit()],
    ]);
  });
  app.on('will-quit', () => {
    // All windows are gone: nothing writes to the database after this point.
    const clearOnExit = services.settings.get().privacy.clearDataOnExit;
    runShutdownSteps([
      ...(clearOnExit
        ? ([
            ['history', () => services.history.clearSince(0)],
            // The list of open tabs is history as well.
            ['tab list', () => services.windows.forgetSession()],
          ] as const)
        : []),
      ['windows', () => services.windows.stop()],
      // Also here: the quit may not have passed through 'before-quit' (e.g. last window closed).
      ['tor', () => services.onion.shutdown()],
      ['filters', () => services.adblock.stop()],
      ['statistics', () => services.stats.flush()],
      ['database', () => services.db.close()],
    ]);
  });

  services.adblock.start();
  services.windows.startHibernation();
  // `--no-session-restore` starts with a clean window (troubleshooting, measurements).
  if (!options.noInitialWindows) services.windows.openInitialWindows(urlsFromArgv(process.argv), { restore: !app.commandLine.hasSwitch('no-session-restore') });
  return services;
}
