/**
 * Removal of well-known tracking parameters from navigation URLs.
 *
 * Deliberately conservative: only parameters whose sole purpose is click or
 * campaign attribution are listed, and URLs that look like sign-in, OAuth,
 * payment or signed requests are never modified.
 */
const EXACT = new Set([
  'fbclid', 'gclid', 'gclsrc', 'dclid', 'gbraid', 'wbraid', 'msclkid', 'yclid', 'twclid', 'ttclid', 'li_fat_id', 'igshid', 'igsh',
  'mc_eid', 'mc_cid', '_hsenc', '_hsmi', '__hssc', '__hstc', '__hsfp', 'hsctatracking', 'mkt_tok', 'oly_anon_id', 'oly_enc_id',
  'vero_id', 'vero_conv', 's_cid', 'srsltid', 'wickedid', 'rb_clickid', 'irclickid', 'ml_subscriber', 'ml_subscriber_hash',
  '_openstat', 'ysclid', 'epik', 'si_', 'cvid',
]);
const PREFIXES = ['utm_', 'pk_', 'piwik_', 'mtm_', 'hsa_', 'stm_'];

/** Parameters that indicate a signed, authenticating or transactional URL. */
const SENSITIVE_PARAMS = new Set([
  'signature', 'sig', 'x-amz-signature', 'x-amz-credential', 'x-goog-signature', 'token', 'access_token', 'id_token', 'code', 'state',
  'oauth_token', 'oauth_signature', 'saml', 'samlrequest', 'samlresponse', 'relaystate', 'redirect_uri', 'client_id', 'nonce',
  'hmac', 'se', 'sp', 'sv', 'expires', 'key-pair-id', 'policy',
]);
const SENSITIVE_PATH = /\/(oauth2?|authorize|auth|login|signin|sign-in|sso|saml|openid|checkout|payment|pay|callback)(\/|$|\?)/i;

export function isTrackingParam(name: string): boolean {
  const lower = name.toLowerCase();
  return EXACT.has(lower) || PREFIXES.some((p) => lower.startsWith(p));
}

/** Returns the cleaned URL, or null when nothing was (or should be) removed. */
export function stripTrackingParams(rawUrl: string): string | null {
  const queryStart = rawUrl.indexOf('?');
  if (queryStart === -1) return null;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (SENSITIVE_PATH.test(url.pathname)) return null;

  const names = [...url.searchParams.keys()];
  if (names.some((n) => SENSITIVE_PARAMS.has(n.toLowerCase()))) return null;
  const toRemove = names.filter(isTrackingParam);
  if (toRemove.length === 0) return null;

  // Rebuild the query by hand so untouched parameters keep their exact encoding.
  const hashStart = rawUrl.indexOf('#', queryStart);
  const query = rawUrl.slice(queryStart + 1, hashStart === -1 ? undefined : hashStart);
  const hash = hashStart === -1 ? '' : rawUrl.slice(hashStart);
  const kept = query.split('&').filter((pair) => {
    if (pair === '') return false;
    let name = pair.split('=')[0]!;
    try {
      name = decodeURIComponent(name.replace(/\+/g, ' '));
    } catch {
      /* keep undecodable names */
    }
    return !isTrackingParam(name);
  });
  const cleaned = rawUrl.slice(0, queryStart) + (kept.length ? `?${kept.join('&')}` : '') + hash;
  return cleaned === rawUrl ? null : cleaned;
}
