/**
 * Local, fully controlled test sites. Everything is served from one HTTP server
 * on 127.0.0.1; different roles are distinguished by *.localhost host names,
 * which Chromium resolves to the loopback interface.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

export interface Fixtures {
  port: number;
  httpsPort: number | null;
  /** Every request that reached the server: "host/path". */
  hits: string[];
  url(host: string, path: string): string;
  wasRequested(host: string, pathPrefix: string): boolean;
  /** Mutable filter list texts, keyed by the list id used in the test catalogue mapping. */
  lists: { ads: string; privacy: string; security: string };
  close(): Promise<void>;
}

export const INITIAL_LISTS = {
  ads: [
    '! Title: E2E ads',
    '||adnet.localhost^$third-party',
    '@@||adnet.localhost^*/allowed.js',
    '||docblock.localhost^$document',
    '||redirected.localhost^$script,redirect=noopjs',
    'site.localhost##.ad-banner',
    '##.generic-ad-box',
    'site.localhost##+js(set-constant, adsEnabled, false)',
    // Several scriptlets of the same kind share top-level helper declarations – they must not collide.
    'site.localhost##+js(json-prune, adPlacements)',
    'site.localhost##+js(json-prune, playerAds)',
    'site.localhost##+js(json-prune, adSlots)',
    'site.localhost##+js(set-constant, secondConstant, 7)',
    'site.localhost##.promo:has-text(Sponsored)',
    'site.localhost##.label-ad:upward(.card)',
    'site.localhost##.tracker-note:remove()',
  ].join('\n'),
  privacy: ['! Title: E2E privacy', '||tracker.localhost^'].join('\n'),
  security: ['! Title: E2E security', '||malware.localhost^'].join('\n'),
};

const page = (title: string, body: string, head = '') => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>${head}</head><body>${body}</body></html>`;

function sitePages(port: number): Record<string, string> {
  const u = (host: string, path: string) => `http://${host}.localhost:${port}${path}`;
  return {
    '/': page('Fixture Home', '<h1 id="h">Hello from fixture</h1><a id="l" href="/second.html">second</a>'),
    '/second.html': page('Second', '<p>second page</p>'),
    '/ads.html': page(
      'Ads',
      `
      <div class="ad-banner" id="banner">BANNER AD</div>
      <div id="content">real content</div>
      <div class="promo" id="promo-ad">Sponsored: buy now</div>
      <div class="promo" id="promo-ok">Editor's pick</div>
      <div class="card" id="card-ad"><span class="label-ad">Ad</span> teaser</div>
      <div class="card" id="card-ok">normal teaser</div>
      <p class="tracker-note" id="note">removed by rule</p>
      <script src="${u('adnet', '/ad.js')}"></script>
      <script src="${u('adnet', '/allowed.js')}"></script>
      <script src="${u('redirected', '/lib.js')}"></script>
      <script src="/first-party.js"></script>
      <img id="pixel" src="${u('tracker', '/pixel.gif')}">
      <iframe id="adframe" src="${u('adnet', '/frame.html')}"></iframe>
      <script>
        window.fetchResult = 'pending';
        fetch('${u('tracker', '/collect')}', { mode: 'no-cors' }).then(() => { window.fetchResult = 'ok'; }, () => { window.fetchResult = 'blocked'; });
        const x = new XMLHttpRequest();
        window.xhrResult = 'pending';
        x.onload = () => { window.xhrResult = 'ok'; };
        x.onerror = () => { window.xhrResult = 'blocked'; };
        x.open('GET', '${u('tracker', '/xhr')}'); x.send();
        setTimeout(() => { const d = document.createElement('div'); d.className = 'generic-ad-box'; d.id = 'dynamic'; d.textContent = 'DYNAMIC AD'; document.body.appendChild(d); }, 300);
        setTimeout(() => { const d = document.createElement('div'); d.className = 'promo'; d.id = 'promo-late'; d.textContent = 'Sponsored later'; document.body.appendChild(d); }, 500);
      </script>`,
      // Runs before everything else: the scriptlet must already be in place.
      `<script>window.adsEnabled = true; window.adsEnabledSeen = window.adsEnabled; window.pruned = JSON.parse('{"adPlacements":[1],"playerAds":[2],"adSlots":[3],"video":"ok"}'); window.pageScriptRan = true;</script>`,
    ),
    '/popups.html': page(
      'Popups',
      `
      <button id="one" style="position:fixed;left:20px;top:20px;width:120px;height:40px" onclick="window.open('/second.html')">one</button>
      <button id="two" style="position:fixed;left:20px;top:80px;width:120px;height:40px" onclick="window.open('/second.html?a');window.open('/second.html?b')">two</button>
      <button id="adpop" style="position:fixed;left:20px;top:140px;width:120px;height:40px" onclick="window.open('${u('adnet', '/landing.html')}')">ad</button>
      <script>window.autoPopup = window.open('/second.html?auto'); window.autoPopupBlocked = (window.autoPopup === null);</script>`,
    ),
    '/escape.html': page(
      'Escape',
      `<iframe id="f" src="about:blank"></iframe>
      <script>
        window.results = {
          bridge: typeof window.browser,
          require: typeof window.require,
          process: typeof window.process,
          ipc: typeof window.ipcRenderer,
          electron: typeof window.electron,
        };
      </script>`,
    ),
    '/storage.html': page('Storage', '<script>window.readState = () => ({ cookie: document.cookie, ls: localStorage.getItem("k") });</script>'),
    '/permission.html': page('Permission', '<script>window.ask = () => Notification.requestPermission();</script>'),
    '/landing.html': page('Landing', '<p id="q"></p><script>document.getElementById("q").textContent = location.search;</script>'),
    '/long.html': page('Find', '<p>alpha beta gamma alpha delta alpha</p>'),
  };
}

