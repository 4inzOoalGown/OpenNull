import {
  sanitizeSettings, STAT_CATEGORIES, emptyCounts, SITE_SETTING_KEYS, BOOKMARK_BAR_ID, BOOKMARK_OTHER_ID, PERMISSION_NAMES,
  type Settings, type BookmarkNode, type HistoryEntry, type DownloadEntry, type DownloadStatus, type StoredPermission,
  type PermissionName, type PermissionDecision, type SiteSettings, type StatCategory, type BlockCounts, type StatsSnapshot, type SiteDataEntry,
} from '@browser/shared';
import type { AppDatabase } from './database.js';

export class KeyValueStore {
  constructor(private readonly db: AppDatabase) {}
  get(key: string): string | null {
    return this.db.get<{ value: string }>('SELECT value FROM kv WHERE key = ?', key)?.value ?? null;
  }
  getJson<T>(key: string): T | null {
    const raw = this.get(key);
    if (raw === null) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }
  set(key: string, value: string): void {
    this.db.run('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
  }
  setJson(key: string, value: unknown): void {
    this.set(key, JSON.stringify(value));
  }
  delete(key: string): void {
    this.db.run('DELETE FROM kv WHERE key = ?', key);
  }
}

export class SettingsStore {
  private cache: Settings;
  constructor(private readonly kv: KeyValueStore) {
    this.cache = sanitizeSettings(kv.getJson('settings'));
  }
  get(): Settings {
    return this.cache;
  }
  save(settings: Settings): Settings {
    this.cache = sanitizeSettings(settings);
    this.kv.setJson('settings', this.cache);
    return this.cache;
  }
}

interface BookmarkRow {
  id: number;
  parent_id: number | null;
  type: 'folder' | 'url';
  title: string;
  url: string | null;
  position: number;
  created_at: number;
}
const toBookmark = (r: BookmarkRow): BookmarkNode => ({ id: r.id, parentId: r.parent_id, type: r.type, title: r.title, url: r.url, position: r.position, createdAt: r.created_at });

export class BookmarkStore {
  constructor(private readonly db: AppDatabase) {}

