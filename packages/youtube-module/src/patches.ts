/**
 * YouTube compatibility module – patch registry.
 *
 * Idea (taken from how ReVanced treats the Android app, see docs/REVANCED_ANALYSIS.md):
 * do not fight advertising after it arrived – keep the player's ad logic from ever
 * being triggered. In the web player that means removing the ad placements from the
 * player configuration before the player reads it, and not letting ad requests leave.
 *
 * A patch is a small, named, individually switchable unit with its own metadata,
 * compatibility range and health check. Patches of kind "rules" are expressed as
 * filter rules for the browser's filter engine and use only scriptlets of the
 * pinned, verified scriptlet library – no new privileged code path into pages.
 * The daily-changing counter-measures stay where they are maintained: in the
 * uBlock Origin lists the browser updates anyway. The patches are the baseline
 * that works without those lists and that the browser can verify by itself.
 */

export type PatchKind = 'rules' | 'content-script' | 'diagnostic';
export type PatchTestStatus = 'regression-tested' | 'live-tested' | 'untested';

export interface YouTubePatch {
  /** Stable identifier, used in settings and reports. */
  id: string;
  title: { de: string; en: string };
  description: { de: string; en: string };
  /** Part of the player the patch touches. */
  affects: string;
  kind: PatchKind;
  /** True when the patch keeps advertising from being requested, false when it only reacts to advertising that arrived. */
  preventive: boolean;
  /** Filter rules (kind "rules"). */
  rules: readonly string[];
  /**
   * YouTube web client versions (ytcfg INNERTUBE_CLIENT_VERSION, "2.YYYYMMDD.xx.xx") the patch was verified with.
   * Outside the range the patch still runs but is reported as "unverified version"; `max` set means it must not run beyond.
   */
  clientVersions: { verifiedFrom: string; verifiedTo: string; max?: string };
  /** When the patch is applied. */
  conditions: string;
  dependsOn: readonly string[];
  security: string;
  sideEffects: string;
  testStatus: PatchTestStatus;
  defaultEnabled: boolean;
  /** Check ids from health.ts that prove the patch works on a real page. */
  healthChecks: readonly string[];
}

const HOSTS = 'www.youtube.com,m.youtube.com,music.youtube.com,www.youtube-nocookie.com';
const VERIFIED = { verifiedFrom: '2.20261201.00.00', verifiedTo: '2.20261208.00.00' } as const;

