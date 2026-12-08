import { protocol, type Session } from 'electron';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { BRANDING, CHROME_HOST, INTERNAL_PAGES } from '@browser/shared';
import { PATHS } from './paths.js';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
};

/** Internal pages may only run bundled scripts and can never talk to the network. */
export const INTERNAL_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join('; ');

const SECURITY_HEADERS = {
  'Content-Security-Policy': INTERNAL_CSP,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cache-Control': 'no-store',
};

/** Must run before app `ready`. */
export function registerInternalScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: BRANDING.internalScheme, privileges: { standard: true, secure: true, supportFetchAPI: false, corsEnabled: false, stream: false } },
  ]);
}

const VALID_HOSTS = new Set<string>([CHROME_HOST, ...INTERNAL_PAGES]);

/**
 * Serves the bundled UI on the internal scheme. Registered only on the
 * dedicated internal session – web sessions cannot resolve internal URLs at all.
 */
export function installInternalProtocol(session: Session): void {
  const root = resolve(PATHS.rendererDir);
  session.protocol.handle(BRANDING.internalScheme, async (request) => {
    try {
      const url = new URL(request.url);
      if (request.method !== 'GET' || !VALID_HOSTS.has(url.hostname)) return new Response('Not found', { status: 404, headers: SECURITY_HEADERS });
      let relative = decodeURIComponent(url.pathname);
      if (relative === '/' || relative === '') relative = url.hostname === CHROME_HOST ? '/chrome.html' : '/page.html';
      const file = resolve(join(root, relative));
      if (!file.startsWith(root + sep)) return new Response('Forbidden', { status: 403, headers: SECURITY_HEADERS });
      const extension = extname(file).toLowerCase();
      const type = Object.hasOwn(MIME, extension) ? MIME[extension] : undefined;
      if (!type) return new Response('Not found', { status: 404, headers: SECURITY_HEADERS });
      const data = await readFile(file);
      return new Response(new Uint8Array(data), { status: 200, headers: { ...SECURITY_HEADERS, 'Content-Type': type } });
    } catch {
      return new Response('Not found', { status: 404, headers: SECURITY_HEADERS });
    }
  });
}
