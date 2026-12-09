/**
 * Content script for every web page and frame (sandboxed, isolated world).
 * It exposes NOTHING to the page – there is no contextBridge call in this file.
 *
 * Order matters: scriptlets are fetched with one synchronous IPC round trip and
 * injected into the page's main world before the first page script can run.
 */
import { ipcRenderer, webFrame } from 'electron';
import { DOMMonitor } from '@ghostery/adblocker-content';
import { IPC_CONTENT_COLLAPSE, IPC_CONTENT_DOM, IPC_CONTENT_INIT, type ContentInit } from '@browser/shared';
import { startConsent } from './consent.js';
import { startExtendedRules } from './extended.js';
import { UserStyles } from './user-styles.js';
import { startYouTubeModule } from './youtube.js';

/**
 * Takes elements whose request was blocked out of the layout, so no empty box or
 * "broken image" symbol stays behind. Only elements that point at exactly the blocked URL are touched.
 */
function collapseBlocked(urls: unknown): void {
  if (!Array.isArray(urls) || urls.length === 0) return;
  const blocked = new Set<string>();
  for (const url of urls.slice(0, 200)) if (typeof url === 'string') blocked.add(url);
  const candidates = document.querySelectorAll<HTMLElement>('img, iframe, embed, object, video, audio, picture > source');
  for (const element of candidates) {
    const source = (element as HTMLImageElement).currentSrc || (element as HTMLImageElement).src || (element as HTMLObjectElement).data || '';
    if (!source || !blocked.has(source)) continue;
    const target = element.tagName === 'SOURCE' && element.parentElement ? element.parentElement : element;
    target.style.setProperty('display', 'none', 'important');
  }
}

function boot(): void {
  const protocol = window.location.protocol;
  if (protocol !== 'http:' && protocol !== 'https:') return;

  let init: ContentInit;
  try {
    init = ipcRenderer.sendSync(IPC_CONTENT_INIT, window.location.href) as ContentInit;
  } catch {
    return;
  }
  if (!init) return;

  // Autoplay is blocked globally through Chromium's "needs a user activation" policy. The top-level
  // document of a site that may start media on its own gets that activation here – at document
  // start, before any page script can ask to play. Frames never get it.
  if (init.autoplay && window.top === window) void webFrame.executeJavaScript('void 0', true).catch(() => undefined);

  const styles = new UserStyles();

  if (init.active) {
    ipcRenderer.on(IPC_CONTENT_COLLAPSE, (_event, urls: unknown) => {
      // The element may be inserted a moment after its request was decided.
      collapseBlocked(urls);
      setTimeout(() => collapseBlocked(urls), 300);
    });
    for (const script of init.scripts) {
      // Main world, exempt from the page's CSP, executed before page scripts.
      // Each scriptlet gets its own block scope: several of them declare the same top-level
      // helpers (e.g. `class JSONPath`), which would otherwise collide, and one failing
      // scriptlet must not stop the others or leak an exception into the page.
      void webFrame.executeJavaScript(`try {
${script}
} catch (e) {}`).catch(() => undefined);
    }
    styles.insert(init.styles);
    if (init.extended.length > 0) startExtendedRules(init.extended);

    if (init.observeDom) {
      // Generic cosmetic filters are looked up only for classes/ids/links that actually
      // appear in the document – including nodes inserted later (dynamic ads).
      let pending: { classes: string[]; ids: string[]; hrefs: string[] } | null = null;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const flush = () => {
        timer = null;
        const features = pending;
        pending = null;
        if (!features) return;
        ipcRenderer.invoke(IPC_CONTENT_DOM, features).then(
          (css: unknown) => {
            if (typeof css === 'string') styles.insert(css);
          },
          () => undefined,
        );
      };
      const monitor = new DOMMonitor((update) => {
        if (update.type !== 'features') return;
        pending ??= { classes: [], ids: [], hrefs: [] };
        pending.classes.push(...update.classes);
        pending.ids.push(...update.ids);
        pending.hrefs.push(...update.hrefs);
        timer ??= setTimeout(flush, 60);
      });
      const start = () => {
        monitor.queryAll(window);
        monitor.start(window);
      };
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
      else start();
      window.addEventListener('pagehide', () => monitor.stop(), { once: true });
    }
  }

  if (init.youtube) startYouTubeModule(init.youtube);
  if (init.consent) startConsent(styles);
}

boot();
