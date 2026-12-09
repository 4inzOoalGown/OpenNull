import { WebContentsView, type WebContents, type WebPreferences } from 'electron';
import {
  BRANDING, GestureTracker, INTERNAL_PAGES, emptyCounts, isOnionHost, hostnameOf, internalUrl, isHttpUrl, isInternalUrl, isLocalOrPrivateHost, isProxyError, matchShortcut, proxyRulesFor, proxyServerLabel, resolveAddressInput, resolveSearchEngine, safeParseUrl,
  type BlockCounts, type BlockedPopup, type BrowsingScope, type ConnectionState, type CookieBannerResult, type GestureAction, type InterstitialInfo, type PageColors, type StatCategory, type TabState,
} from '@browser/shared';
import { checkContentNavigation, decidePopup, isAllowedBrowserInitiated, isCertificateError, isHttpsFallbackError } from '@browser/security-engine';
import type { BrowserWindowController } from './browser-window.js';
import { menuText, showPageContextMenu } from './menus.js';
import { PageDarkMode } from './page-dark-mode.js';
import { PATHS } from './paths.js';
import { webRtcPolicyFor } from './proxy.js';
import type { PageContext } from './request-pipeline.js';
import type { Services } from './services.js';

let nextTabId = 1;
const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
const MAX_BLOCKED_POPUPS = 50;
const FAVICON_MAX_BYTES = 200 * 1024;
const FAVICON_CACHE_LIMIT = 300;

/**
 * Icons are fetched by the browser process, once per icon URL: results (including "no usable icon")
 * are cached and concurrent requests for the same icon share one download. Private windows have
 * their own cache, which is dropped together with the private session.
 */
class FaviconCache {
  private readonly entries = new Map<string, string | null>();
  private readonly inFlight = new Map<string, Promise<string | null>>();

  get(iconUrl: string, fetchIcon: () => Promise<string | null>): Promise<string | null> {
    if (this.entries.has(iconUrl)) return Promise.resolve(this.entries.get(iconUrl) ?? null);
    let pending = this.inFlight.get(iconUrl);
    if (!pending) {
      pending = fetchIcon()
        .catch(() => null)
        .then((data) => {
          this.inFlight.delete(iconUrl);
          if (this.entries.size >= FAVICON_CACHE_LIMIT) this.entries.delete(this.entries.keys().next().value as string);
          this.entries.set(iconUrl, data);
          return data;
        });
      this.inFlight.set(iconUrl, pending);
    }
    return pending;
  }
  clear(): void {
    this.entries.clear();
  }
  get size(): number {
    return this.entries.size;
  }
}
export const faviconCaches: Record<BrowsingScope, FaviconCache> = { normal: new FaviconCache(), private: new FaviconCache(), onion: new FaviconCache() };

export interface TabInit {
  url?: string;
  title?: string;
  pinned?: boolean;
  groupId?: string | null;
  /** Create without loading anything (session restore, background memory saving). */
  discarded?: boolean;
  /** Adopt the WebContents Chromium created for an allowed window.open(). */
  adopt?: WebContents;
  /** Back/forward history to bring back when the tab is loaded (session restore). */
  history?: TabHistory;
}

/** History of a web tab that currently has no renderer (asleep or not yet restored). */
export interface TabHistory {
  entries: { url: string; title: string; pageState?: string }[];
  index: number;
}
const MAX_SAVED_ENTRIES = 30;

interface Interstitial {
  view: WebContentsView;
  info: InterstitialInfo;
  onProceed: (() => void) | null;
  /** URL of the navigation that was stopped; Chromium still commits its own error page for it. */
  failedUrl: string;
}

export function webPreferencesFor(kind: 'web' | 'internal', services: Services, window: BrowserWindowController): WebPreferences {
  const common: WebPreferences = {
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    spellcheck: false,
    safeDialogs: true,
    navigateOnDragDrop: false,
  };
  if (kind === 'internal') return { ...common, session: services.sessions.internal, preload: PATHS.internalPreload };
  return {
    ...common,
    session: window.session,
    preload: PATHS.contentPreload,
    // Runs the (sandboxed, API-less) content script in sub-frames too, so ads inside iframes are handled.
    nodeIntegrationInSubFrames: true,
    // Applies to tabs created after the setting changed.
    autoplayPolicy: services.settings.get().tabs.blockAutoplay ? 'document-user-activation-required' : 'no-user-gesture-required',
    // Onion windows: scripts can be switched off (Tor Browser's "safest" level does the same);
    // "display only" (onion.strict) switches them off whatever the JavaScript setting says.
    javascript: window.isOnion ? services.settings.get().onion.javascript && !services.settings.get().onion.strict : true,
  };
}

