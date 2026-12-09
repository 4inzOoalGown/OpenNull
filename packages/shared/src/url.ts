import { BRANDING } from './branding.js';
import { isOnionHost } from './onion.js';

export function safeParseUrl(input: string): URL | null {
  try {
    return new URL(input);
  } catch {
    return null;
  }
}

export function hostnameOf(url: string): string {
  return safeParseUrl(url)?.hostname ?? '';
}

export function isInternalUrl(url: string): boolean {
  return url.startsWith(`${BRANDING.internalScheme}://`);
}

export function isHttpUrl(url: string): boolean {
  return url.startsWith('http://') || url.startsWith('https://');
}

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** Hosts for which plain HTTP is expected and HTTPS upgrades make no sense. */
export function isLocalOrPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (host.includes(':')) return host === '::1' || /^(fe80|f[cd])/.test(host);
  const m = IPV4.exec(host);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254);
  }
  // Single-label hosts (intranet names) have no public certificate.
  return !host.includes('.');
}

const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;
const HOST_PORT_RE = /^[a-z0-9.-]+:\d{1,5}(\/|$)/i;
const DOMAIN_LIKE = /^([a-z0-9¡-￿-]+\.)+[a-z¡-￿]{2,}$/i;

export interface ResolvedInput {
  kind: 'url' | 'search';
  url: string;
  /** True when the scheme was added by us (candidate for HTTPS-first fallback). */
  schemeAdded: boolean;
}

/**
 * Turns address-bar input into a navigable URL or a search URL.
 * `searchTemplate` must contain `%s`.
 */
export function resolveAddressInput(rawInput: string, searchTemplate: string): ResolvedInput {
  const input = rawInput.trim();
  const search = (): ResolvedInput => ({
    kind: 'search',
    url: searchTemplate.replace('%s', encodeURIComponent(input)),
    schemeAdded: false,
  });
  if (input === '') return { kind: 'url', url: 'about:blank', schemeAdded: false };
  if (/\s/.test(input)) return search();

  if (SCHEME_RE.test(input) && !HOST_PORT_RE.test(input)) {
    const parsed = safeParseUrl(input);
    if (!parsed) return search();
    const allowed = ['http:', 'https:', 'file:', 'about:', `${BRANDING.internalScheme}:`];
    if (!allowed.includes(parsed.protocol)) return search();
    return { kind: 'url', url: parsed.href, schemeAdded: false };
  }

  const hostPart = input.split(/[/?#]/)[0]!.replace(/:\d{1,5}$/, '');
  const looksLikeHost =
    DOMAIN_LIKE.test(hostPart) || IPV4.test(hostPart) || hostPart === 'localhost' || hostPart.endsWith('.localhost') || /^\[[0-9a-f:]+\]$/i.test(hostPart);
  if (!looksLikeHost) return search();

  // Onion services are encrypted end to end by Tor; most of them only answer plain http://.
  const scheme = isLocalOrPrivateHost(hostPart) || isOnionHost(hostPart) ? 'http' : 'https';
  const parsed = safeParseUrl(`${scheme}://${input}`);
  if (!parsed) return search();
  return { kind: 'url', url: parsed.href, schemeAdded: true };
}

/** Text shown in the address bar for a URL. */
export function displayUrl(url: string): string {
  if (url === 'about:blank' || url === `${BRANDING.internalScheme}://newtab/`) return '';
  return url;
}

/** URLs that may be written to / restored from the saved session. */
export function isAllowedSessionUrl(url: string): boolean {
  return isHttpUrl(url) || (isInternalUrl(url) && !url.startsWith(`${BRANDING.internalScheme}://interstitial`)) || url.startsWith('file://');
}
