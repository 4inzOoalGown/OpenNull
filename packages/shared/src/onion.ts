/**
 * OpenNull Onion: browsing over the Tor network in separate windows.
 *
 * Every window belongs to exactly one browsing scope. State that lives only in memory (permission
 * decisions, warning-page overrides, certificates, icons, downloads) is kept per scope, so the
 * scopes never see each other's data.
 */
export type BrowsingScope = 'normal' | 'private' | 'onion';
export const BROWSING_SCOPES: readonly BrowsingScope[] = ['normal', 'private', 'onion'];

/** Host names in the .onion special-use domain (RFC 7686). They are only reachable through Tor. */
export function isOnionHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return host === 'onion' || host.endsWith('.onion');
}

/** A version 3 onion service address: 56 base32 characters (optionally with sub-domains). */
export function isValidOnionV3(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return /^(?:[a-z0-9-]+\.)*[a-z2-7]{56}\.onion$/.test(host);
}

/**
 * Connection life cycle as reported by the Tor process – never assumed.
 *  - off:        no Tor process
 *  - starting:   process started, bootstrapping (progress in percent)
 *  - connected:  Tor reports bootstrap 100 % and an established circuit
 *  - stopping:   shutting down
 *  - failed:     start failed, Tor exited or the control connection broke; see error
 */
export type OnionPhase = 'off' | 'starting' | 'connected' | 'stopping' | 'failed';

export interface OnionStatus {
  phase: OnionPhase;
  /** Bootstrap progress 0–100 as reported by Tor. */
  progress: number;
  /** Tor's own description of the current bootstrap step. */
  summary: string;
  error: string | null;
  /** Whether a Tor program is available to this installation. */
  available: boolean;
  /** Tor's version string, once connected to its control port. */
  torVersion: string | null;
  /** Local SOCKS port the Onion windows use (loopback only). */
  socksPort: number | null;
  /** Circuits Tor reports as BUILT. */
  builtCircuits: number;
  /** Open Onion windows. */
  windows: number;
  /** Time of the last "new identity" / "new circuit" signal accepted by Tor. */
  lastNewnym: number | null;
  /** Last warnings and errors from Tor's log (at most 30 lines). */
  log: string[];
}

/** Result of the explicit connection check against check.torproject.org. Nothing is concluded without it. */
export interface OnionCheckResult {
  time: number;
  /** null: the check itself failed (no answer, unexpected answer). */
  isTor: boolean | null;
  /** Exit address as seen by the check service. */
  ip: string | null;
  error: string | null;
}

export const OFF_STATUS: OnionStatus = {
  phase: 'off', progress: 0, summary: '', error: null, available: false, torVersion: null, socksPort: null, builtCircuits: 0, windows: 0, lastNewnym: null, log: [],
};