export class Tab {
  readonly id = nextTabId++;
  view: WebContentsView | null = null;
  kind: 'web' | 'internal' = 'web';
  url: string;
  title: string;
  favicon: string | null = null;
  loading = false;
  pinned: boolean;
  muted = false;
  audible = false;
  groupId: string | null;
  discarded: boolean;
  crashed = false;
  lastActiveAt = Date.now();
  mediaPlaying = false;
  counts: BlockCounts = emptyCounts();
  blockedPopups: BlockedPopup[] = [];
  interstitial: Interstitial | null = null;
  /** Committed URL of the main frame – the "page" every sub-request belongs to. */
  private committedUrl = '';
  private historyEntryId: number | null = null;
  private lastGestureAt = 0;
  private popupsSinceGesture = 0;
  /** Plain-HTTP URL the user originally asked for, when the navigation was upgraded to HTTPS. */
  private httpFallbackUrl: string | null = null;
  private destroyed = false;
  private interstitialShownAt = 0;
  /**
   * Internal pages and web pages live in different views (different privileges), and each view
   * has its own history. These two stacks connect them: URLs to return to when the view's own
   * history is exhausted. Without them "back" from a web page could never reach the new-tab page.
   */
  private backStack: string[] = [];
  private forwardStack: string[] = [];
  /** The next committed navigation of the web view was started by a history traversal of this tab. */
  private traversalPending = false;
  /** Generation of the web preferences this tab's view was created with (see WindowManager.webPrefsGeneration). */
  private prefsGeneration = 0;
  /** History to restore when a sleeping tab wakes up. */
  private sleepingHistory: TabHistory | null = null;
  /** Forced dark mode of the current web view; created the first time it is wanted. */
  private darkMode: PageDarkMode | null = null;
  private readonly gesture = new GestureTracker();
  /** A finished mouse gesture swallows the context menu of its own button release. */
  private gestureEndedAt = 0;

  readonly pageContext: PageContext;
  /** What the cookie dialog handling reported for the current page (any frame). */
  cookieBanner: CookieBannerResult | null = null;

  constructor(private readonly services: Services, public window: BrowserWindowController, init: TabInit) {
    this.url = init.url ?? '';
    this.title = init.title ?? '';
    this.pinned = init.pinned ?? false;
    this.groupId = init.groupId ?? null;
    this.discarded = init.discarded ?? false;
    if (this.discarded && init.history) this.sleepingHistory = init.history;
    const self = this;
    this.pageContext = {
      tabId: this.id,
      get pageUrl() {
        return self.committedUrl;
      },
      get isPrivate() {
        return self.window.isPrivate;
      },
      get scope() {
        return self.window.scope;
      },
      recordBlocked: (category) => this.recordBlocked(category),
      showInterstitial: (info, onProceed) => setImmediate(() => this.showInterstitial(info, onProceed)),
      noteHttpsUpgrade: (originalUrl) => {
        this.httpFallbackUrl = originalUrl;
      },
    };
    if (init.adopt) {
      this.kind = 'web';
      // Created by Chromium with the opener's preferences, which are the current ones.
      this.prefsGeneration = this.services.windows.webPrefsGeneration;
      this.attachView(new WebContentsView({ webContents: init.adopt }));
      this.url = init.adopt.getURL();
    } else if (!this.discarded) {
      this.loadUrl(this.url || this.window.newTabUrl());
    }
  }

  get webContents(): WebContents | null {
    return this.view && !this.view.webContents.isDestroyed() ? this.view.webContents : null;
  }

  // ----------------------------------------------------------------- view life cycle

  private attachView(view: WebContentsView): void {
    this.view = view;
    const wc = view.webContents;
    this.services.windows.registerTabContents(wc.id, this);
    if (this.kind === 'web') this.wireWebContents(wc);
    else this.wireInternalContents(wc);
    this.wireGestures(wc);
    wc.setAudioMuted(this.muted);
    this.window.onTabViewChanged(this);
  }

  private dropView(): void {
    const view = this.view;
    if (!view) return;
    this.view = null;
    const wc = view.webContents;
    this.darkMode = null;
    this.gesture.cancel();
    this.services.windows.unregisterTabContents(wc.id);
    this.services.permissions.onTabNavigated(wc.id, null);
    this.services.auth.cancelFor(wc.id);
    this.window.detachView(view);
    if (!wc.isDestroyed()) wc.close({ waitForBeforeUnload: false });
  }

  private ensureView(kind: 'web' | 'internal'): WebContentsView {
    if (this.view && this.kind === kind && !this.view.webContents.isDestroyed()) return this.view;
    this.dropView();
    this.kind = kind;
    this.prefsGeneration = this.services.windows.webPrefsGeneration;
    this.attachView(new WebContentsView({ webPreferences: webPreferencesFor(kind, this.services, this.window) }));
    return this.view!;
  }

