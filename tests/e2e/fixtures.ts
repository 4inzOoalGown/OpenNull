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
import { acceptOnlyPage, complianzPage, ncmpPage } from './consent-pages.js';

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
    // Like EasyList Cookie's rule for this dialog: the cookie banner is hidden, nothing is answered.
    'site.localhost##.filtered .cmplz-cookiebanner',
  ].join('\n'),
  privacy: ['! Title: E2E privacy', '||tracker.localhost^'].join('\n'),
  security: ['! Title: E2E security', '||malware.localhost^'].join('\n'),
};

const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

/** One second of silence, 8 kHz mono 8 bit. */
function silentWav(seconds = 1): Buffer {
  const samples = 8000 * seconds;
  const wav = Buffer.alloc(44 + samples, 128);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + samples, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(samples, 40);
  return wav;
}

const page = (title: string, body: string, head = '') => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>${head}</head><body>${body}</body></html>`;

function sitePages(port: number): Record<string, string> {
  const u = (host: string, path: string) => `http://${host}.localhost:${port}${path}`;
  return {
    '/': page('Fixture Home', '<h1 id="h">Hello from fixture</h1><a id="l" href="/second.html">second</a>'),
    '/second.html': page('Second', '<p>second page</p>'),
    // Positive control of the Onion DNS test: a normal window asked to prefetch a name.
    '/prefetch.html': page('Prefetch', '<p>prefetch</p>', '<link rel="dns-prefetch" href="//prefetch-probe.opennull.invalid">'),
    // Plain light page with a light frame of another site (own renderer process) on the right half.
    '/light.html': page(
      'Light',
      `<p>light page</p><iframe id="f" src="${u('media', '/light-frame.html')}" style="position:fixed;left:50%;top:0;width:50%;height:100%;border:0"></iframe>`,
      '<style>html,body{margin:0;background:#fff;color:#000;height:100%}</style>',
    ),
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
    '/icon.html': page('Icon', '<p>page with an icon</p><a id="next" href="/icon2.html">next</a>', '<link rel="icon" type="image/png" href="/icon.png">'),
    '/icon2.html': page('Icon 2', '<p>second page, same icon</p>', '<link rel="icon" type="image/png" href="/icon.png">'),
    '/collapse.html': page(
      'Collapse',
      `<p id="before">text before</p>
      <iframe id="adframe" src="${u('adnet', '/frame.html')}" width="300" height="250" style="border:0"></iframe>
      <img id="adimg" src="${u('adnet', '/banner.png')}" width="728" height="90" alt="advertisement">
      <img id="okimg" src="/icon.png" width="16" height="16" alt="">
      <iframe id="okframe" src="/second.html" width="200" height="100"></iframe>
      <script>setTimeout(() => { const i = new Image(); i.id = 'lateimg'; i.width = 300; i.height = 100; i.src = '${u('adnet', '/late.png')}'; document.body.appendChild(i); }, 200);</script>`,
    ),
    // Autoplay: a page that embeds a player from another site, and one that tries everything a page could do with a "user activation".
    '/embed-media.html': page('Embeds media', `<p>host page</p><iframe id="player" src="${u('media', '/media.html')}" width="300" height="100"></iframe>`),
    '/embed-media-delegated.html': page('Embeds media (delegated)', `<p>host page</p><iframe id="player" src="${u('media', '/media.html')}" width="300" height="100" allow="autoplay"></iframe>`),
    '/activation.html': page(
      'Activation',
      `<audio id="a"></audio>
      <script>
        window.results = { autoplay: 'pending', fullscreen: 'pending', popup: 'pending', clipboard: 'pending', pointerLock: 'pending' };
        const a = document.getElementById('a'); a.src = '/silence.wav';
        a.play().then(() => { results.autoplay = 'played'; }, (e) => { results.autoplay = 'refused:' + e.name; });
        document.documentElement.requestFullscreen().then(() => { results.fullscreen = 'entered'; }, (e) => { results.fullscreen = 'refused:' + e.name; });
        const w = window.open('/second.html?activation'); results.popup = w ? 'opened' : 'blocked';
        navigator.clipboard.writeText('written by page').then(() => { results.clipboard = 'written'; }, (e) => { results.clipboard = 'refused:' + e.name; });
        try { const r = document.body.requestPointerLock(); if (r && r.then) r.then(() => { results.pointerLock = 'locked'; }, (e) => { results.pointerLock = 'refused:' + e.name; }); else results.pointerLock = 'requested'; } catch (e) { results.pointerLock = 'refused:' + e.name; }
      </script>`,
    ),
    '/embeds-auth.html': page('Embeds auth', `<p id="t">page with a password-protected image from another site</p><img id="pw" src="${u('authimg', '/pic.png')}" width="10" height="10">`),
    '/media.html': page(
      'Media',
      `<audio id="a"></audio>
      <script>
        // One second of silence: whether play() is allowed depends only on the autoplay policy.
        const a = document.getElementById('a'); a.src = '/silence.wav';
        window.autoplayResult = 'pending';
        a.play().then(() => { window.autoplayResult = 'played'; }, (e) => { window.autoplayResult = 'refused:' + e.name; });
      </script>
      <form><input id="field" name="field"></form>`,
    ),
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

/** `fixedPort` keeps addresses stable across several browser processes (restart tests). */
export async function startFixtures(tmpDir: string, fixedPort = 0): Promise<Fixtures> {
  const hits: string[] = [];
  const lists = { ...INITIAL_LISTS };
  let pages: Record<string, string> = {};
  let port = 0;

  const handler = (req: IncomingMessage, res: ServerResponse) => {
    const host = (req.headers.host ?? '').split(':')[0]!.replace(/\.localhost$/, '');
    const url = new URL(req.url ?? '/', 'http://x');
    hits.push(`${host}${url.pathname}`);
    const send = (status: number, type: string, body: string | Buffer, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...headers });
      res.end(body);
    };
    // A stand-in for YouTube (the test rewrites the module's rules to these local names): a watch page whose
    // "player" behaves like the real one in the respects the YouTube module relies on – it reads ad
    // placements from the player data, plays an ad clip if there are any, and asks the ad endpoints.
    if (host === 'yt') {
      if (url.pathname === '/content.wav' || url.pathname === '/ad.wav') {
        // Media with byte-range support, so the player can seek (as it can in real streams).
        const body = silentWav(url.pathname === '/ad.wav' ? 3 : 4);
        const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
        if (!range) return send(200, 'audio/wav', body, { 'Accept-Ranges': 'bytes' });
        const from = Math.min(Number(range[1]), body.length - 1);
        const to = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
        return send(206, 'audio/wav', body.subarray(from, to + 1), { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${from}-${to}/${body.length}` });
      }
      if (url.pathname === '/youtubei/v1/player') return send(200, 'application/json', JSON.stringify({ adPlacements: [{ a: 1 }], adSlots: [{ b: 2 }], playerAds: [{ c: 3 }], streamingData: { ok: true } }));
      if (url.pathname.startsWith('/pagead/') || url.pathname.startsWith('/api/stats/ads')) return send(200, 'text/plain', 'ad endpoint reached');
      if (url.pathname === '/watch') {
        return send(
          200,
          'text/html; charset=utf-8',
          page(
            'Fake watch page',
            `<div id="movie_player" class="html5-video-player"><video id="v"></video></div>
            <script>
              const p = document.getElementById('movie_player'); const v = document.getElementById('v');
              p.getPlayerResponse = () => window.ytInitialPlayerResponse;
              const data = window.ytInitialPlayerResponse;
              window.fake = { sawAds: !!(data.adPlacements || data.adSlots || data.playerAds), adEndpoint: 'pending', adVideo: 'pending', contentVideo: 'pending', api: 'pending', adPlayed: 0 };
              const startContent = () => { p.classList.remove('ad-showing'); v.src = '/content.wav'; v.play().catch(() => {}); };
              if (window.fake.sawAds) {
                p.classList.add('ad-showing'); v.src = '/ad.wav';
                // How long the ad clip really ran on the wall clock (a jump to its end does not count as playing).
                const adStarted = performance.now();
                v.addEventListener('ended', () => { window.fake.adPlayed = (performance.now() - adStarted) / 1000; startContent(); }, { once: true });
                v.play().catch(() => {});
              } else startContent();
              const outcome = (key) => [() => { window.fake[key] = 'loaded'; }, () => { window.fake[key] = 'blocked'; }];
              fetch('/pagead/adview?ai=1').then(...outcome('adEndpoint'));
              fetch('http://rr1.gv.localhost:${port}/videoplayback?expire=4803619061&itag=18&ctier=L&source=youtube', { mode: 'no-cors' }).then(...outcome('adVideo'));
              fetch('http://rr1.gv.localhost:${port}/videoplayback?expire=${Math.floor(Date.now() / 1000) + 21600}&itag=248&source=youtube', { mode: 'no-cors' }).then(...outcome('contentVideo'));
              fetch('/youtubei/v1/player?prettyPrint=false', { method: 'POST' }).then((r) => r.json()).then((j) => { window.fake.api = Object.keys(j).sort().join(','); }, () => { window.fake.api = 'failed'; });
            </script>`,
            `<script>
              window.ytcfg = { get: (k) => ({ INNERTUBE_CLIENT_VERSION: '2.20261206.00.00', PLAYER_JS_URL: '/s/player/abcd1234/player_ias.vflset/de_DE/base.js' })[k] };
              window.ytInitialPlayerResponse = { adPlacements: [{ x: 1 }], playerAds: [{ y: 1 }], adSlots: [{ z: 1 }], videoDetails: { videoId: 'abcdefghijk' } };
            </script>`,
          ),
        );
      }
      return send(404, 'text/plain', 'not found');
    }
    if (host.endsWith('.gv')) return send(200, 'application/octet-stream', Buffer.alloc(1024, 9), { 'Access-Control-Allow-Origin': '*' });
    if (host === 'authimg') return send(401, 'text/plain', 'auth required', { 'WWW-Authenticate': 'Basic realm="image"' });
    if (host === 'site') {
      if (url.pathname === '/first-party.js') return send(200, 'text/javascript', 'window.firstPartyLoaded = true;');
      if (url.pathname === '/silence.wav') return send(200, 'audio/wav', silentWav());
      if (url.pathname === '/icon.png' || url.pathname === '/favicon.ico') return send(200, 'image/png', PNG_1X1, { 'Cache-Control': 'max-age=3600' });
      if (url.pathname === '/auth') {
        // HTTP Basic authentication: user "tester", password "s3cret".
        if (req.headers.authorization === `Basic ${Buffer.from('tester:s3cret').toString('base64')}`) return send(200, 'text/html', page('Signed in', '<p id="ok">AUTH OK</p>'));
        return send(401, 'text/html', page('Unauthorized', '<p id="denied">401 – sign-in required</p>'), { 'WWW-Authenticate': 'Basic realm="Test realm"' });
      }
      if (url.pathname === '/slow.bin') {
        // 1 MB announced, delivered in small pieces over many seconds.
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(1024 * 1024), 'Content-Disposition': 'attachment; filename="slow.bin"' });
        let sent = 0;
        const timer = setInterval(() => {
          if (sent >= 1024 * 1024 || res.destroyed) return clearInterval(timer);
          res.write(Buffer.alloc(8192, 3));
          sent += 8192;
          if (sent >= 1024 * 1024) res.end();
        }, 150);
        res.on('close', () => clearInterval(timer));
        return;
      }
      if (url.pathname === '/file.bin') return send(200, 'application/octet-stream', Buffer.alloc(4096, 7), { 'Content-Disposition': 'attachment; filename="report.bin"' });
      if (url.pathname === '/setup.exe') return send(200, 'application/octet-stream', Buffer.alloc(2048, 1), { 'Content-Disposition': 'attachment; filename="setup.exe"' });
      if (url.pathname === '/traversal') return send(200, 'application/octet-stream', Buffer.alloc(64, 2), { 'Content-Disposition': 'attachment; filename="..\\\\..\\\\evil.txt"' });
      if (url.pathname === '/set-cookie') return send(200, 'text/html', page('Cookie', 'cookie set'), { 'Set-Cookie': 'sid=normal123; Path=/' });
      if (url.pathname === '/consent.html') return send(200, 'text/html; charset=utf-8', complianzPage(false));
      if (url.pathname === '/consent-filtered.html') return send(200, 'text/html; charset=utf-8', complianzPage(true));
      if (url.pathname === '/consent-ncmp.html') return send(200, 'text/html; charset=utf-8', ncmpPage());
      if (url.pathname === '/consent-accept-only.html') return send(200, 'text/html; charset=utf-8', acceptOnlyPage());
      if (url.pathname.startsWith('/consent-answer/')) return send(204, 'text/plain', '');
      const body = pages[url.pathname];
      return body ? send(200, 'text/html; charset=utf-8', body) : send(404, 'text/plain', 'not found');
    }
    // A second, unblocked site that hosts a media page and embeds the first site's player.
    if (host === 'media') {
      if (url.pathname === '/silence.wav') return send(200, 'audio/wav', silentWav());
      if (url.pathname === '/media.html') return send(200, 'text/html; charset=utf-8', pages['/media.html']!);
      if (url.pathname === '/light-frame.html') return send(200, 'text/html; charset=utf-8', page('Light frame', '<p>frame</p>', '<style>html,body{margin:0;background:#fff;height:100%}</style>'));
      if (url.pathname === '/embed-site.html') return send(200, 'text/html; charset=utf-8', page('Embeds site', `<iframe id="player" src="http://site.localhost:${port}/media.html" width="300" height="100" allow="autoplay"></iframe>`));
      return send(404, 'text/plain', 'not found');
    }
    if (host === 'adnet') {
      if (url.pathname.endsWith('.png')) return send(200, 'image/png', PNG_1X1);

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
  await new Promise<void>((resolve) => server.listen(fixedPort, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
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
    // The browser is still running when a test ends and may hold connections open (keep-alive,
    // speculative connects). close() alone would wait for them – up to the server's own timeouts.
    close: async () => {
      const closing = new Promise((resolve) => server.close(resolve));
      server.closeAllConnections();
      await closing;
      if (httpsServer) {
        const closingHttps = new Promise((resolve) => httpsServer!.close(resolve));
        httpsServer.closeAllConnections();
        await closingHttps;
      }
    },
  };
}
