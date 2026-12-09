import { app, nativeTheme, screen, type Input, type Rectangle, type WebContents } from 'electron';
import {
  BRANDING, CHROME_HOST, INTERNAL_PAGES, IPC_EVENT_CHANNEL, hostnameOf, isAllowedSessionUrl, isHttpUrl, matchShortcut, safeParseUrl,
  type BrowserEventName, type BrowserEvents, type TabGroup,
} from '@browser/shared';
import { BrowserWindowController, type WindowInit } from './browser-window.js';
import type { PageContext } from './request-pipeline.js';
import type { Services } from './services.js';
import type { Tab, TabHistory, TabInit } from './tab.js';

interface SavedWindow {
  bounds: Rectangle;
  maximized: boolean;
  activeIndex: number;
  groups: TabGroup[];
  tabs: { url: string; title: string; pinned: boolean; groupId: string | null; history?: { entries: { url: string; title: string }[]; index: number } }[];
}
interface SavedSession {
  windows: SavedWindow[];
}

/** Saved history is data from disk: accept only what a tab could have produced itself. */
function sanitizeHistory(input: unknown, currentUrl: string): TabHistory | undefined {
  const h = input as { entries?: unknown; index?: unknown } | null | undefined;
  if (!h || !Array.isArray(h.entries) || typeof h.index !== 'number') return undefined;
  if (h.entries.length < 2 || h.entries.length > 60 || !Number.isInteger(h.index) || h.index < 0 || h.index >= h.entries.length) return undefined;
  const entries: TabHistory['entries'] = [];
  for (const e of h.entries as { url?: unknown; title?: unknown }[]) {
    if (!e || typeof e.url !== 'string' || e.url.length > 8192 || !(isHttpUrl(e.url) || e.url.startsWith('file://'))) return undefined;
    entries.push({ url: e.url, title: typeof e.title === 'string' ? e.title.slice(0, 300) : '' });
  }
  return entries[h.index]!.url === currentUrl ? { entries, index: h.index } : undefined;
}

const SESSION_KEY = 'session.current';
const CLEAN_EXIT_KEY = 'session.cleanExit';

export type UiScope = 'chrome' | 'page';

export class WindowManager {
  windows: BrowserWindowController[] = [];
  lastFocused: BrowserWindowController | null = null;
  private readonly tabsByContents = new Map<number, Tab>();
  private readonly chromeByContents = new Map<number, BrowserWindowController>();
  private sessionDirty = false;
  private sessionFrozen = false;
  private saveTimer: NodeJS.Timeout | null = null;
  private hibernateTimer: NodeJS.Timeout | null = null;
  /** True when the previous run did not shut down cleanly (crash, power loss). */
  previousRunCrashed = false;
  /**
   * Incremented whenever a setting changes that Chromium only reads when a view is created
   * (currently the autoplay policy). Tabs compare it with the generation of their own view.
   */
  webPrefsGeneration = 1;

  constructor(private readonly services: Services) {}

  // ----------------------------------------------------------------- registries

  registerTabContents(id: number, tab: Tab): void {
    this.tabsByContents.set(id, tab);
  }
  unregisterTabContents(id: number): void {
    this.tabsByContents.delete(id);
  }
  registerChrome(id: number, window: BrowserWindowController): void {
    this.chromeByContents.set(id, window);
  }
  unregisterChrome(id: number): void {
    this.chromeByContents.delete(id);
  }
  tabByWebContentsId(id: number): Tab | null {
    return this.tabsByContents.get(id) ?? null;
  }
  tabById(id: number): Tab | null {
    for (const window of this.windows) {
      const tab = window.tabs.find((t) => t.id === id);
      if (tab) return tab;
    }
    return null;
  }
  windowOfChrome(id: number): BrowserWindowController | null {
    return this.chromeByContents.get(id) ?? null;
  }

  /** Context for the request pipeline – only real web views of tabs qualify. */
  pageContext = (webContentsId: number | undefined): PageContext | null => {
    if (webContentsId === undefined) return null;
    const tab = this.tabsByContents.get(webContentsId);
    if (!tab || tab.kind !== 'web' || tab.webContents?.id !== webContentsId) return null;
    return tab.pageContext;
  };

  /**
   * Decides whether a WebContents is trusted UI, and of which kind. The frame
   * URL is checked as well, so a trusted view that somehow displayed foreign
   * content would still be refused.
   */
  scopeOf(sender: WebContents, frameUrl: string): UiScope | null {
    const url = safeParseUrl(frameUrl);
    if (!url || url.protocol !== `${BRANDING.internalScheme}:`) return null;
    if (this.chromeByContents.has(sender.id)) return url.hostname === CHROME_HOST ? 'chrome' : null;
    const tab = this.tabsByContents.get(sender.id);
    if (!tab) return null;
    const isInternalView = tab.kind === 'internal' && tab.webContents?.id === sender.id;
    const isInterstitial = tab.interstitial?.view.webContents.id === sender.id;
    if (!isInternalView && !isInterstitial) return null;
    return (INTERNAL_PAGES as readonly string[]).includes(url.hostname) ? 'page' : null;
  }

