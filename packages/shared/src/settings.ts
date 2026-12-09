import { DEFAULT_ACCENT, isValidAccent } from './appearance.js';
import { BUILTIN_SEARCH_ENGINES, isValidSearchTemplate, type SearchEngine } from './search-engines.js';
import { PROXY_TYPES, isValidProxyHost, normalizeProxyExceptions, normalizeProxyHost, type ProxyType } from './proxy.js';

export type ProtectionLevel = 'standard' | 'strict' | 'custom';
export type ThemeMode = 'system' | 'light' | 'dark';
export type WebRtcPolicy = 'default' | 'public-only' | 'disable-non-proxied';

export const SPONSORBLOCK_CATEGORIES = ['sponsor', 'selfpromo', 'interaction', 'intro', 'outro', 'preview', 'music_offtopic', 'filler'] as const;
export type SponsorBlockCategory = (typeof SPONSORBLOCK_CATEGORIES)[number];

export interface CustomFilterList {
  id: string;
  name: string;
  url: string;
}

export interface Settings {
  general: { language: 'system' | 'de' | 'en'; restoreSession: boolean };
  appearance: {
    theme: ThemeMode;
    /** Preset name (see ACCENT_PRESETS) or '#rrggbb'. */
    accent: string;
    /** Tints tab strip and toolbar with the accent colour. */
    tintFrame: boolean;
    showBookmarksBar: boolean;
    /** Chromium's automatic dark mode for web pages; single sites can be excluded (SiteSettings.darkMode). */
    forceDarkPages: boolean;
  };
  startup: { homepage: string; newTabShowsHomepage: boolean };
  search: { defaultEngine: string; suggestions: boolean; customEngines: SearchEngine[] };
  tabs: { hibernateInactive: boolean; hibernateAfterMinutes: number; openNewTabNextToCurrent: boolean; blockAutoplay: boolean };
  downloads: { directory: string; askWhereToSave: boolean; warnExecutables: boolean };
  privacy: {
    historyEnabled: boolean;
    stripTrackingParams: boolean;
    sendGpc: boolean;
    blockThirdPartyCookies: boolean;
    webrtcPolicy: WebRtcPolicy;
    clearDataOnExit: boolean;
    /** Answer cookie consent dialogs with "reject" (DuckDuckGo autoconsent); never with "accept". */
    rejectCookieBanners: boolean;
  };
  adblock: {
    enabled: boolean;
    level: ProtectionLevel;
    cosmetic: boolean;
    scriptlets: boolean;
    autoUpdateLists: boolean;
    updateIntervalHours: number;
    enabledLists: string[];
    customLists: CustomFilterList[];
    customRules: string;
    youtubeFallback: boolean;
  };
  popups: { enabled: boolean; blockAdTargets: boolean };
  sponsorblock: { enabled: boolean; categories: SponsorBlockCategory[] };
  /** YouTube compatibility module: its patches can be switched off one by one; diagnostics are opt-in and stay local. */
  youtube: { module: boolean; disabledPatches: string[]; diagnostics: boolean };
  security: { httpsFirst: boolean; blockDangerousSites: boolean; lookalikeWarning: boolean };
  permissions: { blockNotificationRequests: boolean };
  /**
   * OpenNull Onion. javascript: run scripts on pages in Onion windows. letterboxing: round the page
   * area to steps of 200 × 100 px so the window size says less about the screen. strict: "display
   * only" – no cookies in either direction, no JavaScript and with that no web storage.
   */
  onion: { javascript: boolean; letterboxing: boolean; strict: boolean };
  /**
   * Proxy for web pages in normal and private windows: every request of a page goes to this server,
   * never directly (no fallback when it is down). Onion windows always use Tor; the browser's own
   * requests (filter lists, update check, search suggestions) do not use it. `enabled` needs a valid
   * host. `exceptions`: hosts loaded directly, each with its subdomains.
   */
  proxy: { enabled: boolean; type: ProxyType; host: string; port: number; exceptions: string[] };
  /** Hold the right mouse button and draw (see GESTURES). */
  mouse: { gestures: boolean };
  performance: { hardwareAcceleration: boolean };
  advanced: { filterLogging: boolean };
}

