import { ipcMain } from 'electron';
import {
  type BrowsingScope, IPC_CONTENT_DOM, IPC_CONTENT_EVENT, IPC_CONTENT_INIT, IPC_CONTENT_SPONSOR, IPC_CONTENT_YT_PROBE, IPC_CONTENT_YT_REPORT, hostnameOf, isHttpUrl, siteAllowsAutoplay,
  type ContentInit, type SponsorSegment,
} from '@browser/shared';
import { buildLookupUrl, isValidVideoId, parseLookupResponse } from '@browser/privacy-engine';
import { consentWanted } from './consent.js';
import type { Services } from './services.js';

const INACTIVE: ContentInit = { active: false, styles: '', scripts: [], extended: [], observeDom: false, youtube: null, autoplay: false, consent: false };
const MAX_FEATURES = 4000;
type SegmentCache = Map<string, { time: number; segments: SponsorSegment[] }>;
const segmentCaches: Record<BrowsingScope, SegmentCache> = { normal: new Map(), private: new Map(), onion: new Map() };

/** Last private or Onion window closed: forget which videos were looked up there. */
export function clearScopedContentState(scope: Exclude<BrowsingScope, 'normal'>): void {
  segmentCaches[scope].clear();
}

function cleanList(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const out: string[] = [];
  for (const item of input) {
    if (typeof item === 'string' && item.length > 0 && item.length <= 300) out.push(item);
    if (out.length >= MAX_FEATURES) break;
  }
  return out;
}

/**
 * IPC surface for the content script that runs inside every web page.
 * These channels are reachable from (isolated-world code of) untrusted
 * renderers, so they only ever return data derived from filter lists for the
 * calling frame and accept nothing but strictly validated, size-limited input.
 */
