import { BRANDING, isLocalOrPrivateHost, isOnionHost, safeParseUrl } from '@browser/shared';

export type NavigationVerdict = 'allow' | 'block';

const WEB_SCHEMES = new Set(['http:', 'https:']);

/**
 * Decides whether *web content* may navigate a frame to `targetUrl`.
 * Browser-initiated navigations (address bar, bookmarks) use `isAllowedBrowserInitiated`.
 *
 * Web pages may never reach internal pages, local files or unknown protocol handlers.
 */
export function checkContentNavigation(targetUrl: string, isMainFrame: boolean): NavigationVerdict {
  const url = safeParseUrl(targetUrl);
  if (!url) return 'block';
  if (WEB_SCHEMES.has(url.protocol)) return 'allow';
  if (url.protocol === 'about:') return targetUrl === 'about:blank' || targetUrl === 'about:srcdoc' ? 'allow' : 'block';
  // blob: and data: are fine inside sub-frames; top-level data: navigation is a classic phishing vector.
  if (url.protocol === 'blob:') return 'allow';
  if (url.protocol === 'data:') return isMainFrame ? 'block' : 'allow';
  return 'block';
}

/**
 * Addresses a page may hand to "save image as": web resources, blobs and inline images. Anything else
 * (file:, internal pages, other schemes) is never downloaded on a page's behalf.
 */
export function isSavableResourceUrl(targetUrl: string): boolean {
  const url = safeParseUrl(targetUrl);
  if (!url) return false;
  if (WEB_SCHEMES.has(url.protocol) || url.protocol === 'blob:') return true;
  return url.protocol === 'data:' && /^data:image\//i.test(targetUrl);
}

export function isAllowedBrowserInitiated(targetUrl: string): boolean {
  const url = safeParseUrl(targetUrl);
  if (!url) return false;
  if (WEB_SCHEMES.has(url.protocol) || url.protocol === 'file:') return true;
  if (url.protocol === `${BRANDING.internalScheme}:`) return true;
  return targetUrl === 'about:blank';
}

/** HTTPS-first: should this plain-HTTP top-level navigation be upgraded? */
export function shouldUpgradeToHttps(targetUrl: string, allowedHttpHosts: ReadonlySet<string>): string | null {
  const url = safeParseUrl(targetUrl);
  if (!url || url.protocol !== 'http:') return null;
  if (isLocalOrPrivateHost(url.hostname) || isOnionHost(url.hostname) || allowedHttpHosts.has(url.hostname)) return null;
  url.protocol = 'https:';
  if (url.port === '80') url.port = '';
  return url.href;
}

/** Net error codes after which falling back to HTTP (with a warning) is reasonable. Certificate errors are never bypassed. */
const HTTPS_FALLBACK_ERRORS = new Set([-7, -100, -101, -102, -104, -107, -109, -113, -118]);
export function isHttpsFallbackError(errorCode: number): boolean {
  return HTTPS_FALLBACK_ERRORS.has(errorCode);
}
export function isCertificateError(errorCode: number): boolean {
  return errorCode <= -200 && errorCode >= -220;
}