/** Lists enabled per protection level. Ids refer to the catalogue in @browser/filter-manager. */
export const LEVEL_LISTS: Record<Exclude<ProtectionLevel, 'custom'>, string[]> = {
  standard: ['easylist', 'easyprivacy', 'easylist-germany', 'peter-lowe', 'ublock-filters', 'ublock-privacy', 'ublock-quick-fixes', 'ublock-unbreak', 'ublock-badware', 'urlhaus', 'phishing'],
  strict: [
    'easylist', 'easyprivacy', 'easylist-germany', 'peter-lowe', 'ublock-filters', 'ublock-privacy', 'ublock-quick-fixes', 'ublock-unbreak', 'ublock-badware', 'urlhaus', 'phishing',
    'adguard-base', 'adguard-tracking', 'adguard-url-tracking', 'easylist-cookie', 'ublock-annoyances', 'adguard-annoyances',
  ],
};

export const DEFAULT_SETTINGS: Settings = {
  general: { language: 'system', restoreSession: true },
  appearance: { theme: 'system', accent: DEFAULT_ACCENT, tintFrame: false, showBookmarksBar: false, forceDarkPages: false },
  startup: { homepage: '', newTabShowsHomepage: false },
  search: { defaultEngine: 'duckduckgo', suggestions: false, customEngines: [] },
  tabs: { hibernateInactive: true, hibernateAfterMinutes: 30, openNewTabNextToCurrent: false, blockAutoplay: true },
  downloads: { directory: '', askWhereToSave: false, warnExecutables: true },
  privacy: {
    historyEnabled: true,
    stripTrackingParams: true,
    sendGpc: true,
    blockThirdPartyCookies: false,
    webrtcPolicy: 'public-only',
    clearDataOnExit: false,
    rejectCookieBanners: true,
  },
  adblock: {
    enabled: true,
    level: 'standard',
    cosmetic: true,
    scriptlets: true,
    autoUpdateLists: true,
    updateIntervalHours: 24,
    enabledLists: [...LEVEL_LISTS.standard],
    customLists: [],
    customRules: '',
    youtubeFallback: true,
  },
  popups: { enabled: true, blockAdTargets: true },
  sponsorblock: { enabled: false, categories: ['sponsor'] },
  youtube: { module: true, disabledPatches: [], diagnostics: false },
  security: { httpsFirst: true, blockDangerousSites: true, lookalikeWarning: true },
  permissions: { blockNotificationRequests: false },
  onion: { javascript: true, letterboxing: true, strict: false },
  proxy: { enabled: false, type: 'socks5', host: '', port: 1080, exceptions: [] },
  mouse: { gestures: true },
  performance: { hardwareAcceleration: true },
  advanced: { filterLogging: false },
};

type Constraint = { enum?: readonly string[]; min?: number; max?: number; maxLength?: number; valid?: (value: string) => boolean };
const CONSTRAINTS: Record<string, Constraint> = {
  'general.language': { enum: ['system', 'de', 'en'] },
  'appearance.theme': { enum: ['system', 'light', 'dark'] },
  'appearance.accent': { valid: isValidAccent, maxLength: 16 },
  'startup.homepage': { maxLength: 2048 },
  'search.defaultEngine': { maxLength: 64 },
  'tabs.hibernateAfterMinutes': { min: 1, max: 1440 },
  'downloads.directory': { maxLength: 1024 },
  'privacy.webrtcPolicy': { enum: ['default', 'public-only', 'disable-non-proxied'] },
  'adblock.level': { enum: ['standard', 'strict', 'custom'] },
  'adblock.updateIntervalHours': { min: 1, max: 720 },
  'adblock.customRules': { maxLength: 500_000 },
  'proxy.type': { enum: PROXY_TYPES },
  'proxy.host': { valid: (value) => value === '' || isValidProxyHost(value), maxLength: 253 },
  'proxy.port': { min: 1, max: 65535 },
};

function sanitizeLeaf(path: string, fallback: unknown, input: unknown): unknown {
  const c = Object.hasOwn(CONSTRAINTS, path) ? CONSTRAINTS[path] : undefined;
  if (typeof fallback === 'boolean') return typeof input === 'boolean' ? input : fallback;
  if (typeof fallback === 'number') {
    if (typeof input !== 'number' || !Number.isFinite(input)) return fallback;
    return Math.min(c?.max ?? Infinity, Math.max(c?.min ?? -Infinity, Math.round(input)));
  }
  if (typeof fallback === 'string') {
    if (typeof input !== 'string') return fallback;
    if (c?.enum && !c.enum.includes(input)) return fallback;
    if (c?.valid && !c.valid(input)) return fallback;
    if (input.length > (c?.maxLength ?? 4096)) return fallback;
    return input;
  }
  return fallback;
}

