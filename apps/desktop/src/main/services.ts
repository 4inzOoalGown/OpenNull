import type { AppDatabase, BookmarkStore, DownloadStore, HistoryStore, KeyValueStore, PermissionStore, SettingsStore, SiteSettingsStore, StatsStore } from '@browser/database';
import type { Settings } from '@browser/shared';
import type { AdblockService } from './adblock-service.js';
import type { AuthService } from './auth.js';
import type { DownloadService } from './downloads.js';
import type { OnionService } from './onion/onion-service.js';
import type { ProxyService } from './proxy.js';
import type { PermissionService } from './permissions.js';
import type { RequestPipeline } from './request-pipeline.js';
import type { WebSessions } from './web-sessions.js';
import type { WindowManager } from './window-manager.js';
import type { YouTubeService } from './youtube-service.js';

/** Composition root: every long-lived service, created once in main.ts. */
export interface Services {
  userDataDir: string;
  db: AppDatabase;
  kv: KeyValueStore;
  settings: SettingsStore;
  bookmarks: BookmarkStore;
  history: HistoryStore;
  downloadStore: DownloadStore;
  permissionStore: PermissionStore;
  siteSettings: SiteSettingsStore;
  stats: StatsStore;
  adblock: AdblockService;
  pipeline: RequestPipeline;
  sessions: WebSessions;
  permissions: PermissionService;
  auth: AuthService;
  youtube: YouTubeService;
  downloads: DownloadService;
  onion: OnionService;
  proxy: ProxyService;
  windows: WindowManager;
  /** Applies a new settings object and notifies every interested component. */
  updateSettings(next: Settings): Settings;
}
