/**
 * Stand-in for the Tor program in the OpenNull Onion tests. Runs as a separate process (Electron as
 * Node), started by the browser exactly like tor.exe: `-f torrc --defaults-torrc file`.
 *
 * It implements the parts of Tor the browser relies on – control port (cookie authentication,
 * TAKEOWNERSHIP, GETINFO, SETEVENTS, SIGNAL), a SOCKS5 port and __OwningControllerProcess – and a
 * closed "Internet" that exists only behind its SOCKS port: *.tortest and *.onion. Nothing in that
 * world can be reached directly, so every page that loads proves the request went through the proxy,
 * and every SOCKS request is logged with the address type the browser used (host name or IP).
 *
 * Environment:
 *   FAKE_TOR_MODE          ok | stall | bad-cookie | no-port   (default ok)
 *   FAKE_TOR_LOG           file for JSON lines: socks requests, http requests, signals
 *   FAKE_TOR_FIXTURE_PORT  port of the test's normal fixture server (pages reference it as leak probes)
 */
import { randomBytes } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect, createServer, type Socket } from 'node:net';
import { dirname, join } from 'node:path';
import { complianzPage } from './consent-pages.js';

const mode = process.env.FAKE_TOR_MODE ?? 'ok';
const logFile = process.env.FAKE_TOR_LOG ?? '';
const fixturePort = process.env.FAKE_TOR_FIXTURE_PORT ?? '1';
const ONION_V3 = 'abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuvwx.onion';

function log(entry: Record<string, unknown>): void {
  if (logFile) appendFileSync(logFile, `${JSON.stringify({ time: Date.now(), ...entry })}\n`);
}

// ------------------------------------------------------------------ configuration (torrc)
const args = process.argv.slice(2);
const torrcPath = args[args.indexOf('-f') + 1]!;
const config = new Map<string, string>();
for (const line of readFileSync(torrcPath, 'utf8').split(/\r?\n/)) {
  const m = /^(\S+)\s+(.*)$/.exec(line.trim());
  if (!m) continue;
  const raw = m[2]!;
  config.set(m[1]!, raw.startsWith('"') ? raw.slice(1, -1).replace(/\\(.)/g, '$1') : raw);
}
const ownerPid = Number(config.get('__OwningControllerProcess') ?? 0);
const cookie = randomBytes(32);
writeFileSync(config.get('CookieAuthFile')!, cookie);
writeFileSync(join(dirname(config.get('CookieAuthFile')!), 'fake-tor-pid'), String(process.pid));
log({ type: 'start', mode, pid: process.pid, owner: ownerPid, socksPortOption: config.get('SocksPort'), controlPortOption: config.get('ControlPort') });

// Tor exits when its owning process is gone.
if (ownerPid) {
  setInterval(() => {
    try {
      process.kill(ownerPid, 0);
    } catch {
      log({ type: 'exit', reason: 'owner gone' });
      process.exit(0);
    }
  }, 300);
}