export function installContentIpc(services: Services): void {
  // Synchronous on purpose: scriptlets must be injected before the first page script runs.
  ipcMain.on(IPC_CONTENT_INIT, (event, href: unknown) => {
    try {
      const tab = services.windows.tabByWebContentsId(event.sender.id);
      if (!tab || tab.kind !== 'web' || typeof href !== 'string' || href.length > 8192 || !isHttpUrl(href)) {
        event.returnValue = INACTIVE;
        return;
      }
      const isMainFrame = event.senderFrame !== null && event.senderFrame === event.sender.mainFrame;
      const pageHost = hostnameOf(isMainFrame ? href : tab.pageContext.pageUrl || event.sender.getURL() || href);
      const settings = services.settings.get();
      const site = services.siteSettings.get(pageHost);
      const engines = services.adblock.engines;
      const active = engines !== null && settings.adblock.enabled && site.adblock !== false;
      const youtube =
        isMainFrame && services.youtube.isYouTubeHost(pageHost)
          ? {
              fallbackSkip: active && settings.adblock.youtubeFallback && services.youtube.isPatchActive('fallback-skip'),
              // Lookups go out over the browser's own (direct) connection – never for an Onion window.
              sponsorBlock: settings.sponsorblock.enabled && site.sponsorblock !== false && tab.window.scope !== 'onion',
              watch: active && services.youtube.isPatchActive('playback-watch'),
            }
          : null;
      // Only the top-level document of an allowed site; never a frame, whatever page it is embedded in.
      const autoplay = isMainFrame && settings.tabs.blockAutoplay && siteAllowsAutoplay(pageHost, site);
      const consent = consentWanted(settings, site, tab);
      if (!active || !engines) {
        event.returnValue = { ...INACTIVE, youtube, autoplay, consent } satisfies ContentInit;
        return;
      }
      const wantStyles = settings.adblock.cosmetic && site.cosmetic !== false;
      const wantScripts = settings.adblock.scriptlets && site.scriptlets !== false;
      const cosmetics = engines.content.getInitialCosmetics(href, { styles: wantStyles, scriptlets: wantScripts });
      event.returnValue = { active: cosmetics.active, styles: cosmetics.styles, scripts: cosmetics.scripts, extended: cosmetics.extended.slice(0, 500), observeDom: cosmetics.active && wantStyles, youtube, autoplay, consent } satisfies ContentInit;
    } catch (error) {
      console.error('[content] init failed', error);
      event.returnValue = INACTIVE;
    }
  });

  ipcMain.handle(IPC_CONTENT_DOM, (event, features: unknown): string => {
    const tab = services.windows.tabByWebContentsId(event.sender.id);
    const frameUrl = event.senderFrame?.url ?? '';
    if (!tab || tab.kind !== 'web' || !isHttpUrl(frameUrl)) return '';
    const settings = services.settings.get();
    const pageHost = hostnameOf(tab.pageContext.pageUrl || frameUrl);
    const site = services.siteSettings.get(pageHost);
    const engines = services.adblock.engines;
    if (!engines || !settings.adblock.enabled || !settings.adblock.cosmetic || site.adblock === false || site.cosmetic === false) return '';
    const f = (typeof features === 'object' && features !== null ? features : {}) as Record<string, unknown>;
    return engines.content.getDomCosmetics(frameUrl, { classes: cleanList(f.classes), ids: cleanList(f.ids), hrefs: cleanList(f.hrefs) });
  });

  ipcMain.handle(IPC_CONTENT_SPONSOR, async (event, videoId: unknown): Promise<SponsorSegment[]> => {
    const tab = services.windows.tabByWebContentsId(event.sender.id);
    const frame = event.senderFrame;
    if (!tab || tab.kind !== 'web' || !frame || frame !== event.sender.mainFrame) return [];
    // The lookup would leave over the direct connection and tie the video to this computer's address.
    if (tab.window.scope === 'onion') return [];
    const host = hostnameOf(frame.url);
    if (!services.youtube.isYouTubeHost(host) || typeof videoId !== 'string' || !isValidVideoId(videoId)) return [];
    const settings = services.settings.get();
    if (!settings.sponsorblock.enabled || services.siteSettings.get(host).sponsorblock === false) return [];
    const categories = settings.sponsorblock.categories;
    if (categories.length === 0) return [];
    const segmentCache = segmentCaches[tab.window.scope];
    const cacheKey = `${videoId}|${categories.join(',')}`;
    const cached = segmentCache.get(cacheKey);
    if (cached && Date.now() - cached.time < 10 * 60_000) return cached.segments;
    try {
      // Sent from the cookie-less system session; only a 4-character hash prefix of the video id leaves the machine.
      const response = await services.sessions.system.fetch(buildLookupUrl(videoId, categories), { credentials: 'omit', signal: AbortSignal.timeout(5000) });
      const segments = response.status === 404 ? [] : response.ok ? parseLookupResponse(await response.json(), videoId, categories) : [];
      if (segmentCache.size > 200) segmentCache.delete(segmentCache.keys().next().value as string);
      segmentCache.set(cacheKey, { time: Date.now(), segments });
      return segments;
    } catch {
      return [];
    }
  });

  // Reports of the YouTube module. Senders are page processes: only the top frame of a YouTube
  // tab is heard, at a limited rate, and everything is validated field by field in the service.
  const reportBudget = new Map<number, { windowStart: number; count: number }>();
  const youtubeSender = (event: Electron.IpcMainEvent): { isPrivate: boolean } | null => {
    const tab = services.windows.tabByWebContentsId(event.sender.id);
    const frame = event.senderFrame;
    if (!tab || tab.kind !== 'web' || !frame || frame !== event.sender.mainFrame || !services.youtube.isYouTubeHost(hostnameOf(frame.url))) return null;
    const now = Date.now();
    const budget = reportBudget.get(event.sender.id) ?? { windowStart: now, count: 0 };
    if (now - budget.windowStart > 60_000) {
      budget.windowStart = now;
      budget.count = 0;
    }
    budget.count += 1;
    if (reportBudget.size > 500) reportBudget.clear();
    reportBudget.set(event.sender.id, budget);
    return budget.count > 40 ? null : { isPrivate: tab.window.isPrivate };
  };
  ipcMain.on(IPC_CONTENT_YT_PROBE, (event, probe: unknown) => {
    if (youtubeSender(event)) services.youtube.onProbe(probe);
  });
  ipcMain.on(IPC_CONTENT_YT_REPORT, (event, report: unknown) => {
    const sender = youtubeSender(event);
    if (sender) services.youtube.onReport(report, !sender.isPrivate);
  });

  const eventBudget = new Map<number, { windowStart: number; count: number }>();
  ipcMain.on(IPC_CONTENT_EVENT, (event, name: unknown) => {
    const tab = services.windows.tabByWebContentsId(event.sender.id);
    if (!tab || tab.kind !== 'web' || name !== 'youtube-ad-skipped') return;
    if (!services.youtube.isYouTubeHost(hostnameOf(event.senderFrame?.url ?? ''))) return;
    const now = Date.now();
    const budget = eventBudget.get(event.sender.id) ?? { windowStart: now, count: 0 };
    if (now - budget.windowStart > 60_000) {
      budget.windowStart = now;
      budget.count = 0;
    }
    budget.count += 1;
    eventBudget.set(event.sender.id, budget);
    if (budget.count > 30) return;
    tab.pageContext.recordBlocked('ads');
    if (!tab.window.isPrivate) services.stats.record('www.youtube.com', 'ads');
  });
}