  /** True when a setting that is fixed at view creation (autoplay policy) changed since this view was created. */
  private get hasStalePreferences(): boolean {
    return this.kind === 'web' && this.view !== null && this.prefsGeneration !== this.services.windows.webPrefsGeneration;
  }

  /**
   * Replaces the web view by a new one with current preferences and the same history
   * (including scroll positions and form contents of the entries). Returns false when there was nothing to carry over.
   */
  private recreateWebView(): boolean {
    const wc = this.webContents;
    if (!wc || this.kind !== 'web') return false;
    const entries = wc.navigationHistory.getAllEntries();
    const index = wc.navigationHistory.getActiveIndex();
    const zoom = wc.getZoomFactor();
    this.clearInterstitial();
    this.dropView();
    const view = this.ensureView('web');
    if (entries.length === 0) return false;
    this.loading = true;
    view.webContents.navigationHistory.restore({ entries, index: Math.max(0, Math.min(index, entries.length - 1)) }).then(
      () => {
        if (this.view === view && zoom !== 1) view.webContents.setZoomFactor(zoom);
      },
      () => undefined,
    );
    return true;
  }

  /** Applies changed web preferences to a tab that is shown again (see WindowManager.onWebPreferencesChanged). */
  refreshStalePreferences(): void {
    // A tab that is playing media is left alone; it picks the change up with its next navigation.
    if (!this.hasStalePreferences || this.mediaPlaying || this.audible) return;
    this.recreateWebView();
  }

  /** Like refreshStalePreferences, but now and in the background too – for changes that must hold at once. */
  enforceCurrentPreferences(): void {
    if (this.hasStalePreferences) this.recreateWebView();
  }

  /**
   * History of the web view. `withState` includes scroll positions and form contents
   * (kept in memory for a sleeping tab, never written to disk).
   */
  captureHistory(withState: boolean): TabHistory | null {
    if (this.discarded || !this.view) return this.sleepingHistory ? { index: this.sleepingHistory.index, entries: this.sleepingHistory.entries.map((e) => (withState ? e : { url: e.url, title: e.title })) } : null;
    const wc = this.webContents;
    if (!wc || this.kind !== 'web') return null;
    const all = wc.navigationHistory.getAllEntries();
    const active = wc.navigationHistory.getActiveIndex();
    if (active < 0 || active >= all.length || !all.every((e) => isHttpUrl(e.url) || e.url.startsWith('file://'))) return null;
    // Keep a window of entries around the current one.
    const start = Math.max(0, Math.min(active - Math.floor(MAX_SAVED_ENTRIES / 2), all.length - MAX_SAVED_ENTRIES));
    const entries = all.slice(start, start + MAX_SAVED_ENTRIES).map((e) => ({ url: e.url, title: e.title.slice(0, 300), ...(withState && e.pageState ? { pageState: e.pageState } : {}) }));
    return { entries, index: active - start };
  }

  /** Releases the renderer but keeps the tab in the strip. */
  discard(): void {
    if (this.discarded || !this.view) return;
    // A tab that shows a warning or crashed has no page worth restoring – it reloads its address.
    this.sleepingHistory = this.interstitial || this.crashed ? null : this.captureHistory(true);
    this.clearInterstitial();
    this.dropView();
    this.discarded = true;
    this.loading = false;
    this.audible = false;
    this.mediaPlaying = false;
    this.window.scheduleStatePush();
  }

  ensureLoaded(): void {
    if (!this.discarded) return;
    this.discarded = false;
    const history = this.sleepingHistory;
    this.sleepingHistory = null;
    const current = history?.entries[history.index];
    // Wake up with the tab's back/forward history when there is one for exactly this page.
    if (history && current && current.url === this.url && history.entries.length > 1 && isAllowedBrowserInitiated(current.url) && !isInternalUrl(current.url)) {
      const view = this.ensureView('web');
      this.loading = true;
      this.traversalPending = true;
      this.window.scheduleStatePush();
      view.webContents.navigationHistory.restore(history).catch(() => {
        /* reported through did-fail-load */
      });
      return;
    }
    this.loadUrl(this.url || this.window.newTabUrl(), { traversal: true });
  }

  destroy(): void {
    this.destroyed = true;
    this.clearInterstitial();
    this.dropView();
  }

  // ----------------------------------------------------------------- navigation

