import type { Settings, SettingsPatch, ProtectionLevel, SiteSettings, SiteSettingKey } from './settings.js';
import type { SearchEngine } from './search-engines.js';
import type { OnionCheckResult, OnionStatus } from './onion.js';

export type StatCategory = 'ads' | 'trackers' | 'popups' | 'dangerous' | 'httpsUpgrades' | 'paramsStripped';
export const STAT_CATEGORIES: readonly StatCategory[] = ['ads', 'trackers', 'popups', 'dangerous', 'httpsUpgrades', 'paramsStripped'];
export type BlockCounts = Record<StatCategory, number>;
export const emptyCounts = (): BlockCounts => ({ ads: 0, trackers: 0, popups: 0, dangerous: 0, httpsUpgrades: 0, paramsStripped: 0 });

/** 'onion': an onion service, end-to-end encrypted by Tor itself (also over http://). */
export type ConnectionState = 'secure' | 'insecure' | 'internal' | 'local' | 'onion' | 'none';

export type PageColors = 'dark' | 'own' | null;

export interface TabState {
  id: number;
  url: string;
  title: string;
  favicon: string | null;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  pinned: boolean;
  muted: boolean;
  audible: boolean;
  groupId: string | null;
  discarded: boolean;
  crashed: boolean;
  internal: boolean;
  interstitial: boolean;
  zoomPercent: number;
  connection: ConnectionState;
  /** Forced dark mode: 'dark' applied, 'own' excluded for this site, null not in use or not a web page. */
  pageColors: PageColors;
  blocked: BlockCounts;
  /** Cookie dialog on the current page (see CookieBannerResult); null: none seen. */
  cookieBanner: CookieBannerResult['state'] | null;
}

export const GROUP_COLORS = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan'] as const;
export type GroupColor = (typeof GROUP_COLORS)[number];
export interface TabGroup {
  id: string;
  name: string;
  color: GroupColor;
}

export interface WindowState {
  id: number;
  private: boolean;
  /** An OpenNull Onion window (also private: nothing is stored). */
  onion: boolean;
  tabs: TabState[];
  activeTabId: number | null;
  groups: TabGroup[];
  maximized: boolean;
  fullscreen: boolean;
  platform: string;
}

export interface BookmarkNode {
  id: number;
  parentId: number | null;
  type: 'folder' | 'url';
  title: string;
  url: string | null;
  position: number;
  createdAt: number;
}
export const BOOKMARK_BAR_ID = 1;
export const BOOKMARK_OTHER_ID = 2;

export interface HistoryEntry {
  id: number;
  url: string;
  title: string;
  visitTime: number;
}

export type DownloadStatus = 'progressing' | 'paused' | 'awaiting-confirmation' | 'completed' | 'cancelled' | 'interrupted';
export interface DownloadEntry {
  id: number;
  url: string;
  sourceHost: string;
  filename: string;
  path: string;
  mime: string;
  totalBytes: number;
  receivedBytes: number;
  status: DownloadStatus;
  dangerous: boolean;
  startedAt: number;
  endedAt: number | null;
  /** Live values, only present while the download is running. */
  bytesPerSecond?: number;
  secondsRemaining?: number | null;
  canResume?: boolean;
}

export const PERMISSION_NAMES = [
  'camera', 'microphone', 'geolocation', 'notifications', 'screen', 'clipboard-read', 'clipboard-write',
  'midi', 'usb', 'bluetooth', 'hid', 'serial', 'filesystem', 'fullscreen', 'pointer-lock',
] as const;
export type PermissionName = (typeof PERMISSION_NAMES)[number];
export type PermissionDecision = 'allow' | 'block';
export interface StoredPermission {
  id: number;
  origin: string;
  permission: PermissionName;
  decision: PermissionDecision;
  updatedAt: number;
}
export interface PermissionRequest {
  requestId: number;
  tabId: number;
  origin: string;
  permissions: PermissionName[];
}
export type PermissionResponse = 'allow-once' | 'allow-always' | 'block-once' | 'block-always';

/** A server (or proxy) asks for user name and password (HTTP authentication). */
export interface AuthRequest {
  requestId: number;
  tabId: number;
  /** Host (with port if unusual) as reported by the network stack. */
  host: string;
  /** Text supplied by the server – untrusted, shown as plain text. */
  realm: string;
  isProxy: boolean;
  /** False when the credentials would travel unencrypted. */
  encrypted: boolean;
  /** The previous attempt was rejected. */
  retry: boolean;
}