function generateCertificate(dir: string): { key: Buffer; cert: Buffer } | null {
  const candidates = ['openssl', 'C:/Program Files/Git/usr/bin/openssl.exe', 'C:/Program Files/Git/mingw64/bin/openssl.exe'];
  const key = join(dir, 'key.pem');
  const cert = join(dir, 'cert.pem');
  for (const bin of candidates) {
    try {
      execFileSync(bin, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=secure.localhost'], { stdio: 'ignore', timeout: 20_000 });
      if (existsSync(key) && existsSync(cert)) return { key: readFileSync(key), cert: readFileSync(cert) };
    } catch {
      /* try next candidate */
    }
  }
  return null;
}

export async function startFixtures(tmpDir: string): Promise<Fixtures> {
  const hits: string[] = [];
  const lists = { ...INITIAL_LISTS };
  let pages: Record<string, string> = {};

  const handler = (req: IncomingMessage, res: ServerResponse) => {
    const host = (req.headers.host ?? '').split(':')[0]!.replace(/\.localhost$/, '');
    const url = new URL(req.url ?? '/', 'http://x');
    hits.push(`${host}${url.pathname}`);
    const send = (status: number, type: string, body: string | Buffer, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...headers });
      res.end(body);
    };
    if (host === 'site') {
      if (url.pathname === '/first-party.js') return send(200, 'text/javascript', 'window.firstPartyLoaded = true;');
      if (url.pathname === '/file.bin') return send(200, 'application/octet-stream', Buffer.alloc(4096, 7), { 'Content-Disposition': 'attachment; filename="report.bin"' });
      if (url.pathname === '/setup.exe') return send(200, 'application/octet-stream', Buffer.alloc(2048, 1), { 'Content-Disposition': 'attachment; filename="setup.exe"' });
      if (url.pathname === '/traversal') return send(200, 'application/octet-stream', Buffer.alloc(64, 2), { 'Content-Disposition': 'attachment; filename="..\\\\..\\\\evil.txt"' });
      if (url.pathname === '/set-cookie') return send(200, 'text/html', page('Cookie', 'cookie set'), { 'Set-Cookie': 'sid=normal123; Path=/' });
      const body = pages[url.pathname];
      return body ? send(200, 'text/html; charset=utf-8', body) : send(404, 'text/plain', 'not found');
    }
    if (host === 'adnet') {
      if (url.pathname === '/ad.js') return send(200, 'text/javascript', 'window.adLoaded = true;');
      if (url.pathname === '/allowed.js') return send(200, 'text/javascript', 'window.allowedLoaded = true;');
      return send(200, 'text/html', page('Ad network', 'AD CONTENT'));
    }
    if (host === 'redirected') return send(200, 'text/javascript', 'window.redirectedOriginalLoaded = true;');
    if (host === 'tracker') return send(200, url.pathname.endsWith('.gif') ? 'image/gif' : 'text/plain', 'tracked', { 'Access-Control-Allow-Origin': '*' });
    if (host === 'malware') return send(200, 'text/html', page('Malware', 'MALWARE PAGE'));
    if (host === 'docblock') return send(200, 'text/html', page('Ad landing', 'AD LANDING'));
    return send(404, 'text/plain', 'unknown host');
  };

  const server: Server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  pages = sitePages(port);

  let httpsServer: Server | null = null;
  let httpsPort: number | null = null;
  const certificate = generateCertificate(tmpDir);
  if (certificate) {
    httpsServer = createHttpsServer(certificate, (_req, res) => {
      hits.push('secure/');
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(page('Self signed', 'SHOULD NEVER RENDER'));
    });
    await new Promise<void>((resolve) => httpsServer!.listen(0, '127.0.0.1', resolve));
    httpsPort = (httpsServer.address() as AddressInfo).port;
  }

  return {
    port,
    httpsPort,
    hits,
    lists,
    url: (host, path) => `http://${host}.localhost:${port}${path}`,
    wasRequested: (host, pathPrefix) => hits.some((h) => h.startsWith(`${host}${pathPrefix}`)),
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      if (httpsServer) await new Promise((resolve) => httpsServer!.close(resolve));
    },
  };
}