export const YOUTUBE_PATCHES: readonly YouTubePatch[] = [
  {
    id: 'initial-player-response',
    title: { de: 'Werbeplätze aus den Startdaten entfernen', en: 'Remove ad placements from the initial data' },
    description: {
      de: 'Die Seite liefert die Player-Konfiguration als «ytInitialPlayerResponse» mit. Die Einträge adPlacements, playerAds und adSlots werden entfernt, bevor der Player sie liest.',
      en: 'The page ships the player configuration as "ytInitialPlayerResponse". The entries adPlacements, playerAds and adSlots are removed before the player reads them.',
    },
    affects: 'Player configuration embedded in the watch page (ytInitialPlayerResponse)',
    kind: 'rules',
    preventive: true,
    rules: [
      `${HOSTS}##+js(set-constant, ytInitialPlayerResponse.adPlacements, undefined)`,
      `${HOSTS}##+js(set-constant, ytInitialPlayerResponse.playerAds, undefined)`,
      `${HOSTS}##+js(set-constant, ytInitialPlayerResponse.adSlots, undefined)`,
      `${HOSTS}##+js(set-constant, playerResponse.adPlacements, undefined)`,
    ],
    clientVersions: VERIFIED,
    conditions: 'Top-level YouTube documents, at document start.',
    dependsOn: [],
    security: 'Uses the "set-constant" scriptlet of the verified library; no access to browser internals.',
    sideEffects: 'None observed. Without ad placements the player shows no ad markers on the progress bar.',
    testStatus: 'live-tested',
    defaultEnabled: true,
    healthChecks: ['initial-ad-keys-absent'],
  },
  {
    id: 'player-api-response',
    title: { de: 'Werbeplätze aus nachgeladenen Player-Daten entfernen', en: 'Remove ad placements from player data loaded later' },
    description: {
      de: 'Beim Wechsel zu einem anderen Video ohne Neuladen holt die Seite neue Player-Daten (/youtubei/v1/player, /get_watch, Playlists). Auch dort werden die Werbeeinträge entfernt.',
      en: 'When moving to another video without a reload the page fetches new player data (/youtubei/v1/player, /get_watch, playlists). The ad entries are removed there as well.',
    },
    affects: 'Player API responses (fetch / XMLHttpRequest)',
    kind: 'rules',
    preventive: true,
    rules: [
      `${HOSTS}##+js(json-prune-fetch-response, adPlacements adSlots playerAds playerResponse.adPlacements playerResponse.adSlots playerResponse.playerAds [].playerResponse.adPlacements [].playerResponse.adSlots [].playerResponse.playerAds, , propsToMatch, /\\/player(\\?|$)|\\/get_watch\\?|playlist\\?/)`,
      `${HOSTS}##+js(json-prune-xhr-response, adPlacements adSlots playerAds playerResponse.adPlacements playerResponse.adSlots playerResponse.playerAds [].playerResponse.adPlacements [].playerResponse.adSlots [].playerResponse.playerAds, , propsToMatch, /\\/player(?:\\?.+)?$|\\/get_watch\\?|playlist\\?/)`,
    ],
    clientVersions: VERIFIED,
    conditions: 'Top-level YouTube documents, at document start.',
    dependsOn: ['initial-player-response'],
    security: 'Uses the "json-prune-…-response" scriptlets of the verified library; the page\'s own fetch and XMLHttpRequest are wrapped inside the page only.',
    sideEffects: 'A page can notice that fetch/XMLHttpRequest are wrapped. YouTube is known to look for this; the counter-measures against that detection come from the uBlock Origin quick-fix list.',
    testStatus: 'live-tested',
    defaultEnabled: true,
    healthChecks: ['player-ad-keys-absent'],
  },
  {
    id: 'shorts-feed',
    title: { de: 'Werbe-Shorts aus dem Shorts-Feed entfernen', en: 'Remove ad Shorts from the Shorts feed' },
    description: {
      de: 'Im Shorts-Feed sind Werbeclips als normale Einträge mit einer Werbekennung enthalten. Diese Einträge werden aus der Antwort entfernt.',
      en: 'In the Shorts feed ad clips are ordinary entries carrying an ad marker. Those entries are removed from the response.',
    },
    affects: 'Shorts sequence responses (reelWatchSequenceResponse)',
    kind: 'rules',
    preventive: true,
    rules: [
      `${HOSTS}##+js(json-prune-fetch-response, reelWatchSequenceResponse.entries.[-].command.reelWatchEndpoint.adClientParams.isAd entries.[-].command.reelWatchEndpoint.adClientParams.isAd, , propsToMatch, url:/reel_watch_sequence\\?/)`,
      `${HOSTS}##+js(json-prune, entries.[-].command.reelWatchEndpoint.adClientParams.isAd)`,
    ],
    clientVersions: VERIFIED,
    conditions: 'Top-level YouTube documents, at document start.',
    dependsOn: [],
    security: 'Uses "json-prune" scriptlets of the verified library.',
    sideEffects: 'None observed.',
    testStatus: 'live-tested',
    defaultEnabled: true,
    healthChecks: [],
  },
  {
    id: 'ad-requests',
    title: { de: 'Werbeanfragen nicht absenden', en: 'Do not send ad requests' },
    description: {
      de: 'Anfragen an die Werbe-Endpunkte von YouTube und Google sowie Videodaten-Anfragen, die nur Werbung verwendet (GET mit Ablaufdatum in ferner Zukunft), werden blockiert, bevor Daten fliessen.',
      en: 'Requests to the ad endpoints of YouTube and Google, and video data requests only advertising uses (GET with an expiry far in the future), are blocked before any data flows.',
    },
    affects: 'Network requests of the watch page',
    kind: 'rules',
    preventive: true,
    rules: [
      '||youtube.com/pagead/',
      '||youtube.com/api/stats/ads?',
      '||youtube.com/youtubei/v1/player/ad_break',
      '||youtube.com/get_midroll_',
      '||googleads.g.doubleclick.net^$domain=youtube.com|youtube-nocookie.com',
      // Content expires within hours. A GET for video data whose expiry is not a plausible near date
      // (ten digits starting with 17, 18 or 19 – the years 2023 to 2033 in epoch seconds) is not content;
      // observed values lie more than a century ahead.
      '/\\.googlevideo\\.com\\/videoplayback\\?expire=(?!1[789]\\d{8}&)\\d+&/$xhr,3p,method=get,domain=www.youtube.com|m.youtube.com|music.youtube.com',
    ],
    clientVersions: VERIFIED,
    conditions: 'All requests made by YouTube pages.',
    dependsOn: [],
    security: 'Plain network rules evaluated in the browser process.',
    sideEffects: 'Ad statistics are not reported to YouTube. The watch history is unaffected (it uses other endpoints).',
    testStatus: 'regression-tested',
    defaultEnabled: true,
    healthChecks: [],
  },
  {
    id: 'fallback-skip',
    title: { de: 'Notfall: durchgerutschte Werbung überspringen', en: 'Last resort: skip an ad that got through' },
    description: {
      de: 'Falls trotz allem ein Werbeclip im Player landet, wird er stummgeschaltet und übersprungen. Das ist keine vorbeugende Blockierung – die Werbung wurde dann bereits angefordert. Jeder solche Fall wird in der Diagnose gezählt.',
      en: 'If an ad clip reaches the player after all, it is muted and skipped. This is not preventive blocking – the ad was requested by then. Every such case is counted in the diagnostics.',
    },
    affects: 'Player element (class "ad-showing"), skip button, video element position',
    kind: 'content-script',
    preventive: false,
    rules: [],
    clientVersions: VERIFIED,
    conditions: 'Only while the player marks an ad as showing; at most three attempts per ad clip.',
    dependsOn: [],
    security: 'Runs in the isolated content script; clicks only the player\'s own skip button or moves the ad clip to its end. Playback rate and timers are never changed.',
    sideEffects: 'YouTube receives no "ad watched" signal for a skipped clip; nothing is reported that did not happen.',
    testStatus: 'regression-tested',
    defaultEnabled: true,
    healthChecks: ['no-ad-reached-player'],
  },
  {
    id: 'playback-watch',
    title: { de: 'Wiedergabe beobachten (Warnungen, Sperren, Hänger)', en: 'Watch playback (warnings, locks, stalls)' },
    description: {
      de: 'Erkennt Adblocker-Hinweise, Player-Fehler und Wiedergabe, die nicht in Gang kommt. Es wird nichts ausgeblendet – ein Hinweis, der erscheint, bleibt sichtbar und wird gemeldet, damit die Ursache behoben werden kann.',
      en: 'Detects ad-blocker notices, player errors and playback that does not get going. Nothing is hidden – a notice that appears stays visible and is reported, so the cause can be fixed.',
    },
    affects: 'Player state, enforcement dialog, error overlay',
    kind: 'diagnostic',
    preventive: false,
    rules: [],
    clientVersions: VERIFIED,
    conditions: 'Watch pages; costs one check per player state change.',
    dependsOn: [],
    security: 'Read-only observation in the isolated content script.',
    sideEffects: 'None.',
    testStatus: 'regression-tested',
    defaultEnabled: true,
    healthChecks: ['no-enforcement-message', 'no-player-error', 'playback-started'],
  },
];