export interface BlockedPopup {
  url: string;
  time: number;
  reason: 'no-user-gesture' | 'ad-target' | 'rate-limit';
}

export interface CertificateSummary {
  subject: string;
  issuer: string;
  validFrom: number;
  validTo: number;
  fingerprint: string;
}

export interface SiteInfo {
  tabId: number;
  url: string;
  host: string;
  connection: ConnectionState;
  certificate: CertificateSummary | null;
  blocked: BlockCounts;
  blockedPopups: BlockedPopup[];
  permissions: StoredPermission[];
  activePermissions: PermissionName[];
  siteSettings: SiteSettings;
  level: ProtectionLevel;
  adblockEnabledGlobally: boolean;
  filtersReady: boolean;
  /** Autoplay of media with sound: blocked globally? allowed on this site (explicitly or because it is a media site)? */
  autoplay: { blockedGlobally: boolean; allowedHere: boolean; defaultHere: boolean };
  /** Automatic rejection of cookie dialogs: on globally? off here because of a strict Onion window? what happened on this page? */
  cookieBanners: { enabledGlobally: boolean; unavailable: boolean; result: CookieBannerResult | null };
}

/**
 * What the cookie dialog handling saw on the current page. found: a dialog of a known consent
 * tool was open; rejected: "reject" went through; hidden: the tool's rule can only hide the dialog
 * (nothing was answered); failed: the rejection steps did not complete.
 */
export interface CookieBannerResult {
  cmp: string;
  state: 'found' | 'rejected' | 'hidden' | 'failed';
}

export type FilterListCategory = 'ads' | 'privacy' | 'security' | 'annoyances' | 'regional' | 'custom';
export interface FilterListStatus {
  id: string;
  name: string;
  category: FilterListCategory;
  url: string;
  license: string;
  homepage: string;
  enabled: boolean;
  custom: boolean;
  lastUpdated: number | null;
  lastChecked: number | null;
  version: string | null;
  bytes: number;
  networkFilters: number;
  cosmeticFilters: number;
  unsupported: number;
  /** Rules dropped because the list is not a trusted source for them. */
  rejected: number;
  error: string | null;
  hasPrevious: boolean;
}

export interface AdblockStatus {
  ready: boolean;
  updating: boolean;
  lastUpdate: number | null;
  lastError: string | null;
  engineName: string;
  engineVersion: string;
  networkFilters: number;
  cosmeticFilters: number;
  lists: FilterListStatus[];
  customRuleErrors: RuleError[];
  compileMs: number | null;
  loadMs: number | null;
  /** Where the active engine came from: this profile's cache, the snapshot shipped with the application, or nowhere yet. */
  source: 'cache' | 'baseline' | 'none';
  /** Date of the shipped filter snapshot, if the installation has one. */
  baselineDate: number | null;
  /** Scriptlet library in use (null when its integrity check failed and scriptlets are disabled). */
  scriptlets: { uboTag: string; sha256: string; count: number } | null;
}

/** One patch of the YouTube compatibility module with its current state (see @browser/youtube-module). */
export interface YouTubePatchStatus {
  id: string;
  title: { de: string; en: string };
  description: { de: string; en: string };
  affects: string;
  kind: 'rules' | 'content-script' | 'diagnostic';
  preventive: boolean;
  conditions: string;
  dependsOn: string[];
  security: string;
  sideEffects: string;
  testStatus: 'regression-tested' | 'live-tested' | 'untested';
  verifiedFrom: string;
  verifiedTo: string;
  state: 'active' | 'disabled' | 'suspended' | 'inactive-dependency' | 'incompatible';
  compatibility: 'verified' | 'unverified-version' | 'unknown-version' | 'incompatible';
  passes: number;
  failures: number;
  lastFailed: string[];
}
export interface YouTubePlaybackReport {
  videoId: string | null;
  surface: 'watch' | 'shorts' | 'live' | 'embed' | 'other';
  clientVersion: string | null;
  playerBuild: string | null;
  initialAdKeys: string[];
  playerAdKeys: string[];
  playerSeenAt: number | null;
  firstPlayAt: number | null;
  firstFrameAt: number | null;
  bufferingMs: number;
  adShownMs: number;
  adsSkipped: number;
  enforcementMessage: boolean;
  playerError: string | null;
  totalFrames: number;
  droppedFrames: number;
  playedSeconds: number;
  observedMs: number;
}
export interface YouTubeModuleStatus {
  enabled: boolean;
  adblockEnabled: boolean;
  diagnostics: boolean;
  /** YouTube web client version seen last, if any page was open. */
  clientVersion: string | null;
  totals: { pages: number; adsReachedPlayer: number; enforcementMessages: number; playerErrors: number };
  patches: YouTubePatchStatus[];
  /** Newest first; empty unless diagnostics are switched on. */
  reports: YouTubePlaybackReport[];
}

