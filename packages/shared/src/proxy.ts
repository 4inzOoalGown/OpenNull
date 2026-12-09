/**
 * Proxy for web pages (Settings.proxy): validation of what the user typed and the rules handed to
 * Chromium. Pure functions, shared by the settings page and the main process.
 */

export const PROXY_TYPES = ['socks5', 'http', 'https'] as const;
export type ProxyType = (typeof PROXY_TYPES)[number];

export interface ProxySettings {
  enabled: boolean;
  type: ProxyType;
  host: string;
  port: number;
  exceptions: string[];
}

const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const HOSTNAME = new RegExp(`^(?=.{1,253}$)${LABEL}(?:\\.${LABEL})*$`);
const DOTTED_NUMBERS = /^\d+(?:\.\d+)*$/;

function isIPv4(value: string): boolean {
  const parts = value.split('.');
  return parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255 && (p === '0' || !p.startsWith('0')));
}

function isIPv6(value: string): boolean {
  if (value.length > 45 || !/^[0-9a-f:.]+$/.test(value) || !value.includes(':') || value.includes(':::')) return false;
  // A single colon at either end is not an abbreviation.
  if ((value.startsWith(':') && !value.startsWith('::')) || (value.endsWith(':') && !value.endsWith('::'))) return false;
  const doubles = value.split('::').length - 1;
  if (doubles > 1) return false;
  const groups = value.split(':').filter((g) => g !== '');
  const tail = groups[groups.length - 1] ?? '';
  const v4Tail = tail.includes('.');
  if (v4Tail && !isIPv4(tail)) return false;
  const hexGroups = v4Tail ? groups.slice(0, -1) : groups;
  if (!hexGroups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return false;
  const count = hexGroups.length + (v4Tail ? 2 : 0);
  return doubles === 1 ? count < 8 : count === 8;
}

export function isIpAddress(value: string): boolean {
  return isIPv4(value) || isIPv6(value);
}

/** Lower case, IPv6 without brackets; '' when it is not a host name or IP address. */
export function normalizeProxyHost(value: string): string {
  let host = value.trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (isIpAddress(host)) return host;
  // Numbers only (e.g. "300.1.1.1") is neither a valid address nor a host name.
  if (DOTTED_NUMBERS.test(host)) return '';
  return HOSTNAME.test(host) ? host : '';
}

export function isValidProxyHost(value: string): boolean {
  return normalizeProxyHost(value) !== '';
}

/**
 * One exception as typed: "example.com", "*.example.com", ".example.com", "https://example.com/path"
 * or an IP address. Returns the bare host (which also covers its subdomains), or null.
 */
export function normalizeProxyException(value: string): string | null {
  let entry = value.trim().toLowerCase();
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//.exec(entry);
  if (scheme) entry = entry.slice(scheme[0].length);
  entry = entry.replace(/[/?#].*$/, '');
  if (entry.startsWith('*.')) entry = entry.slice(2);
  else if (entry.startsWith('.')) entry = entry.slice(1);
  // A port belongs to a host name or IPv4 address, not to an exception.
  if (!entry.startsWith('[') && entry.split(':').length === 2) entry = entry.split(':')[0]!;
  const host = normalizeProxyHost(entry);
  return host || null;
}

export function normalizeProxyExceptions(values: readonly unknown[], max = 200): string[] {
  const out = new Set<string>();
  for (const value of values.slice(0, max * 2)) {
    if (typeof value !== 'string' || value.length > 300) continue;
    const host = normalizeProxyException(value);
    if (host) out.add(host);
    if (out.size >= max) break;
  }
  return [...out];
}

/** Splits text separated by commas, semicolons, spaces or line breaks into exceptions. */
export function parseProxyExceptions(text: string): string[] {
  return normalizeProxyExceptions(text.split(/[\s,;]+/).filter(Boolean));
}

/**
 * What a user pastes from a VPN provider: "socks5://10.64.0.1:1080", "http://proxy.example:8080",
 * "proxy.example:3128" or just a host. Unknown schemes are refused (null).
 */
export function parseProxyAddress(text: string): { type?: ProxyType; host: string; port?: number } | null {
  let rest = text.trim();
  let type: ProxyType | undefined;
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(rest);
  if (scheme) {
    const name = scheme[1]!.toLowerCase();
    const mapped = name === 'socks' || name === 'socks5h' ? 'socks5' : name;
    if (!(PROXY_TYPES as readonly string[]).includes(mapped)) return null;
    type = mapped as ProxyType;
    rest = rest.slice(scheme[0].length);
  }
  rest = rest.replace(/\/.*$/, '');
  // Credentials in the address are not taken over: Chromium asks for them when the proxy wants them.
  if (rest.includes('@')) return null;
  let hostPart = rest;
  let port: number | undefined;
  const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(rest);
  if (bracketed) {
    hostPart = bracketed[1]!;
    if (bracketed[2]) port = Number(bracketed[2]);
  } else if (rest.split(':').length === 2) {
    const [h, p] = rest.split(':');
    hostPart = h!;
    if (!/^\d{1,5}$/.test(p!)) return null;
    port = Number(p);
  }
  if (port !== undefined && (port < 1 || port > 65535)) return null;
  const host = normalizeProxyHost(hostPart);
  if (!host) return null;
  return { ...(type ? { type } : {}), host, ...(port !== undefined ? { port } : {}) };
}

/** "socks5://host:1080" as Chromium and the user see it. */
export function proxyServerLabel(proxy: Pick<ProxySettings, 'type' | 'host' | 'port'>): string {
  const host = proxy.host.includes(':') ? `[${proxy.host}]` : proxy.host;
  return `${proxy.type}://${host}:${proxy.port}`;
}

/**
 * Chromium's proxy rules for the settings, or null for "no proxy of ours". A host in the bypass list
 * matches only itself, so every exception gets a second rule for its subdomains.
 */
export function proxyRulesFor(proxy: ProxySettings): { proxyRules: string; proxyBypassRules: string } | null {
  if (!proxy.enabled) return null;
  const host = normalizeProxyHost(proxy.host);
  if (!host || !Number.isInteger(proxy.port) || proxy.port < 1 || proxy.port > 65535 || !(PROXY_TYPES as readonly string[]).includes(proxy.type)) return null;
  const bypass = normalizeProxyExceptions(proxy.exceptions).flatMap((e) => (isIpAddress(e) ? [e.includes(':') ? `[${e}]` : e] : [e, `*.${e}`]));
  return { proxyRules: proxyServerLabel({ ...proxy, host }), proxyBypassRules: bypass.join(',') };
}

/** Is `host` covered by one of the exceptions (itself or a subdomain)? */
export function isProxyException(host: string, exceptions: readonly string[]): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  return exceptions.some((e) => h === e || (!isIpAddress(e) && h.endsWith(`.${e}`)));
}

/**
 * Chromium network errors that mean "the proxy could not be used" (net/base/net_error_list.h):
 * TUNNEL_CONNECTION_FAILED, PROXY_AUTH_UNSUPPORTED, UNEXPECTED_PROXY_AUTH, SOCKS_CONNECTION_FAILED,
 * SOCKS_CONNECTION_HOST_UNREACHABLE, PROXY_AUTH_REQUESTED, PROXY_CONNECTION_FAILED,
 * MANDATORY_PROXY_CONFIGURATION_FAILED, PROXY_CERTIFICATE_INVALID, NO_SUPPORTED_PROXIES,
 * PROXY_HTTP_1_1_REQUIRED, PROXY_UNABLE_TO_CONNECT_TO_DESTINATION.
 */
const PROXY_ERRORS = new Set([-111, -115, -323, -120, -121, -127, -130, -131, -136, -336, -366, -186]);
export function isProxyError(errorCode: number): boolean {
  return PROXY_ERRORS.has(errorCode);
}