// ------------------------------------------------------------------ the closed world behind the SOCKS port
const page = (title: string, body: string) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>body{margin:0;background:#fff}</style></head><body>${body}</body></html>`;

const world = createHttpServer((req: IncomingMessage, res: ServerResponse) => {
  const host = (req.headers.host ?? '').split(':')[0]!.toLowerCase();
  const url = new URL(req.url ?? '/', 'http://x');
  log({ type: 'http', host, path: url.pathname, cookie: req.headers.cookie ?? '', language: req.headers['accept-language'] ?? '' });
  const send = (status: number, type: string, body: string | Buffer, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...headers });
    res.end(body);
  };
  if (host === 'check.tortest' && url.pathname === '/api/ip') return send(200, 'application/json', JSON.stringify({ IsTor: true, IP: '203.0.113.7' }));
  if (host === 'adnet.tortest') return send(200, 'image/png', Buffer.alloc(16));
  if (host === ONION_V3) return send(200, 'text/html; charset=utf-8', page('Onion service', '<h1 id="h">hello from an onion service</h1>'));
  if (host === 'site.tortest') {
    if (url.pathname === '/cookie') return send(200, 'text/html; charset=utf-8', page('Cookie', 'cookie set'), { 'Set-Cookie': 'onion_sid=tor123; Path=/' });
    if (url.pathname === '/js') return send(200, 'text/html; charset=utf-8', page('Script', '<script>fetch("/js-ran")</script>script page'));
    if (url.pathname === '/js-ran') return send(204, 'text/plain', '');
    if (url.pathname === '/storage-check') return send(200, 'text/html; charset=utf-8', page('Storage check', '<script>fetch("/storage-value/" + (localStorage.getItem("where") ?? "none"))</script>checked'));
    if (url.pathname.startsWith('/storage-value/')) return send(204, 'text/plain', '');
    if (url.pathname === '/consent') return send(200, 'text/html; charset=utf-8', complianzPage(false));
    if (url.pathname.startsWith('/consent-answer/')) return send(204, 'text/plain', '');
    if (url.pathname === '/storage') return send(200, 'text/html; charset=utf-8', page('Storage', '<script>localStorage.setItem("where", "onion")</script>stored'));
    if (url.pathname === '/webrtc')
      return send(
        200,
        'text/html; charset=utf-8',
        page(
          'WebRTC',
          `<script>
            window.candidates = [];
            window.webrtcDone = false;
            (async () => {
              try {
                const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.tortest:3478' }] });
                pc.createDataChannel('x');
                pc.onicecandidate = (e) => { if (e.candidate) window.candidates.push(e.candidate.candidate); };
                await pc.setLocalDescription(await pc.createOffer());
                setTimeout(() => { window.sdp = pc.localDescription ? pc.localDescription.sdp : ''; window.webrtcDone = true; }, 3000);
              } catch (e) { window.webrtcError = String(e); window.webrtcDone = true; }
            })();
          </script>`,
        ),
      );
    // The main test page: an ad (blocked by the filter lists), hidden content (cosmetic filter) and
    // probes that would reach the test machine directly if anything bypassed the proxy.
    return send(
      200,
      'text/html; charset=utf-8',
      page(
        'Tor test site',
        `<link rel="dns-prefetch" href="//prefetch-hint.tortest"><link rel="preconnect" href="http://preconnect-hint.tortest">
         <h1 id="h">hello through the stand-in Tor</h1>
         <a href="http://anchor-hint.tortest/">link</a>
         <div class="ad-banner" id="banner">ad banner</div>
         <img id="ad" src="http://adnet.tortest/ad.png">
         <img id="probe-loopback" src="http://127.0.0.1:${fixturePort}/leak/loopback.png">
         <img id="probe-localhost" src="http://leak.localhost:${fixturePort}/leak/localhost.png">
         <img id="probe-ip" src="http://198.51.100.1/leak/ip.png">`,
      ),
    );
  }
  send(404, 'text/plain', 'not in the test world');
});
world.listen(0, '127.0.0.1');

// ------------------------------------------------------------------ SOCKS5 (RFC 1928, no authentication, CONNECT only)
function isPrivateAddress(host: string): boolean {
  return /^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || host === '::1' || host === 'localhost' || host.endsWith('.localhost');
}

const socks = createServer((client: Socket) => {
  let stage = 0;
  let buffer = Buffer.alloc(0);
  client.on('error', () => undefined);
  client.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    if (stage === 0) {
      if (buffer.length < 2 || buffer.length < 2 + buffer[1]!) return;
      buffer = buffer.subarray(2 + buffer[1]!);
      client.write(Buffer.from([5, 0]));
      stage = 1;
    }
    if (stage === 1) {
      if (buffer.length < 5) return;
      const atyp = buffer[3]!;
      let host = '';
      let offset = 4;
      if (atyp === 1) {
        if (buffer.length < 10) return;
        host = [...buffer.subarray(4, 8)].join('.');
        offset = 8;
      } else if (atyp === 3) {
        const len = buffer[4]!;
        if (buffer.length < 5 + len + 2) return;
        host = buffer.subarray(5, 5 + len).toString('utf8');
        offset = 5 + len;
      } else if (atyp === 4) {
        if (buffer.length < 22) return;
        host = buffer.subarray(4, 20).toString('hex');
        offset = 20;
      } else {
        return client.destroy();
      }
      const port = buffer.readUInt16BE(offset);
      const rest = buffer.subarray(offset + 2);
      stage = 2;
      const kind = atyp === 3 ? 'domain' : atyp === 1 ? 'ipv4' : 'ipv6';
      log({ type: 'socks', atyp: kind, host: host.toLowerCase(), port, command: buffer[1] });
      const reply = (code: number) => client.write(Buffer.from([5, code, 0, 1, 0, 0, 0, 0, 0, 0]));
      if (buffer[1] !== 1) return reply(7), client.end();
      const lower = host.toLowerCase();
      // Like Tor: no connections to private or local addresses.
      if (isPrivateAddress(lower)) return reply(2), client.end();
      if (!(lower.endsWith('.tortest') || lower.endsWith('.onion'))) return reply(4), client.end();
      const address = world.address();
      if (!address || typeof address === 'string') return reply(1), client.end();
      const target = connect({ host: '127.0.0.1', port: address.port }, () => {
        reply(0);
        if (rest.length) target.write(rest);
        client.pipe(target);
        target.pipe(client);
      });
      target.on('error', () => client.destroy());
    }
  });
});