export interface RuleError {
  line: number;
  text: string;
  reason: string;
}

export interface FilterLogEntry {
  time: number;
  tabId: number;
  url: string;
  type: string;
  action: 'block' | 'redirect' | 'exception' | 'popup' | 'dangerous';
  category: StatCategory | null;
  filter: string;
  pageHost: string;
}

export interface StatsSnapshot {
  totals: BlockCounts;
  since: number;
  topSites: { host: string; counts: BlockCounts }[];
}

export interface TaskInfo {
  pid: number;
  type: string;
  name: string;
  tabId: number | null;
  cpuPercent: number;
  memoryKb: number;
}
export interface TaskSnapshot {
  tasks: TaskInfo[];
  activeTabs: number;
  discardedTabs: number;
  requestsPerMinute: number;
  filterEngineMemoryKb: number;
  filterMatchAvgMicros: number;
}

export interface Suggestion {
  kind: 'history' | 'bookmark' | 'search' | 'url';
  title: string;
  url: string;
}

export interface AppInfo {
  productName: string;
  version: string;
  electron: string;
  chromium: string;
  node: string;
  v8: string;
  platform: string;
  arch: string;
  userDataPath: string;
  updateSupport: 'manual-check-only';
}
export interface UpdateCheckResult {
  ok: boolean;
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  releaseUrl: string | null;
  error: string | null;
}

export interface SiteDataEntry {
  host: string;
  settings: SiteSettings;
}

export interface InterstitialInfo {
  kind: 'dangerous' | 'http' | 'certificate' | 'network' | 'proxy' | 'crash' | 'blocked-ad-redirect' | 'lookalike' | 'onion-only' | 'onion-offline';
  url: string;
  host: string;
  detail: string;
  canProceed: boolean;
}

export interface ShortcutInfo {
  id: string;
  accelerator: string;
}

