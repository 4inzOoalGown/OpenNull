/**
 * What the content script reports about one video on YouTube, and how that
 * report is cleaned before the browser keeps it.
 *
 * Reports stay on this computer, in memory only. They never contain cookies,
 * tokens or request headers; addresses are reduced to the video id.
 */

/** Facts read from the page right after the player data is available (always collected – cheap, no history). */
export interface PlayerProbe {
  /** ytcfg INNERTUBE_CLIENT_VERSION, e.g. "2.20261206.00.00". */
  clientVersion: string | null;
  /** Identifier of the player build taken from PLAYER_JS_URL, e.g. "4478f82b". */
  playerBuild: string | null;
  /** Ad-related keys that still carry data in ytInitialPlayerResponse. */
  initialAdKeys: string[];
  /** Ad-related keys that still carry data in the player's current response. */
  playerAdKeys: string[];
}

export interface PlaybackReport extends PlayerProbe {
  videoId: string | null;
  /** Kind of page: watch, shorts, live, embed. */
  surface: 'watch' | 'shorts' | 'live' | 'embed' | 'other';
  /** Milliseconds after navigation start. Null = did not happen. */
  playerSeenAt: number | null;
  firstPlayAt: number | null;
  firstFrameAt: number | null;
  /** Total time the player spent waiting for data before and during playback. */
  bufferingMs: number;
  /** Seconds the player marked an ad as showing, and how often the fallback skipped one. */
  adShownMs: number;
  adsSkipped: number;
  enforcementMessage: boolean;
  playerError: string | null;
  totalFrames: number;
  droppedFrames: number;
  /** Seconds of the video that actually played while the report was open. */
  playedSeconds: number;
  /** How long the page was observed. */
  observedMs: number;
}

const str = (value: unknown, max: number): string | null => (typeof value === 'string' && value.length > 0 ? value.slice(0, max) : null);
const num = (value: unknown, max: number): number => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.min(value, max) : 0);
const numOrNull = (value: unknown, max: number): number | null => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.min(Math.round(value), max) : null);
const AD_KEYS = new Set(['adPlacements', 'playerAds', 'adSlots']);
const keys = (value: unknown): string[] => (Array.isArray(value) ? value.filter((k): k is string => typeof k === 'string' && AD_KEYS.has(k)).slice(0, 3) : []);
const DAY = 86_400_000;

export function sanitizeProbe(input: unknown): PlayerProbe {
  const o = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  // Identifiers are taken whole or not at all – a longer value is not an identifier.
  const exact = (value: unknown, max: number): string | null => (typeof value === 'string' && value.length > 0 && value.length <= max ? value : null);
  const version = exact(o.clientVersion, 32);
  const build = exact(o.playerBuild, 16);
  return {
    clientVersion: version && /^[0-9.]+$/.test(version) ? version : null,
    playerBuild: build && /^[A-Za-z0-9_-]+$/.test(build) ? build : null,
    initialAdKeys: keys(o.initialAdKeys),
    playerAdKeys: keys(o.playerAdKeys),
  };
}

/** Accepts whatever a (possibly compromised) page process sends and returns only well-formed, bounded data. */
export function sanitizeReport(input: unknown): PlaybackReport {
  const o = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const videoId = str(o.videoId, 11);
  const surface = o.surface === 'watch' || o.surface === 'shorts' || o.surface === 'live' || o.surface === 'embed' ? o.surface : 'other';
  const error = str(o.playerError, 160);
  return {
    ...sanitizeProbe(o),
    videoId: videoId && /^[A-Za-z0-9_-]{11}$/.test(videoId) ? videoId : null,
    surface,
    playerSeenAt: numOrNull(o.playerSeenAt, DAY),
    firstPlayAt: numOrNull(o.firstPlayAt, DAY),
    firstFrameAt: numOrNull(o.firstFrameAt, DAY),
    bufferingMs: Math.round(num(o.bufferingMs, DAY)),
    adShownMs: Math.round(num(o.adShownMs, DAY)),
    adsSkipped: Math.round(num(o.adsSkipped, 1000)),
    enforcementMessage: o.enforcementMessage === true,
    // Text shown by the player, never an address: line breaks and anything that looks like a URL are removed.
    playerError: error ? error.replace(/\s+/g, ' ').replace(/https?:\/\/\S+/gi, '[address]') : null,
    totalFrames: Math.round(num(o.totalFrames, 1e9)),
    droppedFrames: Math.round(num(o.droppedFrames, 1e9)),
    playedSeconds: Math.round(num(o.playedSeconds, 86_400) * 10) / 10,
    observedMs: Math.round(num(o.observedMs, DAY)),
  };
}