  /**
   * Browser-initiated navigation (address bar, bookmarks, restore, internal links).
   * `traversal` marks a move within the tab's existing history (back / forward / wake-up), which must not change the stacks.
   */
  loadUrl(url: string, options: { traversal?: boolean } = {}): void {
    if (this.destroyed || !isAllowedBrowserInitiated(url)) return;
    let kind: 'web' | 'internal' = 'web';
    if (isInternalUrl(url)) {
      const host = safeParseUrl(url)?.hostname ?? '';
      if (!(INTERNAL_PAGES as readonly string[]).includes(host) || host === 'interstitial') return;
      kind = 'internal';
    }
    this.clearInterstitial();
    this.discarded = false;
    this.crashed = false;
    this.httpFallbackUrl = null;
    // The current view is about to be replaced (other kind of page, or its preferences are outdated):
    // its history would be lost, so remember where we came from.
    const replacesView = this.view !== null && (this.kind !== kind || this.hasStalePreferences);
    if (!options.traversal) {
      if (replacesView && this.url && this.url !== url && isAllowedBrowserInitiated(this.url)) {
        this.backStack.push(this.url);
        if (this.backStack.length > 50) this.backStack.shift();
      }
      this.forwardStack = [];
    }
    if (replacesView && this.kind === kind) this.dropView();
    this.traversalPending = options.traversal === true && kind === 'web';
    const view = this.ensureView(kind);
    this.url = url;
    this.loading = true;
    this.window.scheduleStatePush();
    view.webContents.loadURL(url).catch(() => {
      /* reported through did-fail-load */
    });
  }

  navigateInput(input: string): void {
    const engine = resolveSearchEngine(this.services.settings.get());
    const resolved = resolveAddressInput(input, engine.url);
    if (resolved.url === 'about:blank') return;
    this.loadUrl(resolved.url);
    // "example.com" typed without scheme: we tried HTTPS first, remember the HTTP alternative.
    if (resolved.kind === 'url' && resolved.schemeAdded && resolved.url.startsWith('https://')) this.httpFallbackUrl = resolved.url.replace(/^https:/, 'http:');
  }

  canGoBack(): boolean {
    if (this.interstitial) return true;
    return (this.webContents?.navigationHistory.canGoBack() ?? false) || this.backStack.length > 0;
  }
  canGoForward(): boolean {
    return (this.webContents?.navigationHistory.canGoForward() ?? false) || this.forwardStack.length > 0;
  }

  goBack(): void {
    if (this.interstitial) return this.interstitialBack();
    const wc = this.webContents;
    if (wc?.navigationHistory.canGoBack()) return wc.navigationHistory.goBack();
    const previous = this.backStack.pop();
    if (previous === undefined) return;
    if (this.url) this.forwardStack.push(this.url);
    this.loadUrl(previous, { traversal: true });
  }
  goForward(): void {
    const wc = this.webContents;
    if (wc?.navigationHistory.canGoForward()) return wc.navigationHistory.goForward();
    const next = this.forwardStack.pop();
    if (next === undefined) return;
    if (this.url) this.backStack.push(this.url);
    this.loadUrl(next, { traversal: true });
  }
  reload(ignoreCache = false): void {
    if (this.discarded) return this.ensureLoaded();
    if (this.interstitial || this.crashed) return this.loadUrl(this.url, { traversal: true });
    // Outdated preferences: a reload is the moment to apply them (history, scroll position and form contents are kept).
    if (this.hasStalePreferences && this.recreateWebView()) return;
    const wc = this.webContents;
    if (!wc) return;
    if (ignoreCache) wc.reloadIgnoringCache();
    else wc.reload();
  }
  stop(): void {
    this.webContents?.stop();
  }

  setZoom(direction: 'in' | 'out' | 'reset'): void {
    const wc = this.webContents;
    if (!wc) return;
    const current = wc.getZoomFactor();
    let next = 1;
    if (direction === 'in') next = ZOOM_STEPS.find((z) => z > current + 0.001) ?? current;
    else if (direction === 'out') next = [...ZOOM_STEPS].reverse().find((z) => z < current - 0.001) ?? current;
    wc.setZoomFactor(next);
    this.window.scheduleStatePush();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.webContents?.setAudioMuted(muted);
    this.window.scheduleStatePush();
  }

  // ----------------------------------------------------------------- interstitials

  showInterstitial(info: InterstitialInfo, onProceed: (() => void) | null, failedUrl: string = info.url): void {
    if (this.destroyed) return;
    this.clearInterstitial();
    const view = new WebContentsView({ webPreferences: webPreferencesFor('internal', this.services, this.window) });
    this.interstitial = { view, info, onProceed, failedUrl };
    this.interstitialShownAt = Date.now();
    this.services.windows.registerTabContents(view.webContents.id, this);
    this.wireInternalContents(view.webContents);
    void view.webContents.loadURL(internalUrl('interstitial')).catch(() => {});
    this.url = info.url;
    this.title = menuText(this.services, `interstitial.title.${info.kind}`, { host: info.host || info.url });
    this.loading = false;
    this.window.onTabViewChanged(this);
  }