// ------------------------------------------------------------------ control port
let bootstrap = 0;
let newnyms = 0;
let owned = false;
const control = createServer((socket: Socket) => {
  let authenticated = false;
  let buffer = '';
  socket.setEncoding('utf8');
  socket.on('error', () => undefined);
  socket.on('close', () => {
    if (owned) {
      log({ type: 'exit', reason: 'owning control connection closed' });
      process.exit(0);
    }
  });
  const write = (text: string) => socket.write(text.replace(/\n/g, '\r\n'));
  socket.on('data', (chunk: string) => {
    buffer += chunk;
    let index: number;
    while ((index = buffer.indexOf('\r\n')) >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      const [command = '', ...rest] = line.split(' ');
      const arg = rest.join(' ');
      if (command.toUpperCase() === 'AUTHENTICATE') {
        const ok = mode !== 'bad-cookie' && arg.toLowerCase() === cookie.toString('hex');
        authenticated = ok;
        write(ok ? '250 OK\n' : '515 Authentication failed: Wrong length on authentication cookie.\n');
        continue;
      }
      if (!authenticated) {
        write('514 Authentication required.\n');
        socket.end();
        continue;
      }
      switch (command.toUpperCase()) {
        case 'TAKEOWNERSHIP':
          owned = true;
          write('250 OK\n');
          break;
        case 'SETEVENTS':
        case 'RESETCONF':
          write('250 OK\n');
          break;
        case 'GETINFO': {
          const socksAddress = socks.address();
          const values: Record<string, string> = {
            version: '0.4.9.99-fake (stand-in for tests)',
            'net/listeners/socks': `"127.0.0.1:${socksAddress && typeof socksAddress !== 'string' ? socksAddress.port : 0}"`,
            'status/bootstrap-phase': `NOTICE BOOTSTRAP PROGRESS=${bootstrap} TAG=${bootstrap >= 100 ? 'done' : 'loading_descriptors'} SUMMARY="${bootstrap >= 100 ? 'Done' : 'Loading relay descriptors'}"`,
            'status/circuit-established': bootstrap >= 100 ? '1' : '0',
          };
          if (arg === 'circuit-status') {
            write(bootstrap >= 100 ? '250+circuit-status=\n1 BUILT $AAAA~relayA,$BBBB~relayB,$CCCC~relayC PURPOSE=GENERAL\n2 BUILT $DDDD~relayD,$EEEE~relayE,$FFFF~relayF PURPOSE=GENERAL\n.\n250 OK\n' : '250-circuit-status=\n250 OK\n');
          } else if (arg in values) {
            write(`250-${arg}=${values[arg]}\n250 OK\n`);
          } else {
            write(`552 Unrecognized key "${arg}"\n`);
          }
          break;
        }
        case 'SIGNAL':
          if (arg === 'NEWNYM') {
            newnyms += 1;
            log({ type: 'signal', signal: 'NEWNYM', count: newnyms });
            write('250 OK\n');
          } else if (arg === 'HALT' || arg === 'SHUTDOWN') {
            log({ type: 'signal', signal: arg });
            write('250 OK\n');
            setTimeout(() => process.exit(0), 50);
          } else {
            write('552 Unrecognized signal\n');
          }
          break;
        default:
          write(`510 Unrecognized command "${command}"\n`);
      }
    }
  });
});

socks.listen(0, '127.0.0.1', () => {
  control.listen(0, '127.0.0.1', () => {
    const address = control.address();
    if (mode === 'no-port' || !address || typeof address === 'string') return;
    writeFileSync(config.get('ControlPortWriteToFile')!, `PORT=127.0.0.1:${address.port}\n`);
    log({ type: 'listening', control: address.port });
  });
});

// Bootstrap: done after about a second – or never ("stall").
const timer = setInterval(() => {
  if (mode === 'stall') {
    bootstrap = 10;
    return;
  }
  bootstrap = Math.min(100, bootstrap + 25);
  if (bootstrap >= 100) clearInterval(timer);
}, 250);
