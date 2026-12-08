import { WebContentsView, type WebContents, type WebPreferences } from 'electron';
import {
  BRANDING, INTERNAL_PAGES, emptyCounts, hostnameOf, internalUrl, isHttpUrl, isInternalUrl, isLocalOrPrivateHost, matchShortcut, resolveAddressInput, resolveSearchEngine, safeParseUrl,
  type BlockCounts, type BlockedPopup, type ConnectionState, type InterstitialInfo, type StatCategory, type TabState,
} from '@browser/shared';
import { checkContentNavigation, decidePopup, isAllowedBrowserInitiated, isCertificateError, isHttpsFallbackError } from '@browser/security-engine';
import type { BrowserWindowController } from './browser-window.js';
import { showPageContextMenu } from './menus.js';
import { PATHS } from './paths.js';
import type { PageContext } from './request-pipeline.js';
import type { Services } from './services.js';

let nextTabId = 1;
const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
const MAX_BLOCKED_POPUPS = 50;
const FAVICON_MAX_BYTES = 200 * 1024;
const faviconCache = new Map<string, string>();

export interface TabInit {
  url?: string;
  title?: string;
  pinned?: boolean;
  groupId?: string | null;
  /** Create without loading anything (session restore, background memory saving). */
  discarded?: boolean;
  /** Adopt the WebContents Chromium created for an allowed window.open(). */
  adopt?: WebContents;
}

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

  readonly pageContext: PageContext;

  constructor(private readonly services: Services, public window: BrowserWindowController, init: TabInit) {
    this.url = init.url ?? '';
    this.title = init.title ?? '';
    this.pinned = init.pinned ?? false;
    this.groupId = init.groupId ?? null;
    this.discarded = init.discarded ?? false;
    const self = this;
    this.pageContext = {
      tabId: this.id,
      get pageUrl() {
        return self.committedUrl;
      },
      get isPrivate() {
        return self.window.isPrivate;
      },
      recordBlocked: (category) => this.recordBlocked(category),
      showInterstitial: (info, onProceed) => setImmediate(() => this.showInterstitial(info, onProceed)),
      noteHttpsUpgrade: (originalUrl) => {
        this.httpFallbackUrl = originalUrl;
      },
    };
    if (init.adopt) {
      this.kind = 'web';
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
    wc.setAudioMuted(this.muted);
    this.window.onTabViewChanged(this);
  }

  private dropView(): void {
    const view = this.view;
    if (!view) return;
    this.view = null;
    const wc = view.webContents;
    this.services.windows.unregisterTabContents(wc.id);
    this.services.permissions.onTabNavigated(wc.id, null);
    this.window.detachView(view);
    if (!wc.isDestroyed()) wc.close({ waitForBeforeUnload: false });
  }

  private ensureView(kind: 'web' | 'internal'): WebContentsView {
    if (this.view && this.kind === kind && !this.view.webContents.isDestroyed()) return this.view;
    this.dropView();
    this.kind = kind;
    this.attachView(new WebContentsView({ webPreferences: webPreferencesFor(kind, this.services, this.window) }));
    return this.view!;
  }

  /** Releases the renderer but keeps the tab in the strip. */
  discard(): void {
    if (this.discarded || !this.view) return;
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
    this.loadUrl(this.url || this.window.newTabUrl());
  }

  destroy(): void {
    this.destroyed = true;
    this.clearInterstitial();
    this.dropView();
  }

  // ----------------------------------------------------------------- navigation

  /** Browser-initiated navigation (address bar, bookmarks, restore, internal links). */
  loadUrl(url: string): void {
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

  goBack(): void {
    if (this.interstitial) return this.interstitialBack();
    const wc = this.webContents;
    if (wc?.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
  }
  goForward(): void {
    const wc = this.webContents;
    if (wc?.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
  }
  reload(ignoreCache = false): void {
    if (this.discarded) return this.ensureLoaded();
    if (this.interstitial || this.crashed) return this.loadUrl(this.url);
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
    this.title = info.host || info.url;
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
    this.loadUrl(current.info.url);
  }

  interstitialBack(): void {
    this.clearInterstitial();
    const wc = this.webContents;
    if (wc?.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
    else this.loadUrl(this.window.newTabUrl());
  }

  // ----------------------------------------------------------------- pipeline callbacks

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
    wc.on('context-menu', (_e, params) => showPageContextMenu(this.services, this, params, true));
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
    const policy = settings().privacy.webrtcPolicy;
    wc.setWebRTCIPHandlingPolicy(policy === 'default' ? 'default' : policy === 'public-only' ? 'default_public_interface_only' : 'disable_non_proxied_udp');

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
      this.crashed = false;
      this.url = event.url;
      this.window.scheduleStatePush();
    });

    wc.on('did-navigate', (_e, url, httpResponseCode) => {
      const previousOrigin = safeParseUrl(this.committedUrl)?.origin ?? null;
      this.committedUrl = url;
      const origin = safeParseUrl(url)?.origin ?? null;
      if (origin !== previousOrigin) this.services.permissions.onTabNavigated(wc.id, origin);
      if (this.interstitial) return;
      this.url = url;
      this.favicon = null;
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
      if (fallback && (isHttpsFallbackError(errorCode) || isCertificateError(errorCode))) {
        const httpHost = hostnameOf(fallback);
        this.showInterstitial({ kind: 'http', url: fallback, host: httpHost, detail: errorDescription, canProceed: true }, () => this.services.pipeline.httpAllowedHosts.add(httpHost), validatedURL);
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
    wc.on('context-menu', (_e, params) => showPageContextMenu(this.services, this, params, false));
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
    try {
      let data = faviconCache.get(iconUrl);
      if (!data) {
        const response = await this.window.session.fetch(iconUrl, { credentials: 'omit' });
        const type = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
        if (!response.ok || !/^image\/(png|x-icon|vnd\.microsoft\.icon|jpeg|gif|webp|svg\+xml)$/.test(type)) return;
        const bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.byteLength === 0 || bytes.byteLength > FAVICON_MAX_BYTES) return;
        data = `data:${type};base64,${bytes.toString('base64')}`;
        if (faviconCache.size > 300) faviconCache.delete(faviconCache.keys().next().value as string);
        faviconCache.set(iconUrl, data);
      }
      if (this.webContents?.getURL() === pageUrl) {
        this.favicon = data;
        this.window.scheduleStatePush();
      }
    } catch {
      /* no icon */
    }
  }

  // ----------------------------------------------------------------- state

  connectionState(): ConnectionState {
    if (this.interstitial) return 'none';
    const url = safeParseUrl(this.url);
    if (!url) return 'none';
    if (url.protocol === `${BRANDING.internalScheme}:`) return 'internal';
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
      canGoBack: this.interstitial ? true : (wc?.navigationHistory.canGoBack() ?? false),
      canGoForward: wc?.navigationHistory.canGoForward() ?? false,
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
      blocked: { ...this.counts },
    };
  }
}
