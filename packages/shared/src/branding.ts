/**
 * Central, swappable branding. Nothing else in the code base may hard-code the
 * product name, the internal URL scheme or the application id.
 */
export const BRANDING = {
  productName: 'OpenNull',
  /** Scheme for internal pages, e.g. opennull://settings */
  internalScheme: 'opennull',
  appId: 'org.opennull.browser',
  repositoryUrl: 'https://github.com/4inzOoalGown/OpenNull',
  // The list, not /releases/latest: "latest" ignores pre-releases, and this project publishes pre-releases.
  releasesApiUrl: 'https://api.github.com/repos/4inzOoalGown/OpenNull/releases?per_page=30',
} as const;

export const INTERNAL_PAGES = [
  'newtab',
  'settings',
  'protection',
  'history',
  'bookmarks',
  'downloads',
  'tasks',
  'about',
  'onion',
  'interstitial',
] as const;
export type InternalPage = (typeof INTERNAL_PAGES)[number];

/** Host of the trusted browser chrome (tab strip, toolbar). Never loaded in a tab. */
export const CHROME_HOST = 'chrome';

export function internalUrl(page: InternalPage, params?: Record<string, string>): string {
  const base = `${BRANDING.internalScheme}://${page}/`;
  if (!params) return base;
  return `${base}?${new URLSearchParams(params).toString()}`;
}