  matchShortcut(input: Input): string | null {
    return matchShortcut(input, process.platform === 'darwin');
  }

  // ----------------------------------------------------------------- windows

  createWindow(init: WindowInit): BrowserWindowController {
    if (!init.bounds && !init.restore) {
      const saved = this.services.kv.getJson<Rectangle>('window.bounds');
      const reference = this.lastFocused && !this.lastFocused.win.isDestroyed() ? this.lastFocused.win.getBounds() : null;
      if (reference) init.bounds = { ...reference, x: reference.x + 28, y: reference.y + 28 };
      else if (saved && this.isOnScreen(saved)) init.bounds = saved;
    }
    const window = new BrowserWindowController(this.services, init);
    this.windows.push(window);
    this.lastFocused = window;
    this.sessionFrozen = false;
    this.markSessionDirty();
    return window;
  }

  private isOnScreen(bounds: Rectangle): boolean {
    if (typeof bounds?.x !== 'number' || typeof bounds.width !== 'number' || bounds.width < 300 || bounds.height < 200) return false;
    return screen.getAllDisplays().some((d) => bounds.x < d.bounds.x + d.bounds.width - 50 && bounds.x + bounds.width > d.bounds.x + 50 && bounds.y >= d.bounds.y - 10 && bounds.y < d.bounds.y + d.bounds.height - 50);
  }

  focusedWindow(): BrowserWindowController | null {
    if (this.lastFocused && this.windows.includes(this.lastFocused)) return this.lastFocused;
    return this.windows[0] ?? null;
  }

  moveTabToNewWindow(tab: Tab): void {
    const source = tab.window;
    if (source.tabs.length < 2) return;
    const target = this.createWindow({ isPrivate: source.isPrivate, onion: source.isOnion, empty: true });
    source.releaseTab(tab);
    target.adoptTab(tab);
  }

  onWindowClosing(window: BrowserWindowController): void {
    if (!window.isPrivate && this.services.db.isOpen) {
      if (!window.win.isMaximized() && !window.win.isFullScreen()) this.services.kv.setJson('window.bounds', window.win.getBounds());
      // The last normal window keeps its tabs for the next start.
      if (this.windows.filter((w) => !w.isPrivate).length === 1) {
        this.saveSessionNow();
        this.sessionFrozen = true;
      }
    }
  }

  onWindowClosed(window: BrowserWindowController): void {
    this.windows = this.windows.filter((w) => w !== window);
    if (this.lastFocused === window) this.lastFocused = this.windows[0] ?? null;
    if (window.scope !== 'normal') void this.services.sessions.release(window.scope, window.session);
    if (window.isOnion) this.broadcast('onion-status', this.services.onion.status());
    this.markSessionDirty();
  }

  /**
   * Makes a changed creation-time preference effective for tabs that already exist: visible tabs are
   * rebuilt right away, background tabs when they are shown, reloaded or navigated next.
   * History, scroll position and form contents survive; a tab that is playing media is not interrupted.
   */
  onWebPreferencesChanged(): void {
    this.webPrefsGeneration += 1;
    for (const window of this.windows) window.activeTab?.refreshStalePreferences();
  }

  /** Re-evaluates forced dark mode, for all tabs or for the tabs showing `host`. */
  refreshPageColors(host?: string): void {
    for (const window of this.windows) {
      for (const tab of window.tabs) if (host === undefined || hostnameOf(tab.url) === host) tab.refreshPageColors();
    }
  }

  applyTheme(): void {
    nativeTheme.themeSource = this.services.settings.get().appearance.theme;
    for (const window of this.windows) window.applyTheme();
  }

  // ----------------------------------------------------------------- events to UI

  sendEvent<E extends BrowserEventName>(target: WebContents, event: E, payload: BrowserEvents[E]): void {
    if (!target.isDestroyed()) target.send(IPC_EVENT_CHANNEL, event, payload);
  }

  /** Sends an event to every trusted UI surface (all toolbars and all open internal pages). */
  broadcast<E extends BrowserEventName>(event: E, payload: BrowserEvents[E]): void {
    for (const window of this.windows) {
      window.sendToChrome(event, payload);
      for (const tab of window.tabs) {
        if (tab.kind === 'internal' && tab.webContents) this.sendEvent(tab.webContents, event, payload);
      }
    }
  }

  broadcastDownloads(): void {
    for (const window of this.windows) {
      const list = this.services.downloads.list(window.scope);
      window.sendToChrome('downloads-changed', list);
      for (const tab of window.tabs) if (tab.kind === 'internal' && tab.webContents) this.sendEvent(tab.webContents, 'downloads-changed', list);
    }
  }

  broadcastPermissionRequests(): void {
    const all = this.services.permissions.pendingRequests();
    for (const window of this.windows) {
      const ids = new Set(window.tabs.map((t) => t.id));
      window.sendToChrome('permission-request', all.filter((r) => ids.has(r.tabId)));
    }
  }

