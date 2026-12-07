import { getDomain } from 'tldts';

const cache = new Map<string, string>();

/** Registrable domain (eTLD+1) of a hostname, cached. Falls back to the hostname itself (IPs, localhost). */
export function registrableDomain(hostname: string): string {
  let d = cache.get(hostname);
  if (d === undefined) {
    d = getDomain(hostname, { allowPrivateDomains: false }) ?? hostname;
    if (cache.size > 5000) cache.clear();
    cache.set(hostname, d);
  }
  return d;
}

export function isThirdParty(requestHost: string, pageHost: string): boolean {
  if (!requestHost || !pageHost) return false;
  if (requestHost === pageHost) return false;
  return registrableDomain(requestHost) !== registrableDomain(pageHost);
}