/** The complete privileged API. Every method takes exactly one argument. */
export interface BrowserApi {
  // --- window & tabs (chrome only)
  'window.getState': (arg: null) => WindowState;
  'window.new': (arg: { private: boolean }) => void;
  'window.control': (arg: 'minimize' | 'maximize' | 'close' | 'fullscreen') => void;
  'window.setLayout': (arg: { chromeHeight: number; overlay: boolean }) => void;
  'tabs.create': (arg: { url?: string; background?: boolean }) => number;
  'tabs.close': (arg: number) => void;
  'tabs.activate': (arg: number) => void;
  'tabs.navigate': (arg: { tabId: number; input: string }) => void;
  'tabs.command': (arg: { tabId: number; command: TabCommand }) => void;
  'tabs.move': (arg: { tabId: number; index: number }) => void;
  'tabs.reopenClosed': (arg: null) => void;
  'tabs.find': (arg: { tabId: number; text: string; forward: boolean; findNext: boolean }) => void;
  'tabs.stopFind': (arg: number) => void;
  'tabs.setGroup': (arg: { tabId: number; groupId: string | null }) => void;
  'groups.save': (arg: { id: string | null; name: string; color: string }) => string;
  'groups.remove': (arg: string) => void;
  'ui.tabMenu': (arg: number) => void;
  'ui.appMenu': (arg: null) => void;
  'ui.bookmarkMenu': (arg: number) => void;
  // --- site / shield (chrome only)
  'site.getInfo': (arg: number) => SiteInfo | null;
  'site.setSetting': (arg: { host: string; key: SiteSettingKey; value: boolean | null; reloadTabId?: number }) => void;
  'site.openBlockedPopup': (arg: { tabId: number; index: number }) => void;
  'permissions.respond': (arg: { requestId: number; response: PermissionResponse }) => void;
  'auth.respond': (arg: { requestId: number; credentials: { username: string; password: string } | null }) => void;
  // --- shared (chrome + internal pages)
  'settings.get': (arg: null) => Settings;
  'settings.patch': (arg: SettingsPatch) => Settings;
  'settings.setLevel': (arg: ProtectionLevel) => Settings;
  'settings.reset': (arg: null) => Settings;
  'settings.chooseDownloadDirectory': (arg: null) => Settings;
  'search.engines': (arg: null) => SearchEngine[];
  'suggest.query': (arg: string) => Suggestion[];
  'bookmarks.list': (arg: null) => BookmarkNode[];
  'bookmarks.add': (arg: { parentId: number; type: 'folder' | 'url'; title: string; url?: string }) => number;
  'bookmarks.update': (arg: { id: number; title?: string; url?: string; parentId?: number; position?: number }) => void;
  'bookmarks.remove': (arg: number) => void;
  'bookmarks.findByUrl': (arg: string) => BookmarkNode | null;
  'bookmarks.importHtml': (arg: null) => number;
  'bookmarks.exportHtml': (arg: null) => boolean;
  'bookmarks.importFromBrowser': (arg: 'chrome' | 'edge' | 'brave') => number;
  'history.search': (arg: { query: string; limit: number; offset: number }) => HistoryEntry[];
  'history.top': (arg: number) => { url: string; title: string }[];
  'history.remove': (arg: number) => void;
  'history.clear': (arg: { since: number }) => void;
  'downloads.list': (arg: null) => DownloadEntry[];
  'downloads.action': (arg: { id: number; action: DownloadAction }) => void;
  'downloads.clear': (arg: null) => void;
  'adblock.status': (arg: null) => AdblockStatus;
  'adblock.update': (arg: null) => void;
  'adblock.addCustomList': (arg: { name: string; url: string }) => Settings;
  'adblock.removeCustomList': (arg: string) => Settings;
  'adblock.importListFile': (arg: null) => Settings | null;
  'adblock.restorePrevious': (arg: string) => boolean;
  'adblock.validateRules': (arg: string) => RuleError[];
  'adblock.resetToBaseline': (arg: null) => boolean;
  'youtube.status': (arg: null) => YouTubeModuleStatus;
  'youtube.resetPatch': (arg: string) => void;
  'youtube.clearReports': (arg: null) => void;
  'adblock.log': (arg: null) => FilterLogEntry[];
  'adblock.clearLog': (arg: null) => void;
  'stats.get': (arg: null) => StatsSnapshot;
  'stats.reset': (arg: null) => void;
  'permissions.list': (arg: null) => StoredPermission[];
  'permissions.remove': (arg: number) => void;
  'permissions.set': (arg: { origin: string; permission: PermissionName; decision: PermissionDecision }) => void;
  'siteSettings.list': (arg: null) => SiteDataEntry[];
  'siteSettings.remove': (arg: string) => void;
  'siteData.clear': (arg: { cookies: boolean; cache: boolean; storage: boolean }) => void;
  'siteData.cookieHosts': (arg: null) => { host: string; cookies: number }[];
  'siteData.clearHost': (arg: string) => void;
  'tasks.snapshot': (arg: null) => TaskSnapshot;
  'tasks.kill': (arg: number) => boolean;
  'app.info': (arg: null) => AppInfo;
  'app.checkUpdate': (arg: null) => UpdateCheckResult;
  'app.shortcuts': (arg: null) => ShortcutInfo[];
  'data.export': (arg: null) => boolean;
  'data.import': (arg: null) => boolean;
  'data.resetAll': (arg: null) => void;
  // --- internal pages only
  'page.context': (arg: null) => { private: boolean; onion: boolean; restoredAfterCrash: boolean };
  // --- OpenNull Onion (internal pages and toolbar)
  'onion.status': (arg: null) => OnionStatus;
  'onion.connect': (arg: null) => void;
  'onion.disconnect': (arg: null) => void;
  /** New circuits for the Onion windows; cookies and open pages stay. */
  'onion.newCircuit': (arg: null) => void;
  /** Closes every Onion window, discards all Onion data and asks Tor for new circuits. */
  'onion.newIdentity': (arg: null) => void;
  'onion.newWindow': (arg: { url?: string }) => void;
  /** Explicit check through Tor against check.torproject.org. */
  'onion.check': (arg: null) => OnionCheckResult;
  'page.navigate': (arg: string) => void;
  'page.openTab': (arg: string) => void;
  'interstitial.info': (arg: null) => InterstitialInfo | null;
  'interstitial.proceed': (arg: null) => void;
  'interstitial.back': (arg: null) => void;
}