/** Identifier of the built-in list the rule patches are compiled as. */
export const YOUTUBE_MODULE_LIST_ID = '_youtube-module';
/** Version of the patch set; part of what identifies a compiled engine. */
export const YOUTUBE_MODULE_VERSION = '1';

export interface YouTubeModuleSettings {
  enabled: boolean;
  disabledPatches: readonly string[];
}

export function patchById(id: string): YouTubePatch | undefined {
  return YOUTUBE_PATCHES.find((p) => p.id === id);
}

/** A patch is active when the module is on, it is not switched off, not suspended, and everything it depends on is active. */
export function activePatches(settings: YouTubeModuleSettings, suspended: ReadonlySet<string> = new Set()): YouTubePatch[] {
  if (!settings.enabled) return [];
  const off = new Set([...settings.disabledPatches, ...suspended]);
  const active = new Map<string, YouTubePatch>();
  // Registry order guarantees that dependencies come first.
  for (const patch of YOUTUBE_PATCHES) {
    if (off.has(patch.id)) continue;
    if (patch.dependsOn.every((id) => active.has(id))) active.set(patch.id, patch);
  }
  return [...active.values()];
}

/** The module's own part of the page script runs on these hosts (top frame only). */
export function isYouTubeHost(host: string, additional: readonly string[] = []): boolean {
  const h = host.toLowerCase();
  return h === 'youtube.com' || h === 'www.youtube.com' || h === 'm.youtube.com' || h === 'music.youtube.com' || additional.includes(h);
}

/**
 * Filter list text for the active rule patches (empty string when there is none).
 * `rewrite` exists for the end-to-end tests, which serve a stand-in page under a local name.
 */
export function moduleRules(settings: YouTubeModuleSettings, suspended: ReadonlySet<string> = new Set(), rewrite?: (rule: string) => string): string {
  const lines: string[] = [];
  for (const patch of activePatches(settings, suspended)) {
    if (patch.kind !== 'rules') continue;
    lines.push(`! patch ${patch.id}`);
    for (const rule of patch.rules) lines.push(rewrite ? rewrite(rule) : rule);
  }
  return lines.length ? [`! Title: YouTube compatibility module ${YOUTUBE_MODULE_VERSION}`, ...lines].join('\n') : '';
}

export type PatchCompatibility = 'verified' | 'unverified-version' | 'unknown-version' | 'incompatible';

/** Client versions are "2.YYYYMMDD.xx.xx" and compare as text within the same major scheme. */
export function patchCompatibility(patch: YouTubePatch, clientVersion: string | null): PatchCompatibility {
  if (!clientVersion || !/^\d+\.\d{8}\.\d+\.\d+$/.test(clientVersion)) return 'unknown-version';
  const { verifiedFrom, verifiedTo, max } = patch.clientVersions;
  if (max !== undefined && clientVersion > max) return 'incompatible';
  return clientVersion >= verifiedFrom && clientVersion <= verifiedTo ? 'verified' : 'unverified-version';
}