  broadcastAuthRequests(): void {
    const all = this.services.auth.pendingRequests();
    for (const window of this.windows) {
      const ids = new Set(window.tabs.map((t) => t.id));
      window.sendToChrome('auth-request', all.filter((r) => ids.has(r.tabId)));
    }
  }

  pushAllStates(): void {
    for (const window of this.windows) window.scheduleStatePush();
  }

  // ----------------------------------------------------------------- session persistence

  markSessionDirty(): void {
    this.sessionDirty = true;
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      if (this.sessionDirty) this.saveSessionNow();
    }, 2000);
    this.saveTimer.unref();
  }

  saveSessionNow(): void {
    if (this.sessionFrozen) return;
    this.sessionDirty = false;
    const windows: SavedWindow[] = [];
    for (const window of this.windows) {
      if (window.isPrivate || window.win.isDestroyed()) continue;
      const tabs = window.tabs.filter((t) => t.url && isAllowedSessionUrl(t.url));
      if (tabs.length === 0) continue;
      windows.push({
        bounds: window.win.getNormalBounds(),
        maximized: window.win.isMaximized(),
        activeIndex: Math.max(0, tabs.indexOf(window.activeTab as Tab)),
        groups: window.groups,
        // Back/forward history goes along (addresses and titles only – no page contents).
        tabs: tabs.map((t) => ({ url: t.url, title: t.title.slice(0, 300), pinned: t.pinned, groupId: t.groupId, history: t.captureHistory(false) ?? undefined })),
      });
    }
    this.services.kv.setJson(SESSION_KEY, { windows } satisfies SavedSession);
  }

  /** Opens the initial windows: restored session, crash recovery or a fresh window. */
  openInitialWindows(extraUrls: string[], options: { restore?: boolean } = {}): void {
    const settings = this.services.settings.get();
    this.previousRunCrashed = this.services.kv.get(CLEAN_EXIT_KEY) === '0';
    this.services.kv.set(CLEAN_EXIT_KEY, '0');
    const saved = this.services.kv.getJson<SavedSession>(SESSION_KEY);
    const shouldRestore = options.restore !== false && (settings.general.restoreSession || this.previousRunCrashed);
    let opened = 0;
    if (shouldRestore && saved && Array.isArray(saved.windows)) {
      for (const w of saved.windows.slice(0, 10)) {
        if (!w || !Array.isArray(w.tabs)) continue;
        const tabs: TabInit[] = w.tabs
          .filter((t) => t && typeof t.url === 'string' && isAllowedSessionUrl(t.url))
          .slice(0, 200)
          .map((t) => ({ url: t.url, title: typeof t.title === 'string' ? t.title : '', pinned: t.pinned === true, groupId: typeof t.groupId === 'string' ? t.groupId : null, history: sanitizeHistory(t.history, t.url) }));
        if (tabs.length === 0) continue;
        const groups = Array.isArray(w.groups) ? w.groups.filter((g) => g && typeof g.id === 'string' && typeof g.name === 'string').slice(0, 50) : [];
        this.createWindow({
          isPrivate: false,
          bounds: this.isOnScreen(w.bounds) ? w.bounds : undefined,
          maximized: w.maximized === true,
          restore: { tabs, activeIndex: Math.max(0, Math.min(Number(w.activeIndex) || 0, tabs.length - 1)), groups },
        });
        opened += 1;
      }
    }
    if (opened === 0) {
      const home = settings.startup.homepage;
      this.createWindow({ isPrivate: false, urls: extraUrls.length ? extraUrls : home ? [home] : undefined });
    } else {
      for (const url of extraUrls) this.focusedWindow()?.createTab({ url });
    }
  }

  /** Browser is quitting in an orderly way: store the complete session once and keep it as it is. */
  markCleanExit(): void {
    this.saveSessionNow();
    this.sessionFrozen = true;
    this.services.kv.set(CLEAN_EXIT_KEY, '1');
  }

  /** "Clear on exit": the list of open tabs is browsing history too. */
  forgetSession(): void {
    this.sessionFrozen = true;
    this.services.kv.setJson(SESSION_KEY, { windows: [] } satisfies SavedSession);
  }

  // ----------------------------------------------------------------- tab hibernation

  startHibernation(): void {
    this.hibernateTimer = setInterval(() => this.hibernateInactiveTabs(), 60_000);
    this.hibernateTimer.unref();
  }

  hibernateInactiveTabs(now = Date.now()): number {
    const { tabs } = this.services.settings.get();
    if (!tabs.hibernateInactive) return 0;
    const limit = tabs.hibernateAfterMinutes * 60_000;
    let count = 0;
    for (const window of this.windows) {
      for (const tab of window.tabs) {
        if (tab === window.activeTab || now - tab.lastActiveAt < limit || !tab.canHibernate()) continue;
        tab.discard();
        count += 1;
      }
    }
    return count;
  }

  stop(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    if (this.hibernateTimer) clearInterval(this.hibernateTimer);
  }

  quit(): void {
    app.quit();
  }
}