  clearInterstitial(): void {
    const current = this.interstitial;
    if (!current) return;
    this.interstitial = null;
    const wc = current.view.webContents;
    this.services.windows.unregisterTabContents(wc.id);
    this.window.detachView(current.view);
    if (!wc.isDestroyed()) wc.close({ waitForBeforeUnload: false });
    this.window.scheduleStatePush();
  }

  interstitialProceed(): void {
    const current = this.interstitial;
    if (!current || !current.info.canProceed) return;
    current.onProceed?.();
    // Onion: the action itself (open in an Onion window / connect and retry) decides what is loaded.
    if (current.info.kind === 'onion-only' || current.info.kind === 'onion-offline') return;
    this.loadUrl(current.info.url, { traversal: true });
  }

  interstitialBack(): void {
    this.clearInterstitial();
    const wc = this.webContents;
    if (wc?.navigationHistory.canGoBack() || this.backStack.length > 0) this.goBack();
    else this.loadUrl(this.window.newTabUrl(), { traversal: true });
  }

  // ----------------------------------------------------------------- pipeline callbacks

  /**
   * A report of the cookie dialog handling. A later step of the same page only replaces an earlier
   * one when it got further: a dialog found again after it was rejected changes nothing.
   */
  noteCookieBanner(result: CookieBannerResult): void {
    const rank = { found: 0, failed: 1, hidden: 2, rejected: 3 } as const;
    if (this.cookieBanner && rank[result.state] < rank[this.cookieBanner.state]) return;
    this.cookieBanner = result;
    this.window.scheduleStatePush();
  }

  private recordBlocked(category: StatCategory): void {
    this.counts[category] += 1;
    this.window.scheduleStatePush();
  }

  // ----------------------------------------------------------------- event wiring