export type TabCommand =
  | 'back' | 'forward' | 'reload' | 'hard-reload' | 'stop' | 'duplicate' | 'pin' | 'unpin' | 'mute' | 'unmute'
  | 'zoom-in' | 'zoom-out' | 'zoom-reset' | 'print' | 'save-pdf' | 'move-to-new-window' | 'devtools' | 'home';
export const TAB_COMMANDS: readonly TabCommand[] = [
  'back', 'forward', 'reload', 'hard-reload', 'stop', 'duplicate', 'pin', 'unpin', 'mute', 'unmute',
  'zoom-in', 'zoom-out', 'zoom-reset', 'print', 'save-pdf', 'move-to-new-window', 'devtools', 'home',
];
export type DownloadAction = 'pause' | 'resume' | 'cancel' | 'keep' | 'discard' | 'remove' | 'open' | 'show';
export const DOWNLOAD_ACTIONS: readonly DownloadAction[] = ['pause', 'resume', 'cancel', 'keep', 'discard', 'remove', 'open', 'show'];

export type ApiMethod = keyof BrowserApi;
export type ApiArg<M extends ApiMethod> = Parameters<BrowserApi[M]>[0];
export type ApiResult<M extends ApiMethod> = ReturnType<BrowserApi[M]>;

/** Events pushed from the main process to trusted UI. */
export interface BrowserEvents {
  'window-state': WindowState;
  'settings-changed': Settings;
  'bookmarks-changed': null;
  'downloads-changed': DownloadEntry[];
  'adblock-status': AdblockStatus;
  'youtube-status': YouTubeModuleStatus;
  'permission-request': PermissionRequest[];
  'auth-request': AuthRequest[];
  'find-result': { tabId: number; matches: number; activeMatch: number };
  'ui-command': 'focus-address' | 'open-find' | 'close-overlays' | 'bookmark-current';
  'onion-status': OnionStatus;
}
export type BrowserEventName = keyof BrowserEvents;

/** Shape of the object exposed by the trusted preload as `window.browser`. */
export interface BrowserBridge {
  invoke<M extends ApiMethod>(method: M, arg: ApiArg<M>): Promise<ApiResult<M>>;
  on<E extends BrowserEventName>(event: E, listener: (payload: BrowserEvents[E]) => void): () => void;
}

export const IPC_INVOKE_CHANNEL = 'browser:invoke';
export const IPC_EVENT_CHANNEL = 'browser:event';
export const IPC_CONTENT_INIT = 'content:init';
export const IPC_CONTENT_DOM = 'content:dom';
export const IPC_CONTENT_SPONSOR = 'content:sponsor-segments';
export const IPC_CONTENT_EVENT = 'content:event';
/** Content script → main: facts about the YouTube player (probe) and one finished video observation (report). */
export const IPC_CONTENT_YT_PROBE = 'content:youtube-probe';
export const IPC_CONTENT_YT_REPORT = 'content:youtube-report';
/** Main → content script: URLs of blocked images / frames whose elements should be collapsed. */
export const IPC_CONTENT_COLLAPSE = 'content:collapse';
/** Cookie dialogs: the content script asks for the rules (invoke) and reports what it did (send). */
export const IPC_CONTENT_CONSENT_RULES = 'content:consent-rules';
export const IPC_CONTENT_CONSENT_REPORT = 'content:consent-report';

/** Reply to the synchronous content-script bootstrap call. */
export interface ContentInit {
  active: boolean;
  styles: string;
  scripts: string[];
  /** Procedural cosmetic rules, engine-specific format. */
  extended: unknown[];
  observeDom: boolean;
  youtube: null | { fallbackSkip: boolean; sponsorBlock: boolean; watch: boolean };
  /** Top-level document of a site that may start media by itself although autoplay is blocked globally. */
  autoplay: boolean;
  /** Answer cookie dialogs in this frame with "reject"; the rules follow over IPC_CONTENT_CONSENT_RULES. */
  consent: boolean;
}
export interface SponsorSegment {
  start: number;
  end: number;
  category: string;
}
