import { mkdtempSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppDatabase, BookmarkStore, DownloadStore, HistoryStore, KeyValueStore, MIGRATIONS, PermissionStore, SettingsStore, SiteSettingsStore, StatsStore } from '@browser/database';
import { BOOKMARK_BAR_ID, BOOKMARK_OTHER_ID, DEFAULT_SETTINGS } from '@browser/shared';

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'browser-db-'));
  file = join(dir, 'browser.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('database', () => {
  it('creates the schema and reports the migration version', () => {
    const { db, recoveredFrom } = AppDatabase.open(file);
    expect(recoveredFrom).toBeNull();
    expect(db.schemaVersion).toBe(MIGRATIONS.length);
    db.close();
  });

  it('keeps data across close and reopen', () => {
    let { db } = AppDatabase.open(file);
    new SettingsStore(new KeyValueStore(db)).save({ ...DEFAULT_SETTINGS, appearance: { ...DEFAULT_SETTINGS.appearance, theme: 'dark', showBookmarksBar: true } });
    new BookmarkStore(db).add(BOOKMARK_BAR_ID, 'url', 'Example', 'https://example.com/');
    new HistoryStore(db).add('https://example.com/', 'Example');
    db.close();
    ({ db } = AppDatabase.open(file));
    expect(new SettingsStore(new KeyValueStore(db)).get().appearance).toEqual({ ...DEFAULT_SETTINGS.appearance, theme: 'dark', showBookmarksBar: true });
    expect(new BookmarkStore(db).findByUrl('https://example.com/')?.title).toBe('Example');
    expect(new HistoryStore(db).count()).toBe(1);
    db.close();
  });

  it('recovers from a corrupted file by moving it aside', () => {
    writeFileSync(file, Buffer.from('this is definitely not an sqlite database file at all '.repeat(200)));
    const { db, recoveredFrom } = AppDatabase.open(file);
    expect(recoveredFrom).toMatch(/\.corrupt-\d+$/);
    expect(readdirSync(dir).some((n) => n.includes('.corrupt-'))).toBe(true);
    expect(new SettingsStore(new KeyValueStore(db)).get()).toEqual(DEFAULT_SETTINGS);
    db.close();
  });

  it('falls back to secure defaults when stored settings are damaged', () => {
    const { db } = AppDatabase.open(file);
    const kv = new KeyValueStore(db);
    kv.set('settings', '{"adblock": {"enabled": "maybe"}, broken json');
    expect(new SettingsStore(kv).get()).toEqual(DEFAULT_SETTINGS);
    db.close();
  });

  it('rolls back a failed transaction', () => {
    const { db } = AppDatabase.open(file);
    const history = new HistoryStore(db);
    expect(() =>
      db.transaction(() => {
        history.add('https://a.example/', 'A');
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(history.count()).toBe(0);
    db.close();
  });
});

describe('stores', () => {
  let db: AppDatabase;
  beforeEach(() => {
    db = AppDatabase.open(':memory:').db;
  });
  afterEach(() => db.close());

  it('bookmarks: folders, ordering, moving, cycle protection, root protection', () => {
    const b = new BookmarkStore(db);
    const folder = b.add(BOOKMARK_BAR_ID, 'folder', 'Folder', null);
    const child = b.add(folder, 'folder', 'Child', null);
    const x = b.add(BOOKMARK_BAR_ID, 'url', 'X', 'https://x.example/');
    const y = b.add(BOOKMARK_BAR_ID, 'url', 'Y', 'https://y.example/');
    b.update(y, { position: 0 });
    const order = () => b.list().filter((n) => n.parentId === BOOKMARK_BAR_ID).map((n) => n.title);
    expect(order()).toEqual(['Y', 'Folder', 'X']);
    b.update(x, { parentId: child });
    expect(b.get(x)?.parentId).toBe(child);
    expect(() => b.update(folder, { parentId: child })).toThrow();
    expect(() => b.remove(BOOKMARK_BAR_ID)).toThrow();
    expect(() => b.update(BOOKMARK_OTHER_ID, { title: 'renamed' })).toThrow();
    expect(() => b.add(x, 'url', 'into a link', 'https://z.example/')).toThrow();
    b.remove(folder);
    expect(b.get(child)).toBeNull();
    expect(b.get(x)).toBeNull();
    expect(b.search('y.example', 5).map((n) => n.title)).toEqual(['Y']);
    expect(b.search('100%_', 5)).toEqual([]);
  });

  it('history: search, suggestions, deletion by range', () => {
    const h = new HistoryStore(db);
    const now = Date.now();
    h.add('https://news.example/a', 'Old news', now - 10 * 86_400_000);
    h.add('https://news.example/b', 'Fresh news', now - 1000);
    h.add('https://news.example/b', 'Fresh news', now - 500);
    const id = h.add('https://shop.example/', 'Shop', now);
    expect(h.search('', 10, 0).map((e) => e.title)).toEqual(['Shop', 'Fresh news', 'Fresh news', 'Old news']);
    expect(h.search('news', 10, 0)).toHaveLength(3);
    expect(h.search("'; DROP TABLE history; --", 10, 0)).toEqual([]);
    expect(h.suggest('news', 5)[0]!.url).toBe('https://news.example/b');
    h.updateTitle(id, 'Shop 2');
    expect(h.search('Shop 2', 5, 0)).toHaveLength(1);
    h.clearSince(now - 3_600_000);
    expect(h.search('', 10, 0).map((e) => e.title)).toEqual(['Old news']);
    h.clearSince(0);
    expect(h.count()).toBe(0);
  });

  it('permissions: one decision per origin and permission', () => {
    const p = new PermissionStore(db);
    p.set('https://a.example', 'camera', 'allow');
    p.set('https://a.example', 'camera', 'block');
    p.set('https://a.example', 'geolocation', 'allow');
    expect(p.lookup('https://a.example', 'camera')).toBe('block');
    expect(p.lookup('https://b.example', 'camera')).toBeNull();
    expect(p.forOrigin('https://a.example')).toHaveLength(2);
    p.remove(p.list()[0]!.id);
    expect(p.list()).toHaveLength(1);
  });

  it('site settings: only known boolean keys are stored; empty entries disappear', () => {
    const s = new SiteSettingsStore(db);
    s.set('example.com', { adblock: false, evil: 'x', popups: 'no' } as never);
    expect(s.get('example.com')).toEqual({ adblock: false });
    s.set('example.com', {});
    expect(s.list()).toEqual([]);
    s.set('a.example', { cosmetic: false });
    expect(new SiteSettingsStore(db).get('a.example')).toEqual({ cosmetic: false });
  });

  it('statistics: batched counters, per-site totals, reset', () => {
    const kv = new KeyValueStore(db);
    const stats = new StatsStore(db, kv);
    for (let i = 0; i < 5; i++) stats.record('news.example', 'ads');
    stats.record('news.example', 'trackers', 3);
    stats.record('shop.example', 'popups');
    stats.record('', 'dangerous');
    const snap = stats.snapshot();
    expect(snap.totals).toMatchObject({ ads: 5, trackers: 3, popups: 1, dangerous: 1 });
    expect(snap.topSites[0]).toEqual({ host: 'news.example', counts: { ads: 5, trackers: 3, popups: 0, dangerous: 0, httpsUpgrades: 0, paramsStripped: 0 } });
    expect(snap.topSites).toHaveLength(2);
    stats.record('news.example', 'ads');
    expect(stats.snapshot().totals.ads).toBe(6);
    stats.reset();
    expect(stats.snapshot().totals.ads).toBe(0);
  });

  it('downloads: unfinished entries become interrupted after a restart', () => {
    const d = new DownloadStore(db);
    const base = { url: 'https://e.example/f', sourceHost: 'e.example', filename: 'f', path: '/tmp/f', mime: '', totalBytes: 10, receivedBytes: 5, dangerous: false, startedAt: 1, endedAt: null };
    const running = d.insert({ ...base, status: 'progressing' });
    const finished = d.insert({ ...base, status: 'completed', endedAt: 2 });
    d.markStaleAsInterrupted();
    expect(d.get(running)?.status).toBe('interrupted');
    expect(d.get(finished)?.status).toBe('completed');
    d.clearFinished();
    expect(d.list()).toEqual([]);
  });
});