  list(): BookmarkNode[] {
    return this.db.all<BookmarkRow>('SELECT * FROM bookmarks ORDER BY parent_id, position, id').map(toBookmark);
  }
  get(id: number): BookmarkNode | null {
    const row = this.db.get<BookmarkRow>('SELECT * FROM bookmarks WHERE id = ?', id);
    return row ? toBookmark(row) : null;
  }
  findByUrl(url: string): BookmarkNode | null {
    const row = this.db.get<BookmarkRow>("SELECT * FROM bookmarks WHERE url = ? AND type = 'url' LIMIT 1", url);
    return row ? toBookmark(row) : null;
  }
  search(query: string, limit: number): BookmarkNode[] {
    const like = `%${query.replace(/[\\%_]/g, '\\$&')}%`;
    return this.db
      .all<BookmarkRow>("SELECT * FROM bookmarks WHERE type = 'url' AND (title LIKE ? ESCAPE '\\' OR url LIKE ? ESCAPE '\\') LIMIT ?", like, like, limit)
      .map(toBookmark);
  }
  add(parentId: number, type: 'folder' | 'url', title: string, url: string | null): number {
    const parent = this.get(parentId);
    if (!parent || parent.type !== 'folder') throw new Error('parent folder not found');
    const pos = this.db.get<{ p: number | null }>('SELECT MAX(position) + 1 AS p FROM bookmarks WHERE parent_id = ?', parentId)?.p ?? 0;
    return this.db.run(
      'INSERT INTO bookmarks (parent_id, type, title, url, position, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      parentId, type, title, type === 'url' ? url : null, pos, Date.now(),
    ).lastInsertRowid;
  }
  update(id: number, patch: { title?: string; url?: string; parentId?: number; position?: number }): void {
    const node = this.get(id);
    if (!node || node.parentId === null) throw new Error('bookmark not found or not editable');
    this.db.transaction(() => {
      if (patch.title !== undefined) this.db.run('UPDATE bookmarks SET title = ? WHERE id = ?', patch.title, id);
      if (patch.url !== undefined && node.type === 'url') this.db.run('UPDATE bookmarks SET url = ? WHERE id = ?', patch.url, id);
      const targetParent = patch.parentId ?? node.parentId!;
      if (patch.parentId !== undefined || patch.position !== undefined) {
        const parent = this.get(targetParent);
        if (!parent || parent.type !== 'folder') throw new Error('target folder not found');
        if (this.isDescendant(targetParent, id)) throw new Error('cannot move a folder into itself');
        const siblings = this.db.all<{ id: number }>('SELECT id FROM bookmarks WHERE parent_id = ? AND id != ? ORDER BY position, id', targetParent, id).map((r) => r.id);
        const index = Math.max(0, Math.min(patch.position ?? siblings.length, siblings.length));
        siblings.splice(index, 0, id);
        this.db.run('UPDATE bookmarks SET parent_id = ? WHERE id = ?', targetParent, id);
        siblings.forEach((sid, i) => this.db.run('UPDATE bookmarks SET position = ? WHERE id = ?', i, sid));
      }
    });
  }
  private isDescendant(candidate: number, ancestor: number): boolean {
    let current: number | null = candidate;
    for (let depth = 0; current !== null && depth < 100; depth++) {
      if (current === ancestor) return true;
      current = this.get(current)?.parentId ?? null;
    }
    return false;
  }
  remove(id: number): void {
    if (id === BOOKMARK_BAR_ID || id === BOOKMARK_OTHER_ID) throw new Error('root folders cannot be removed');
    this.db.run('DELETE FROM bookmarks WHERE id = ?', id);
  }
  clear(): void {
    this.db.run('DELETE FROM bookmarks WHERE parent_id IS NOT NULL');
  }
}

export class HistoryStore {
  constructor(private readonly db: AppDatabase) {}
  add(url: string, title: string, time = Date.now()): number {
    return this.db.run('INSERT INTO history (url, title, visit_time) VALUES (?, ?, ?)', url, title, time).lastInsertRowid;
  }
  updateTitle(id: number, title: string): void {
    this.db.run('UPDATE history SET title = ? WHERE id = ?', title, id);
  }
  search(query: string, limit: number, offset: number): HistoryEntry[] {
    const map = (r: { id: number; url: string; title: string; visit_time: number }): HistoryEntry => ({ id: r.id, url: r.url, title: r.title, visitTime: r.visit_time });
    if (!query) {
      return this.db.all<Parameters<typeof map>[0]>('SELECT * FROM history ORDER BY visit_time DESC LIMIT ? OFFSET ?', limit, offset).map(map);
    }
    const like = `%${query.replace(/[\\%_]/g, '\\$&')}%`;
    return this.db
      .all<Parameters<typeof map>[0]>("SELECT * FROM history WHERE title LIKE ? ESCAPE '\\' OR url LIKE ? ESCAPE '\\' ORDER BY visit_time DESC LIMIT ? OFFSET ?", like, like, limit, offset)
      .map(map);
  }
  /** Most frequently visited URLs matching the prefix – used for address-bar suggestions. */
  suggest(query: string, limit: number): { url: string; title: string }[] {
    const like = `%${query.replace(/[\\%_]/g, '\\$&')}%`;
    return this.db.all<{ url: string; title: string }>(
      "SELECT url, MAX(title) AS title FROM history WHERE url LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\' GROUP BY url ORDER BY COUNT(*) DESC, MAX(visit_time) DESC LIMIT ?",
      like, like, limit,
    );
  }
  topSites(limit: number): { url: string; title: string }[] {
    return this.db.all<{ url: string; title: string }>(
      'SELECT url, MAX(title) AS title FROM history GROUP BY url ORDER BY COUNT(*) DESC, MAX(visit_time) DESC LIMIT ?', limit,
    );
  }
  remove(id: number): void {
    this.db.run('DELETE FROM history WHERE id = ?', id);
  }
  clearSince(since: number): void {
    this.db.run('DELETE FROM history WHERE visit_time >= ?', since);
  }
  count(): number {
    return this.db.get<{ c: number }>('SELECT COUNT(*) AS c FROM history')?.c ?? 0;
  }
}

/** Statuses of a transfer that has not ended yet. */
export const OPEN_DOWNLOAD_STATUSES: readonly DownloadStatus[] = ['progressing', 'paused', 'awaiting-confirmation'];

interface DownloadRow {
  id: number; url: string; source_host: string; filename: string; path: string; mime: string;
  total_bytes: number; received_bytes: number; status: string; dangerous: number; started_at: number; ended_at: number | null;
}
export class DownloadStore {
  constructor(private readonly db: AppDatabase) {}
  private map(r: DownloadRow): DownloadEntry {
    return {
      id: r.id, url: r.url, sourceHost: r.source_host, filename: r.filename, path: r.path, mime: r.mime, totalBytes: r.total_bytes,
      receivedBytes: r.received_bytes, status: r.status as DownloadStatus, dangerous: r.dangerous === 1, startedAt: r.started_at, endedAt: r.ended_at,
    };
  }
  list(limit = 500): DownloadEntry[] {
    return this.db.all<DownloadRow>('SELECT * FROM downloads ORDER BY started_at DESC LIMIT ?', limit).map((r) => this.map(r));
  }
  /**
   * Every entry whose transfer was still open (running, paused or waiting for confirmation), however old.
   * Used after a restart: such entries cannot be continued and may have left a file behind.
   */
  listOpen(): DownloadEntry[] {
    return this.db.all<DownloadRow>(`SELECT * FROM downloads WHERE status IN (${OPEN_DOWNLOAD_STATUSES.map(() => '?').join(', ')}) ORDER BY started_at`, ...OPEN_DOWNLOAD_STATUSES).map((r) => this.map(r));
  }
  get(id: number): DownloadEntry | null {
    const row = this.db.get<DownloadRow>('SELECT * FROM downloads WHERE id = ?', id);
    return row ? this.map(row) : null;
  }
  insert(e: Omit<DownloadEntry, 'id'>): number {
    return this.db.run(
      'INSERT INTO downloads (url, source_host, filename, path, mime, total_bytes, received_bytes, status, dangerous, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      e.url, e.sourceHost, e.filename, e.path, e.mime, e.totalBytes, e.receivedBytes, e.status, e.dangerous ? 1 : 0, e.startedAt, e.endedAt,
    ).lastInsertRowid;
  }
  update(id: number, patch: { status: DownloadStatus; receivedBytes: number; totalBytes: number; endedAt: number | null; path?: string; filename?: string }): void {
    this.db.run('UPDATE downloads SET status = ?, received_bytes = ?, total_bytes = ?, ended_at = ? WHERE id = ?', patch.status, patch.receivedBytes, patch.totalBytes, patch.endedAt, id);
    if (patch.path !== undefined && patch.filename !== undefined) this.db.run('UPDATE downloads SET path = ?, filename = ? WHERE id = ?', patch.path, patch.filename, id);
  }
  /** Downloads that were running when the browser exited can no longer be resumed. */
  markStaleAsInterrupted(): void {
    this.db.run("UPDATE downloads SET status = 'interrupted', ended_at = ? WHERE status IN ('progressing','paused','awaiting-confirmation')", Date.now());
  }
  remove(id: number): void {
    this.db.run('DELETE FROM downloads WHERE id = ?', id);
  }
  clearFinished(): void {
    this.db.run("DELETE FROM downloads WHERE status IN ('completed','cancelled','interrupted')");
  }
}

export class PermissionStore {
  constructor(private readonly db: AppDatabase) {}
  list(): StoredPermission[] {
    return this.db
      .all<{ id: number; origin: string; permission: string; decision: string; updated_at: number }>('SELECT * FROM permissions ORDER BY origin, permission')
      .filter((r) => (PERMISSION_NAMES as readonly string[]).includes(r.permission))
      .map((r) => ({ id: r.id, origin: r.origin, permission: r.permission as PermissionName, decision: r.decision as PermissionDecision, updatedAt: r.updated_at }));
  }
  forOrigin(origin: string): StoredPermission[] {
    return this.list().filter((p) => p.origin === origin);
  }
  lookup(origin: string, permission: PermissionName): PermissionDecision | null {
    const row = this.db.get<{ decision: string }>('SELECT decision FROM permissions WHERE origin = ? AND permission = ?', origin, permission);
    return row ? (row.decision as PermissionDecision) : null;
  }
  set(origin: string, permission: PermissionName, decision: PermissionDecision): void {
    this.db.run(
      'INSERT INTO permissions (origin, permission, decision, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(origin, permission) DO UPDATE SET decision = excluded.decision, updated_at = excluded.updated_at',
      origin, permission, decision, Date.now(),
    );
  }
  remove(id: number): void {
    this.db.run('DELETE FROM permissions WHERE id = ?', id);
  }
  clear(): void {
    this.db.run('DELETE FROM permissions');
  }
}

function sanitizeSiteSettings(input: unknown): SiteSettings {
  const out: SiteSettings = {};
  if (typeof input !== 'object' || input === null) return out;
  for (const key of SITE_SETTING_KEYS) {
    const value = (input as Record<string, unknown>)[key];
    if (typeof value === 'boolean') out[key] = value;
  }
  return out;
}

export class SiteSettingsStore {
  private readonly cache = new Map<string, SiteSettings>();
  constructor(private readonly db: AppDatabase) {
    for (const row of db.all<{ host: string; json: string }>('SELECT host, json FROM site_settings')) {
      try {
        this.cache.set(row.host, sanitizeSiteSettings(JSON.parse(row.json)));
      } catch {
        /* skip damaged row */
      }
    }
  }
  get(host: string): SiteSettings {
    return this.cache.get(host) ?? {};
  }
  list(): SiteDataEntry[] {
    return [...this.cache.entries()].map(([host, settings]) => ({ host, settings })).sort((a, b) => a.host.localeCompare(b.host));
  }
  set(host: string, settings: SiteSettings): void {
    const clean = sanitizeSiteSettings(settings);
    if (Object.keys(clean).length === 0) return this.remove(host);
    this.cache.set(host, clean);
    this.db.run('INSERT INTO site_settings (host, json) VALUES (?, ?) ON CONFLICT(host) DO UPDATE SET json = excluded.json', host, JSON.stringify(clean));
  }
  remove(host: string): void {
    this.cache.delete(host);
    this.db.run('DELETE FROM site_settings WHERE host = ?', host);
  }
  clear(): void {
    this.cache.clear();
    this.db.run('DELETE FROM site_settings');
  }
}

/** Counters are kept in memory and written in batches, so a blocked request never waits for disk I/O. */
export class StatsStore {
  private readonly pending = new Map<string, number>();
  constructor(private readonly db: AppDatabase, private readonly kv: KeyValueStore) {
    if (kv.get('stats.since') === null) kv.set('stats.since', String(Date.now()));
  }
  record(host: string, category: StatCategory, amount = 1): void {
    const key = `${category}\n${host}`;
    this.pending.set(key, (this.pending.get(key) ?? 0) + amount);
  }
  flush(): void {
    if (this.pending.size === 0) return;
    const entries = [...this.pending.entries()];
    this.pending.clear();
    this.db.transaction(() => {
      for (const [key, amount] of entries) {
        const [category, host] = key.split('\n') as [string, string];
        this.db.run('INSERT INTO stats_totals (category, count) VALUES (?, ?) ON CONFLICT(category) DO UPDATE SET count = count + excluded.count', category, amount);
        if (host) this.db.run('INSERT INTO stats_sites (host, category, count) VALUES (?, ?, ?) ON CONFLICT(host, category) DO UPDATE SET count = count + excluded.count', host, category, amount);
      }
    });
  }
  snapshot(topLimit = 25): StatsSnapshot {
    this.flush();
    const totals = emptyCounts();
    for (const row of this.db.all<{ category: string; count: number }>('SELECT category, count FROM stats_totals')) {
      if ((STAT_CATEGORIES as readonly string[]).includes(row.category)) totals[row.category as StatCategory] = row.count;
    }
    const sites = new Map<string, BlockCounts>();
    const top = this.db.all<{ host: string }>('SELECT host FROM stats_sites GROUP BY host ORDER BY SUM(count) DESC LIMIT ?', topLimit).map((r) => r.host);
    for (const host of top) {
      const counts = emptyCounts();
      for (const row of this.db.all<{ category: string; count: number }>('SELECT category, count FROM stats_sites WHERE host = ?', host)) {
        if ((STAT_CATEGORIES as readonly string[]).includes(row.category)) counts[row.category as StatCategory] = row.count;
      }
      sites.set(host, counts);
    }
    return { totals, since: Number(this.kv.get('stats.since') ?? Date.now()), topSites: [...sites.entries()].map(([host, counts]) => ({ host, counts })) };
  }
  reset(): void {
    this.pending.clear();
    this.db.run('DELETE FROM stats_totals');
    this.db.run('DELETE FROM stats_sites');
    this.kv.set('stats.since', String(Date.now()));
  }
}
