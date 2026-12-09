import type { Session, OnBeforeRequestListenerDetails, CallbackResponse, OnHeadersReceivedListenerDetails, HeadersReceivedResponse, OnBeforeSendHeadersListenerDetails, BeforeSendResponse } from 'electron';
import { IPC_CONTENT_COLLAPSE, hostnameOf, type BrowsingScope, type FilterLogEntry, type InterstitialInfo, type StatCategory } from '@browser/shared';
import { isThirdParty, registrableDomain, stripTrackingParams } from '@browser/privacy-engine';
import { detectLookalike, shouldUpgradeToHttps } from '@browser/security-engine';
import { isOnionHost } from '@browser/shared';
import type { Services } from './services.js';

/** What the pipeline needs to know about the tab a request belongs to. */
export interface PageContext {
  tabId: number;
  pageUrl: string;
  isPrivate: boolean;
  scope: BrowsingScope;
  recordBlocked(category: StatCategory): void;
  showInterstitial(info: InterstitialInfo, onProceed: (() => void) | null): void;
  noteHttpsUpgrade(originalUrl: string): void;
}

const LOG_LIMIT = 1000;

/**
 * The single webRequest pipeline of a web session. Electron allows exactly one
 * listener per event and session, so every network decision is made here, in a fixed order:
 *
 *   1. dangerous sites (malware / phishing lists, look-alike domains) – never skipped by site exceptions
 *   2. HTTPS-first upgrade of top-level navigations
 *   3. tracking-parameter removal on top-level navigations
 *   4. ad / tracker filter engine (block, redirect to neutral resource, $removeparam)
 */
export class RequestPipeline {
  /**
   * Decisions the user made on warning pages, valid until restart: hosts opened over plain HTTP and
   * hosts opened despite a warning. Private and Onion windows have their own sets, dropped with their session.
   */
  private readonly overrides: Record<BrowsingScope, { http: Set<string>; bypassed: Set<string> }> = {
    normal: { http: new Set<string>(), bypassed: new Set<string>() },
    private: { http: new Set<string>(), bypassed: new Set<string>() },
    onion: { http: new Set<string>(), bypassed: new Set<string>() },
  };
  /** Frames that have blocked images / frames to collapse, flushed in one message per frame. */
  private readonly collapseQueue = new Map<Electron.WebFrameMain, string[]>();
  private collapseTimer: NodeJS.Timeout | null = null;
  private readonly log: FilterLogEntry[] = [];
  private requestCount = 0;
  private requestWindowStart = Date.now();
  private requestsLastMinute = 0;
  private matchSamples = 0;
  private matchMicrosTotal = 0;
  /** Requests that had to wait for the first filter engine (diagnostics, tests). */
  heldRequests = 0;
  /** Requests that waited for a new proxy configuration (diagnostics, tests). */
  heldForProxy = 0;

  constructor(private readonly services: Services, private readonly lookupContext: (webContentsId: number | undefined) => PageContext | null) {}

