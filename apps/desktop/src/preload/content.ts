/**
 * Content script for every web page and frame (sandboxed, isolated world).
 * It exposes NOTHING to the page – there is no contextBridge call in this file.
 *
 * Order matters: scriptlets are fetched with one synchronous IPC round trip and
 * injected into the page's main world before the first page script can run.
 */
import { ipcRenderer, webFrame } from 'electron';
import { DOMMonitor } from '@ghostery/adblocker-content';
import { IPC_CONTENT_DOM, IPC_CONTENT_INIT, type ContentInit } from '@browser/shared';
import { startExtendedRules } from './extended.js';
import { startYouTubeModule } from './youtube.js';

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

  if (init.active) {
    for (const script of init.scripts) {
      // Main world, exempt from the page's CSP, executed before page scripts.
      // Each scriptlet gets its own block scope: several of them declare the same top-level
      // helpers (e.g. `class JSONPath`), which would otherwise collide, and one failing
      // scriptlet must not stop the others or leak an exception into the page.
      void webFrame.executeJavaScript(`try {
${script}
} catch (e) {}`).catch(() => undefined);
    }
    if (init.styles) webFrame.insertCSS(init.styles, { cssOrigin: 'user' });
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
          (styles: unknown) => {
            if (typeof styles === 'string' && styles) webFrame.insertCSS(styles, { cssOrigin: 'user' });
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
}

boot();
