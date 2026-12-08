import type { Session, OnBeforeRequestListenerDetails, CallbackResponse, OnHeadersReceivedListenerDetails, HeadersReceivedResponse, OnBeforeSendHeadersListenerDetails, BeforeSendResponse } from 'electron';
import { hostnameOf, type FilterLogEntry, type InterstitialInfo, type StatCategory } from '@browser/shared';
import { isThirdParty, registrableDomain, stripTrackingParams } from '@browser/privacy-engine';
import { detectLookalike, shouldUpgradeToHttps } from '@browser/security-engine';
import type { Services } from './services.js';

/** What the pipeline needs to know about the tab a request belongs to. */
export interface PageContext {
  tabId: number;
  pageUrl: string;
  isPrivate: boolean;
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
  /** Hosts the user chose to open over plain HTTP (until restart). */
  readonly httpAllowedHosts = new Set<string>();
  /** Hosts the user chose to open despite a warning (until restart). */
  readonly bypassedHosts = new Set<string>();
  private readonly log: FilterLogEntry[] = [];
  private requestCount = 0;
  private requestWindowStart = Date.now();
  private requestsLastMinute = 0;
  private matchSamples = 0;
  private matchMicrosTotal = 0;
  /** Requests that had to wait for the first filter engine (diagnostics, tests). */
  heldRequests = 0;

  constructor(private readonly services: Services, private readonly lookupContext: (webContentsId: number | undefined) => PageContext | null) {}

  install(session: Session): void {
    session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
      const decide = () => {
        try {
          callback(this.onBeforeRequest(details));
        } catch (error) {
          console.error('[pipeline] onBeforeRequest failed', error);
          callback({});
        }
      };
      // No filter engine yet (no shipped baseline and nothing compiled so far): hold the
      // request instead of letting it through unfiltered. Only web requests are held.
      if (this.services.adblock.mustWait() && /^(?:https?|wss?):/i.test(details.url)) {
        this.heldRequests += 1;
        void this.services.adblock.whenReady().then(decide);
      } else {
        decide();
      }
    });
    session.webRequest.onBeforeSendHeaders({ urls: ['<all_urls>'] }, (details, callback) => {
      try {
        callback(this.onBeforeSendHeaders(details));
      } catch {
        callback({});
      }
    });
    session.webRequest.onHeadersReceived({ urls: ['<all_urls>'] }, (details, callback) => {
      try {
        callback(this.onHeadersReceived(details));
      } catch {
        callback({});
      }
    });
  }

  private record(ctx: PageContext | null, pageHost: string, category: StatCategory): void {
    ctx?.recordBlocked(category);
    // Private windows leave no trace in persistent statistics.
    if (!ctx?.isPrivate) this.services.stats.record(pageHost, category);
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

  private onBeforeRequest(details: OnBeforeRequestListenerDetails): CallbackResponse {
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

    // 1. Dangerous destinations.
    if (settings.security.blockDangerousSites && !this.bypassedHosts.has(requestHost)) {
      if (services.adblock.isDangerous({ url, type, sourceUrl: pageUrl })) {
        this.record(ctx, pageHost, 'dangerous');
        this.addLog({ tabId, url, type, action: 'dangerous', category: 'dangerous', filter: 'malware/phishing list', pageHost });
        if (isMain && ctx) {
          ctx.showInterstitial({ kind: 'dangerous', url, host: requestHost, detail: '', canProceed: true }, () => this.bypassedHosts.add(requestHost));
        }
        return { cancel: true };
      }
      if (isMain && ctx && settings.security.lookalikeWarning) {
        const lookalike = detectLookalike(requestHost, registrableDomain(requestHost));
        if (lookalike) {
          this.record(ctx, pageHost, 'dangerous');
          ctx.showInterstitial({ kind: 'lookalike', url, host: requestHost, detail: lookalike.legitimateDomain, canProceed: true }, () => this.bypassedHosts.add(requestHost));
          return { cancel: true };
        }
      }
    }

    const site = services.siteSettings.get(pageHost);

    if (isMain) {
      // 2. HTTPS-first.
      if (settings.security.httpsFirst) {
        const upgraded = shouldUpgradeToHttps(url, this.httpAllowedHosts);
        if (upgraded) {
          ctx?.noteHttpsUpgrade(url);
          this.record(ctx, pageHost, 'httpsUpgrades');
          return { redirectURL: upgraded };
        }
      }
      // 3. Tracking parameters.
      if (details.method === 'GET' && (site.stripTrackingParams ?? settings.privacy.stripTrackingParams)) {
        const cleaned = stripTrackingParams(url);
        if (cleaned) {
          this.record(ctx, pageHost, 'paramsStripped');
          return { redirectURL: cleaned };
        }
      }
    }

    // 4. Filter engine.
    if (!engines || !settings.adblock.enabled || site.adblock === false) return {};
    const sample = (this.requestCount & 15) === 0;
    const t0 = sample ? performance.now() : 0;
    const result = engines.content.match({ url, type, sourceUrl: pageUrl });
    if (sample) {
      this.matchSamples += 1;
      this.matchMicrosTotal += (performance.now() - t0) * 1000;
    }

    switch (result.action) {
      case 'block': {
        if (isMain) {
          // Plain network filters must not block whole documents; only explicit $document rules do.
          if (!result.explicitDocument() || this.bypassedHosts.has(requestHost)) return {};
          this.record(ctx, pageHost, 'ads');
          this.addLog({ tabId, url, type, action: 'block', category: 'ads', filter: result.describe(), pageHost });
          ctx?.showInterstitial({ kind: 'blocked-ad-redirect', url, host: requestHost, detail: result.describe(), canProceed: true }, () => this.bypassedHosts.add(requestHost));
          return { cancel: true };
        }
        const category: StatCategory = engines.tracker.match({ url, type, sourceUrl: pageUrl }).action === 'block' ? 'trackers' : 'ads';
        this.record(ctx, pageHost, category);
        this.addLog({ tabId, url, type, action: 'block', category, filter: result.describe(), pageHost });
        return { cancel: true };
      }
      case 'redirect': {
        this.record(ctx, pageHost, 'ads');
        this.addLog({ tabId, url, type, action: 'redirect', category: 'ads', filter: result.describe(), pageHost });
        return result.targetUrl ? { redirectURL: result.targetUrl } : { cancel: true };
      }
      case 'rewrite': {
        const allowed = (isMain || type === 'subFrame') && details.method === 'GET' && (site.stripTrackingParams ?? settings.privacy.stripTrackingParams);
        if (allowed && result.targetUrl) {
          this.record(ctx, pageHost, 'paramsStripped');
          return { redirectURL: result.targetUrl };
        }
        return {};
      }
      default:
        if (result.exception) this.addLog({ tabId, url, type, action: 'exception', category: null, filter: result.describe(), pageHost });
        return {};
    }
  }

  private onBeforeSendHeaders(details: OnBeforeSendHeadersListenerDetails): BeforeSendResponse {
    const settings = this.services.settings.get();
    const headers = details.requestHeaders;
    let changed = false;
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

  private onHeadersReceived(details: OnHeadersReceivedListenerDetails): HeadersReceivedResponse {
    const settings = this.services.settings.get();
    const headers = details.responseHeaders;
    if (!headers) return {};
    let changed = false;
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