  /**
   * `gate` runs before everything else and may refuse a request outright (OpenNull Onion: nothing
   * leaves an Onion session unless Tor is connected). If it throws, the request is refused.
   */
  install(session: Session, scope: BrowsingScope, gate?: (details: OnBeforeRequestListenerDetails) => boolean): void {
    session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
      if (gate) {
        let open = false;
        try {
          open = gate(details);
        } catch {
          open = false;
        }
        if (!open) return callback({ cancel: true });
      }
      const decide = () => {
        try {
          callback(this.onBeforeRequest(details, scope));
        } catch (error) {
          console.error('[pipeline] onBeforeRequest failed', error);
          callback({});
        }
      };
      const network = /^(?:https?|wss?):/i.test(details.url);
      // No filter engine yet (no shipped baseline and nothing compiled so far): hold the
      // request instead of letting it through unfiltered. Only web requests are held.
      const filtered = () => {
        if (this.services.adblock.mustWait() && network) {
          this.heldRequests += 1;
          void this.services.adblock.whenReady().then(decide);
        } else {
          decide();
        }
      };
      // The user's proxy (not in Onion sessions): a request waits until the session runs with the
      // current proxy configuration, and is refused if that could not be applied – never sent directly instead.
      const proxyWait = scope !== 'onion' && network ? this.services.proxy.whenApplied(session) : null;
      if (proxyWait) {
        this.heldForProxy += 1;
        void proxyWait.then(() => (this.services.proxy.isApplied(session) ? filtered() : callback({ cancel: true })));
      } else {
        filtered();
      }
    });
    session.webRequest.onBeforeSendHeaders({ urls: ['<all_urls>'] }, (details, callback) => {
      try {
        callback(this.onBeforeSendHeaders(details, scope));
      } catch {
        callback({});
      }
    });
    session.webRequest.onHeadersReceived({ urls: ['<all_urls>'] }, (details, callback) => {
      try {
        callback(this.onHeadersReceived(details, scope));
      } catch {
        callback({});
      }
    });
  }

  allowHttp(host: string, scope: BrowsingScope): void {
    this.overrides[scope].http.add(host);
  }
  clearOverrides(): void {
    for (const kind of Object.values(this.overrides)) {
      kind.http.clear();
      kind.bypassed.clear();
    }
  }
  /** Last window of a private or Onion scope closed. */
  clearScope(scope: Exclude<BrowsingScope, 'normal'>): void {
    this.overrides[scope].http.clear();
    this.overrides[scope].bypassed.clear();
  }

  /**
   * A blocked image or frame leaves an empty box (or a "broken image" symbol) in the page.
   * Tell the content script of the frame that holds the element, so it can take it out of the layout.
   */
  private queueCollapse(details: OnBeforeRequestListenerDetails): void {
    const type = details.resourceType;
    if (type !== 'image' && type !== 'subFrame' && type !== 'media' && type !== 'object') return;
    let frame: Electron.WebFrameMain | null | undefined;
    try {
      // For a frame navigation the requesting frame is the new frame itself; the <iframe> element lives in its parent.
      frame = type === 'subFrame' ? details.frame?.parent : details.frame;
    } catch {
      return;
    }
    if (!frame || details.url.length > 4096) return;
    const list = this.collapseQueue.get(frame) ?? [];
    if (list.length >= 200) return;
    list.push(details.url);
    this.collapseQueue.set(frame, list);
    this.collapseTimer ??= setTimeout(() => {
      this.collapseTimer = null;
      const queue = [...this.collapseQueue];
      this.collapseQueue.clear();
      for (const [target, urls] of queue) {
        try {
          if (!target.isDestroyed()) target.send(IPC_CONTENT_COLLAPSE, urls);
        } catch {
          /* frame went away */
        }
      }
    }, 40);
  }

  private record(ctx: PageContext | null, scope: BrowsingScope, pageHost: string, category: StatCategory): void {
    ctx?.recordBlocked(category);
    // Private and Onion windows leave no trace in persistent statistics.
    if (scope === 'normal') this.services.stats.record(pageHost, category);
  }

  private addLog(entry: Omit<FilterLogEntry, 'time'>): void {
    if (!this.services.settings.get().advanced.filterLogging) return;
    this.log.push({ ...entry, url: entry.url.slice(0, 500), time: Date.now() });
    if (this.log.length > LOG_LIMIT) this.log.splice(0, this.log.length - LOG_LIMIT);
  }
  getLog(): FilterLogEntry[] {
    return [...this.log].reverse();
  }
  clearLog(): void {
    this.log.length = 0;
  }

  metrics(): { requestsPerMinute: number; filterMatchAvgMicros: number } {
    this.rollWindow();
    return { requestsPerMinute: this.requestsLastMinute, filterMatchAvgMicros: this.matchSamples ? Math.round(this.matchMicrosTotal / this.matchSamples) : 0 };
  }
  private rollWindow(): void {
    const now = Date.now();
    if (now - this.requestWindowStart >= 60_000) {
      this.requestsLastMinute = now - this.requestWindowStart >= 120_000 ? 0 : this.requestCount;
      this.requestCount = 0;
      this.requestWindowStart = now;
    }
  }

  private onBeforeRequest(details: OnBeforeRequestListenerDetails, scope: BrowsingScope): CallbackResponse {
    const url = details.url;
    const scheme = url.slice(0, url.indexOf(':'));
    if (scheme !== 'http' && scheme !== 'https' && scheme !== 'ws' && scheme !== 'wss') return {};
    this.rollWindow();
    this.requestCount += 1;

    const { services } = this;
    const settings = services.settings.get();
    const isMain = details.resourceType === 'mainFrame';
    const ctx = this.lookupContext(details.webContentsId);
    const pageUrl = isMain ? url : ctx?.pageUrl || details.referrer || url;
    const pageHost = hostnameOf(pageUrl);
    const requestHost = hostnameOf(url);
    const type = details.resourceType;
    const engines = services.adblock.engines;
    const tabId = ctx?.tabId ?? -1;
    const overrides = this.overrides[scope];
    // .onion names exist only inside Tor (RFC 7686). Outside an Onion window they never leave the
    // browser – not even as a DNS query; the user is offered to open the address in an Onion window.
    if (scope !== 'onion' && isOnionHost(requestHost)) {
      if (isMain && ctx) ctx.showInterstitial({ kind: 'onion-only', url, host: requestHost, detail: '', canProceed: true }, () => this.services.onion.newWindow(url));
      return { cancel: true };
    }

    // 1. Dangerous destinations.
    if (settings.security.blockDangerousSites && !overrides.bypassed.has(requestHost)) {
      if (services.adblock.isDangerous({ url, type, sourceUrl: pageUrl })) {
        this.record(ctx, scope, pageHost, 'dangerous');
        this.addLog({ tabId, url, type, action: 'dangerous', category: 'dangerous', filter: 'malware/phishing list', pageHost });
        if (isMain && ctx) {
          ctx.showInterstitial({ kind: 'dangerous', url, host: requestHost, detail: '', canProceed: true }, () => overrides.bypassed.add(requestHost));
        }
        return { cancel: true };
      }
      if (isMain && ctx && settings.security.lookalikeWarning) {
        const lookalike = detectLookalike(requestHost, registrableDomain(requestHost));
        if (lookalike) {
          this.record(ctx, scope, pageHost, 'dangerous');
          ctx.showInterstitial({ kind: 'lookalike', url, host: requestHost, detail: lookalike.legitimateDomain, canProceed: true }, () => overrides.bypassed.add(requestHost));
          return { cancel: true };
        }
      }
    }

    const site = services.siteSettings.get(pageHost);

    if (isMain) {
      // 2. HTTPS-first.
      if (settings.security.httpsFirst) {
        const upgraded = shouldUpgradeToHttps(url, overrides.http);
        if (upgraded) {
          ctx?.noteHttpsUpgrade(url);
          this.record(ctx, scope, pageHost, 'httpsUpgrades');
          return { redirectURL: upgraded };
        }
      }
      // 3. Tracking parameters.
      if (details.method === 'GET' && (site.stripTrackingParams ?? settings.privacy.stripTrackingParams)) {
        const cleaned = stripTrackingParams(url);
        if (cleaned) {
          this.record(ctx, scope, pageHost, 'paramsStripped');
          return { redirectURL: cleaned };
        }
      }
    }

    // 4. Filter engine.
    if (!engines || !settings.adblock.enabled || site.adblock === false) return {};
    const sample = (this.requestCount & 15) === 0;
    const t0 = sample ? performance.now() : 0;
    const result = engines.content.match({ url, type, sourceUrl: pageUrl, method: details.method });
    if (sample) {
      this.matchSamples += 1;
      this.matchMicrosTotal += (performance.now() - t0) * 1000;
    }

    switch (result.action) {
      case 'block': {
        if (isMain) {
          // Plain network filters must not block whole documents; only explicit $document rules do.
          if (!result.explicitDocument() || overrides.bypassed.has(requestHost)) return {};
          this.record(ctx, scope, pageHost, 'ads');
          this.addLog({ tabId, url, type, action: 'block', category: 'ads', filter: result.describe(), pageHost });
          ctx?.showInterstitial({ kind: 'blocked-ad-redirect', url, host: requestHost, detail: result.describe(), canProceed: true }, () => overrides.bypassed.add(requestHost));
          return { cancel: true };
        }
        const category: StatCategory = engines.tracker.match({ url, type, sourceUrl: pageUrl }).action === 'block' ? 'trackers' : 'ads';
        this.record(ctx, scope, pageHost, category);
        this.addLog({ tabId, url, type, action: 'block', category, filter: result.describe(), pageHost });
        if (settings.adblock.cosmetic && site.cosmetic !== false) this.queueCollapse(details);
        return { cancel: true };
      }
      case 'redirect': {
        this.record(ctx, scope, pageHost, 'ads');
        this.addLog({ tabId, url, type, action: 'redirect', category: 'ads', filter: result.describe(), pageHost });
        return result.targetUrl ? { redirectURL: result.targetUrl } : { cancel: true };
      }
      case 'rewrite': {
        const allowed = (isMain || type === 'subFrame') && details.method === 'GET' && (site.stripTrackingParams ?? settings.privacy.stripTrackingParams);
        if (allowed && result.targetUrl) {
          this.record(ctx, scope, pageHost, 'paramsStripped');
          return { redirectURL: result.targetUrl };
        }
        return {};
      }
      default:
        if (result.exception) this.addLog({ tabId, url, type, action: 'exception', category: null, filter: result.describe(), pageHost });
        return {};
    }
  }

  private onBeforeSendHeaders(details: OnBeforeSendHeadersListenerDetails, scope: BrowsingScope): BeforeSendResponse {
    const settings = this.services.settings.get();
    const headers = details.requestHeaders;
    let changed = false;
    // Onion "display only": no cookie leaves the browser, whatever the cookie jar holds.
    if (scope === 'onion' && settings.onion.strict) changed = dropHeader(headers, 'cookie') || changed;
    if (settings.privacy.sendGpc) {
      headers['Sec-GPC'] = '1';
      changed = true;
    }
    if (settings.privacy.blockThirdPartyCookies && details.resourceType !== 'mainFrame') {
      const ctx = this.lookupContext(details.webContentsId);
      const pageHost = hostnameOf(ctx?.pageUrl || details.referrer || '');
      if (pageHost && isThirdParty(hostnameOf(details.url), pageHost)) {
        for (const name of Object.keys(headers)) {
          if (name.toLowerCase() === 'cookie') {
            delete headers[name];
            changed = true;
          }
        }
      }
    }
    return changed ? { requestHeaders: headers } : {};
  }

  private onHeadersReceived(details: OnHeadersReceivedListenerDetails, scope: BrowsingScope): HeadersReceivedResponse {
    const settings = this.services.settings.get();
    const headers = details.responseHeaders;
    if (!headers) return {};
    let changed = false;
    // Onion "display only": no cookie is stored.
    if (scope === 'onion' && settings.onion.strict) changed = dropHeader(headers, 'set-cookie') || changed;
    const isMain = details.resourceType === 'mainFrame';
    const isFrame = isMain || details.resourceType === 'subFrame';
    const ctx = this.lookupContext(details.webContentsId);
    const pageUrl = isMain ? details.url : ctx?.pageUrl || details.referrer || details.url;
    const pageHost = hostnameOf(pageUrl);

    if (settings.privacy.blockThirdPartyCookies && !isMain && pageHost && isThirdParty(hostnameOf(details.url), pageHost)) {
      for (const name of Object.keys(headers)) {
        if (name.toLowerCase() === 'set-cookie') {
          delete headers[name];
          changed = true;
        }
      }
    }

    const engines = this.services.adblock.engines;
    if (isFrame && engines && settings.adblock.enabled && this.services.siteSettings.get(pageHost).adblock !== false) {
      const csp = engines.content.getCspDirectives({ url: details.url, type: details.resourceType, sourceUrl: pageUrl });
      if (csp) {
        // An additional policy header can only make the page's policy stricter, never weaker.
        const key = Object.keys(headers).find((n) => n.toLowerCase() === 'content-security-policy') ?? 'Content-Security-Policy';
        headers[key] = [...(headers[key] ?? []), csp];
        changed = true;
      }
    }
    return changed ? { responseHeaders: headers } : {};
  }
}

/** Removes every header called `name` (any spelling); true if one was there. */
function dropHeader(headers: Record<string, unknown>, name: string): boolean {
  let dropped = false;
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === name) {
      delete headers[key];
      dropped = true;
    }
  }
  return dropped;
}