  private wireInternalContents(wc: WebContents): void {
    // Trusted UI never opens windows or navigates on its own; everything goes through the validated API.
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (event) => event.preventDefault());
    wc.on('will-frame-navigate', (event) => event.preventDefault());
    wc.on('page-title-updated', (_e, title) => {
      if (this.interstitial?.view.webContents === wc) return;
      this.title = title;
      this.window.scheduleStatePush();
    });
    wc.on('did-stop-loading', () => {
      if (this.view?.webContents === wc) {
        this.loading = false;
        this.window.scheduleStatePush();
      }
    });
    wc.on('before-input-event', (event, input) => this.handleKey(event, input));
    wc.on('context-menu', (_e, params) => this.gestureJustEnded() || showPageContextMenu(this.services, this, params, true));
  }

  private handleKey(event: Electron.Event, input: Electron.Input): void {
    if (input.type !== 'keyDown') return;
    const id = matchShortcut(input, process.platform === 'darwin');
    if (!id) return;
    if (id === 'stop') {
      // Escape stays available to the page (dialogs, fullscreen); we only stop a running load.
      if (this.loading) this.stop();
      return;
    }
    if (this.window.handleShortcut(id, this)) event.preventDefault();
  }

  private wireWebContents(wc: WebContents): void {
    const settings = () => this.services.settings.get();
    // Onion windows: WebRTC may only use the proxy – which, being SOCKS, carries no WebRTC at all. No local or public address leaks.
    // Other windows: the user's choice, or "proxy only" while the user's proxy is on.
    wc.setWebRTCIPHandlingPolicy(this.window.isOnion ? 'disable_non_proxied_udp' : webRtcPolicyFor(settings()));

    wc.setWindowOpenHandler((details) => this.onWindowOpen(details));

    // --- navigation guards: web content can only reach web URLs.
    wc.on('will-frame-navigate', (event) => {
      if (checkContentNavigation(event.url, event.isMainFrame) === 'block') event.preventDefault();
    });
    wc.on('will-redirect', (event) => {
      if (checkContentNavigation(event.url, event.isMainFrame) === 'block') event.preventDefault();
    });
    wc.on('will-attach-webview', (event) => event.preventDefault());

    wc.on('did-start-navigation', (event) => {
      if (!event.isMainFrame || event.isSameDocument || event.url.startsWith('chrome-error://')) return;
      // The error page Chromium loads for a stopped navigation must not remove our warning for that same navigation.
      if (this.interstitial && event.url === this.interstitial.failedUrl && Date.now() - this.interstitialShownAt < 3000) return;
      this.clearInterstitial();
      this.counts = emptyCounts();
      this.blockedPopups = [];
      this.cookieBanner = null;
      this.crashed = false;
      this.url = event.url;
      // Before the new document paints, so it does not flash in the wrong colours.
      this.applyPageColors(event.url);
      this.window.scheduleStatePush();
    });

    wc.on('did-navigate', (_e, url, httpResponseCode) => {
      // A new navigation (not a step through existing history) starts a new branch; the way "forward" to another view is gone then.
      if (this.traversalPending) this.traversalPending = false;
      else if (this.forwardStack.length > 0 && !wc.navigationHistory.canGoForward()) this.forwardStack = [];
      const previousOrigin = safeParseUrl(this.committedUrl)?.origin ?? null;
      this.committedUrl = url;
      // A redirect may have changed the site.
      this.applyPageColors(url);
      const origin = safeParseUrl(url)?.origin ?? null;
      if (origin !== previousOrigin) this.services.permissions.onTabNavigated(wc.id, origin);
      if (this.interstitial) return;
      this.url = url;
      // Chromium reports a page icon only when it differs from the previous document's. Within a site
      // the icon therefore stays until a different one is announced; it is dropped when the site changes.
      if (origin !== previousOrigin) this.favicon = null;
      this.title = '';
      this.historyEntryId = null;
      if (isHttpUrl(url) && !this.window.isPrivate && settings().privacy.historyEnabled && httpResponseCode > 0 && httpResponseCode < 400) {
        this.historyEntryId = this.services.history.add(url, wc.getTitle() || url);
      }
      this.window.scheduleStatePush();
      this.services.windows.markSessionDirty();
    });

    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (!isMainFrame) return;
      this.committedUrl = url;
      if (this.interstitial) return;
      this.url = url;
      if (isHttpUrl(url) && !this.window.isPrivate && settings().privacy.historyEnabled) this.historyEntryId = this.services.history.add(url, wc.getTitle() || url);
      this.window.scheduleStatePush();
      this.services.windows.markSessionDirty();
    });

    wc.on('page-title-updated', (_e, title) => {
      if (this.interstitial) return;
      this.title = title;
      if (this.historyEntryId !== null) this.services.history.updateTitle(this.historyEntryId, title.slice(0, 500));
      this.window.scheduleStatePush();
    });

    wc.on('page-favicon-updated', (_e, favicons) => {
      const candidate = favicons.find((f) => f.startsWith('https://') || f.startsWith('http://'));
      if (candidate) void this.loadFavicon(candidate, wc.getURL());
    });

    wc.on('did-start-loading', () => {
      this.loading = true;
      this.window.scheduleStatePush();
    });
    wc.on('did-stop-loading', () => {
      this.loading = false;
      // A reload of an unchanged page emits no title event.
      if (!this.interstitial && !this.title) this.title = wc.getTitle();
      this.window.scheduleStatePush();
    });

    wc.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3 || errorCode === -20) return;
      const host = hostnameOf(validatedURL);
      const fallback = this.httpFallbackUrl;
      this.httpFallbackUrl = null;
      // The user's proxy failed: say so, and that the page was not loaded directly instead.
      // Checked first: a failed HTTPS-first attempt through a dead proxy is a proxy problem, not a missing HTTPS.
      const proxy = this.services.settings.get().proxy;
      if (!this.window.isOnion && isProxyError(errorCode) && proxyRulesFor(proxy)) {
        this.showInterstitial({ kind: 'proxy', url: validatedURL, host: proxyServerLabel(proxy), detail: `${errorDescription} (${errorCode})`, canProceed: true }, null);
        return;
      }
      if (fallback && (isHttpsFallbackError(errorCode) || isCertificateError(errorCode))) {
        const httpHost = hostnameOf(fallback);
        this.showInterstitial({ kind: 'http', url: fallback, host: httpHost, detail: errorDescription, canProceed: true }, () => this.services.pipeline.allowHttp(httpHost, this.window.scope), validatedURL);
        return;
      }
      if (isCertificateError(errorCode)) {
        this.showInterstitial({ kind: 'certificate', url: validatedURL, host, detail: errorDescription, canProceed: false }, null);
        return;
      }
      this.showInterstitial({ kind: 'network', url: validatedURL, host, detail: `${errorDescription} (${errorCode})`, canProceed: true }, null);
    });

    wc.on('did-finish-load', () => {
      this.httpFallbackUrl = null;
    });

    wc.on('render-process-gone', (_e, details) => {
      if (details.reason === 'clean-exit' || this.destroyed) return;
      this.crashed = true;
      this.loading = false;
      this.showInterstitial({ kind: 'crash', url: this.url, host: hostnameOf(this.url), detail: details.reason, canProceed: true }, null);
    });

    wc.on('audio-state-changed', (event) => {
      this.audible = event.audible;
      this.window.scheduleStatePush();
    });
    wc.on('media-started-playing', () => {
      this.mediaPlaying = true;
    });
    wc.on('media-paused', () => {
      this.mediaPlaying = false;
    });

    wc.on('enter-html-full-screen', () => this.window.setHtmlFullscreen(true));
    wc.on('leave-html-full-screen', () => this.window.setHtmlFullscreen(false));

    wc.on('zoom-changed', (_e, direction) => this.setZoom(direction));
    wc.on('found-in-page', (_e, result) => {
      this.window.sendToChrome('find-result', { tabId: this.id, matches: result.matches, activeMatch: result.activeMatchOrdinal });
    });
    wc.on('context-menu', (_e, params) => this.gestureJustEnded() || showPageContextMenu(this.services, this, params, false));
    wc.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown') this.noteGesture(true);
      this.handleKey(event, input);
    });
    // Real user input is the only thing that "pays" for a popup.
    wc.on('input-event', (_e, input) => {
      if (input.type === 'mouseDown' || input.type === 'touchStart' || input.type === 'gestureTapDown') this.noteGesture(true);
      else if (input.type === 'mouseUp' || input.type === 'touchEnd' || input.type === 'gestureTap') this.noteGesture(false);
    });
  }

  // ----------------------------------------------------------------- page colours

  /** Whether web pages at `url` are shown in forced dark mode (null: not a web page). */
  pageColorsFor(url: string): PageColors {
    const parsed = safeParseUrl(url);
    if (!parsed || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:' && parsed.protocol !== 'file:')) return null;
    if (!this.services.settings.get().appearance.forceDarkPages) return null;
    return this.services.siteSettings.get(parsed.hostname).darkMode === false ? 'own' : 'dark';
  }

  private applyPageColors(url: string): void {
    const wc = this.webContents;
    if (!wc || this.kind !== 'web') return;
    const dark = this.pageColorsFor(url) === 'dark';
    if (!dark && !this.darkMode) return;
    this.darkMode ??= new PageDarkMode(wc);
    this.darkMode.set(dark);
  }

  /** After a change of the setting or of the site's exception. */
  refreshPageColors(): void {
    this.applyPageColors(this.committedUrl || this.url);
    this.window.scheduleStatePush();
  }

  // ----------------------------------------------------------------- mouse gestures

  private wireGestures(wc: WebContents): void {
    wc.on('before-mouse-event', (event, mouse) => {
      const gesture = this.gesture;
      if (mouse.type === 'mouseDown') {
        if (mouse.button === 'right' && this.services.settings.get().mouse.gestures) gesture.start(mouse.x, mouse.y);
        else gesture.cancel();
        return;
      }
      if (!gesture.active) return;
      // Chromium reports the held button as the button of a move event (and, depending on the source, as a modifier).
      const rightHeld = mouse.button === 'right' || (mouse.modifiers?.some((m) => m.toLowerCase() === 'rightbuttondown') ?? false);
      if (mouse.type === 'mouseMove' || mouse.type === 'mouseLeave') {
        // Released outside the page, or the button state got lost: no gesture.
        if (!rightHeld) return gesture.cancel();
        gesture.move(mouse.x, mouse.y);
        // While a gesture is being drawn the page does not see the movement (no drag-selecting, no hover menus).
        if (gesture.drawing) event.preventDefault();
        return;
      }
      if (mouse.type === 'mouseUp' && mouse.button === 'right') {
        const drawn = gesture.drawing;
        const action = gesture.end();
        if (!drawn) return;
        // The release is not passed on: on Windows that is what would open the context menu.
        event.preventDefault();
        this.gestureEndedAt = Date.now();
        if (action) setImmediate(() => this.runGesture(action));
      }
    });
  }

  private gestureJustEnded(): boolean {
    return Date.now() - this.gestureEndedAt < 400;
  }

  private runGesture(action: GestureAction): void {
    if (this.destroyed) return;
    this.window.handleShortcut(action, this);
  }

  /** Milliseconds since the last real mouse or keyboard input in this tab's page. */
  msSinceUserInput(): number {
    return Date.now() - this.lastGestureAt;
  }

  private noteGesture(startsNewGesture: boolean): void {
    this.lastGestureAt = Date.now();
    if (startsNewGesture) this.popupsSinceGesture = 0;
  }

  private onWindowOpen(details: Electron.HandlerDetails): Electron.WindowOpenHandlerResponse {
    const { url } = details;
    if (url !== 'about:blank' && url !== '' && checkContentNavigation(url, true) === 'block') return { action: 'deny' };
    const settings = this.services.settings.get();
    const pageHost = hostnameOf(this.committedUrl);
    const site = this.services.siteSettings.get(pageHost);
    const popupProtection = site.popups ?? settings.popups.enabled;
    const engines = this.services.adblock.engines;
    const targetIsAd =
      isHttpUrl(url) && engines !== null && settings.adblock.enabled && site.adblock !== false
        ? engines.content.match({ url, type: 'other', sourceUrl: this.committedUrl }).action === 'block'
        : false;
    const verdict = decidePopup({
      msSinceUserGesture: Date.now() - this.lastGestureAt,
      popupsSinceGesture: this.popupsSinceGesture,
      targetIsAd,
      siteAllowsPopups: !popupProtection,
      blockAdTargets: settings.popups.blockAdTargets,
    });
    if (!verdict.allow) {
      this.blockedPopups.push({ url: url.slice(0, 2000), time: Date.now(), reason: verdict.reason });
      if (this.blockedPopups.length > MAX_BLOCKED_POPUPS) this.blockedPopups.shift();
      this.counts.popups += 1;
      if (!this.window.isPrivate) this.services.stats.record(pageHost, 'popups');
      this.window.scheduleStatePush();
      return { action: 'deny' };
    }
    this.popupsSinceGesture += 1;
    const background = details.disposition === 'background-tab';
    return {
      action: 'allow',
      // Keeps window.opener / postMessage working (OAuth and payment flows) while showing the popup as a tab.
      createWindow: (options) => {
        const adopted = (options as { webContents?: WebContents }).webContents;
        const tab = this.window.createTab({ adopt: adopted, url: adopted ? undefined : url, background, openerTab: this });
        return tab.webContents!;
      },
    };
  }

  /** Opens a previously blocked popup on explicit user request. */
  openBlockedPopup(index: number): void {
    const popup = this.blockedPopups[index];
    if (!popup || !isHttpUrl(popup.url)) return;
    this.window.createTab({ url: popup.url, openerTab: this });
  }

  private async loadFavicon(iconUrl: string, pageUrl: string): Promise<void> {
    const session = this.window.session;
    const data = await faviconCaches[this.window.scope].get(iconUrl, async () => {
      const response = await session.fetch(iconUrl, { credentials: 'omit' });
      const type = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
      if (!response.ok || !/^image\/(png|x-icon|vnd\.microsoft\.icon|jpeg|gif|webp|svg\+xml)$/.test(type)) return null;
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.byteLength === 0 || bytes.byteLength > FAVICON_MAX_BYTES) return null;
      return `data:${type};base64,${bytes.toString('base64')}`;
    });
    if (data && this.webContents?.getURL() === pageUrl) {
      this.favicon = data;
      this.window.scheduleStatePush();
    }
  }

  // ----------------------------------------------------------------- state

  connectionState(): ConnectionState {
    if (this.interstitial) return 'none';
    const url = safeParseUrl(this.url);
    if (!url) return 'none';
    if (url.protocol === `${BRANDING.internalScheme}:`) return 'internal';
    if ((url.protocol === 'http:' || url.protocol === 'https:') && isOnionHost(url.hostname)) return 'onion';
    if (url.protocol === 'https:') return 'secure';
    if (url.protocol === 'file:') return 'local';
    if (url.protocol === 'http:') return isLocalOrPrivateHost(url.hostname) ? 'local' : 'insecure';
    return 'none';
  }

  canHibernate(): boolean {
    const wc = this.webContents;
    if (!wc || this.discarded || this.pinned || this.kind === 'internal' || this.interstitial) return false;
    if (this.audible || this.mediaPlaying || wc.isCurrentlyAudible() || wc.isDevToolsOpened()) return false;
    if (this.services.downloads.hasActiveDownloads(wc.id)) return false;
    return true;
  }

  toState(): TabState {
    const wc = this.webContents;
    return {
      id: this.id,
      url: this.url,
      title: this.title,
      favicon: this.favicon,
      loading: this.loading,
      canGoBack: this.canGoBack(),
      canGoForward: this.canGoForward(),
      pinned: this.pinned,
      muted: this.muted,
      audible: this.audible,
      groupId: this.groupId,
      discarded: this.discarded,
      crashed: this.crashed,
      internal: this.kind === 'internal' && !this.discarded,
      interstitial: this.interstitial !== null,
      zoomPercent: wc ? Math.round(wc.getZoomFactor() * 100) : 100,
      connection: this.connectionState(),
      pageColors: this.kind === 'web' && !this.interstitial ? this.pageColorsFor(this.url) : null,
      blocked: { ...this.counts },
      cookieBanner: this.cookieBanner?.state ?? null,
    };
  }
}