function sanitizeEngines(input: unknown): SearchEngine[] {
  if (!Array.isArray(input)) return [];
  const out: SearchEngine[] = [];
  for (const item of input.slice(0, 50)) {
    if (typeof item !== 'object' || item === null) continue;
    const { id, name, url, suggestUrl } = item as Record<string, unknown>;
    if (typeof id !== 'string' || !/^[a-z0-9-]{1,64}$/.test(id)) continue;
    if (BUILTIN_SEARCH_ENGINES.some((e) => e.id === id)) continue;
    if (typeof name !== 'string' || name.length === 0 || name.length > 100) continue;
    if (typeof url !== 'string' || url.length > 2048 || !isValidSearchTemplate(url)) continue;
    const engine: SearchEngine = { id, name, url };
    if (typeof suggestUrl === 'string' && suggestUrl.length <= 2048 && isValidSearchTemplate(suggestUrl)) engine.suggestUrl = suggestUrl;
    out.push(engine);
  }
  return out;
}

function sanitizeCustomLists(input: unknown): CustomFilterList[] {
  if (!Array.isArray(input)) return [];
  const out: CustomFilterList[] = [];
  for (const item of input.slice(0, 100)) {
    if (typeof item !== 'object' || item === null) continue;
    const { id, name, url } = item as Record<string, unknown>;
    if (typeof id !== 'string' || !/^custom-[a-z0-9]{1,32}$/.test(id)) continue;
    if (typeof name !== 'string' || name.length === 0 || name.length > 200) continue;
    if (typeof url !== 'string' || url.length > 2048 || !/^https:\/\//.test(url)) continue;
    try {
      new URL(url);
    } catch {
      continue;
    }
    out.push({ id, name, url });
  }
  return out;
}

function sanitizeStringList(input: unknown, allowed?: readonly string[], max = 200): string[] | null {
  if (!Array.isArray(input)) return null;
  const out = new Set<string>();
  for (const item of input.slice(0, max)) {
    if (typeof item !== 'string' || item.length > 100) continue;
    if (allowed && !allowed.includes(item)) continue;
    out.add(item);
  }
  return [...out];
}

/**
 * Builds a complete, valid settings object from untrusted input (database,
 * import file, IPC). Unknown keys are dropped, invalid values fall back to the
 * secure default.
 */
export function sanitizeSettings(input: unknown): Settings {
  const source = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const result = structuredClone(DEFAULT_SETTINGS) as unknown as Record<string, Record<string, unknown>>;
  for (const section of Object.keys(result)) {
    const sectionInput = (typeof source[section] === 'object' && source[section] !== null ? source[section] : {}) as Record<string, unknown>;
    for (const key of Object.keys(result[section]!)) {
      const path = `${section}.${key}`;
      const fallback = result[section]![key];
      const value = sectionInput[key];
      if (path === 'search.customEngines') result[section]![key] = sanitizeEngines(value);
      else if (path === 'adblock.customLists') result[section]![key] = sanitizeCustomLists(value);
      else if (path === 'adblock.enabledLists') result[section]![key] = sanitizeStringList(value) ?? fallback;
      else if (path === 'sponsorblock.categories') result[section]![key] = sanitizeStringList(value, SPONSORBLOCK_CATEGORIES) ?? fallback;
      else if (path === 'youtube.disabledPatches') result[section]![key] = (sanitizeStringList(value, undefined, 50) ?? []).filter((id) => /^[a-z][a-z-]{1,40}$/.test(id)).sort();
      else if (path === 'proxy.exceptions') result[section]![key] = normalizeProxyExceptions(Array.isArray(value) ? value : []);
      else result[section]![key] = sanitizeLeaf(path, fallback, value);
    }
  }
  const settings = result as unknown as Settings;
  settings.proxy.host = normalizeProxyHost(settings.proxy.host);
  // Switched on without a server would mean "no proxy" – the opposite of what was asked for.
  if (!settings.proxy.host) settings.proxy.enabled = false;
  const engines = [...BUILTIN_SEARCH_ENGINES, ...settings.search.customEngines];
  if (!engines.some((e) => e.id === settings.search.defaultEngine)) settings.search.defaultEngine = DEFAULT_SETTINGS.search.defaultEngine;
  return settings;
}

export type SettingsPatch = { [S in keyof Settings]?: Partial<Settings[S]> };

export function applySettingsPatch(current: Settings, patch: unknown): Settings {
  const merged = structuredClone(current) as unknown as Record<string, Record<string, unknown>>;
  if (typeof patch === 'object' && patch !== null) {
    for (const [section, values] of Object.entries(patch as Record<string, unknown>)) {
      // Own properties only: "constructor", "__proto__" and friends are not settings.
      if (!Object.hasOwn(merged, section) || typeof values !== 'object' || values === null) continue;
      for (const [key, value] of Object.entries(values as Record<string, unknown>)) {
        if (Object.hasOwn(merged[section]!, key)) merged[section]![key] = value;
      }
    }
  }
  return sanitizeSettings(merged);
}

/** Applies a protection level preset. `custom` keeps every individual choice. */
export function applyProtectionLevel(current: Settings, level: ProtectionLevel): Settings {
  const next = structuredClone(current);
  next.adblock.level = level;
  if (level === 'custom') return next;
  const customIds = next.adblock.customLists.map((l) => l.id);
  next.adblock.enabled = true;
  next.adblock.cosmetic = true;
  next.adblock.scriptlets = true;
  next.adblock.enabledLists = [...LEVEL_LISTS[level], ...next.adblock.enabledLists.filter((id) => customIds.includes(id))];
  next.popups.enabled = true;
  next.popups.blockAdTargets = true;
  next.privacy.stripTrackingParams = true;
  next.privacy.sendGpc = true;
  next.privacy.rejectCookieBanners = true;
  next.security.httpsFirst = true;
  next.security.blockDangerousSites = true;
  if (level === 'strict') {
    next.privacy.blockThirdPartyCookies = true;
    next.privacy.webrtcPolicy = 'disable-non-proxied';
    next.permissions.blockNotificationRequests = true;
  } else {
    next.privacy.blockThirdPartyCookies = false;
    next.privacy.webrtcPolicy = 'public-only';
    next.permissions.blockNotificationRequests = false;
  }
  return next;
}

export function resolveSearchEngine(settings: Settings): SearchEngine {
  const all = [...BUILTIN_SEARCH_ENGINES, ...settings.search.customEngines];
  return all.find((e) => e.id === settings.search.defaultEngine) ?? BUILTIN_SEARCH_ENGINES[0]!;
}

/** Per-site overrides chosen in the shield menu. Missing keys mean "use global setting". */
export interface SiteSettings {
  adblock?: boolean;
  cosmetic?: boolean;
  scriptlets?: boolean;
  popups?: boolean;
  stripTrackingParams?: boolean;
  sponsorblock?: boolean;
  /** Media with sound may start without a click on this site (only relevant while autoplay is blocked globally). */
  autoplay?: boolean;
  /** false: show this site in its own colours although dark mode is forced for web pages. */
  darkMode?: boolean;
  /** false: leave this site's cookie dialog alone (it may still be hidden by filter lists). */
  cookieBanners?: boolean;
}
export const SITE_SETTING_KEYS = ['adblock', 'cosmetic', 'scriptlets', 'popups', 'stripTrackingParams', 'sponsorblock', 'autoplay', 'darkMode', 'cookieBanners'] as const;

/**
 * Sites whose whole purpose is playing the media the user just opened. With
 * "block autoplay" switched on they would otherwise sit paused until a click –
 * other Chromium browsers start them as well (through an engagement score this
 * browser does not have). Every site can be overridden in the shield menu.
 */
export const AUTOPLAY_SITES: readonly string[] = ['youtube.com', 'youtube-nocookie.com', 'vimeo.com', 'twitch.tv', 'dailymotion.com', 'netflix.com', 'spotify.com', 'soundcloud.com'];

export function isAutoplaySite(host: string): boolean {
  const h = host.toLowerCase();
  return AUTOPLAY_SITES.some((site) => h === site || h.endsWith(`.${site}`));
}

/** Whether media may start by itself on `host` while autoplay is blocked globally. */
export function siteAllowsAutoplay(host: string, site: SiteSettings): boolean {
  return site.autoplay ?? isAutoplaySite(host);
}
export type SiteSettingKey = (typeof SITE_SETTING_KEYS)[number];
