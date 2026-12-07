/** Ordered, append-only schema migrations. Never edit a released migration. */
export const MIGRATIONS: readonly string[] = [
  // v1
  `
  CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
  CREATE TABLE bookmarks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    parent_id INTEGER REFERENCES bookmarks(id) ON DELETE CASCADE,
    type TEXT NOT NULL CHECK (type IN ('folder','url')),
    title TEXT NOT NULL,
    url TEXT,
    position INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX bookmarks_parent ON bookmarks(parent_id, position);
  CREATE INDEX bookmarks_url ON bookmarks(url);
  INSERT INTO bookmarks (id, parent_id, type, title, url, position, created_at) VALUES (1, NULL, 'folder', 'bar', NULL, 0, 0);
  INSERT INTO bookmarks (id, parent_id, type, title, url, position, created_at) VALUES (2, NULL, 'folder', 'other', NULL, 1, 0);
  CREATE TABLE history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    url TEXT NOT NULL,
    title TEXT NOT NULL,
    visit_time INTEGER NOT NULL
  );
  CREATE INDEX history_time ON history(visit_time DESC);
  CREATE INDEX history_url ON history(url);
  CREATE TABLE downloads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    url TEXT NOT NULL,
    source_host TEXT NOT NULL,
    filename TEXT NOT NULL,
    path TEXT NOT NULL,
    mime TEXT NOT NULL,
    total_bytes INTEGER NOT NULL,
    received_bytes INTEGER NOT NULL,
    status TEXT NOT NULL,
    dangerous INTEGER NOT NULL,
    started_at INTEGER NOT NULL,
    ended_at INTEGER
  );
  CREATE TABLE permissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    origin TEXT NOT NULL,
    permission TEXT NOT NULL,
    decision TEXT NOT NULL CHECK (decision IN ('allow','block')),
    updated_at INTEGER NOT NULL,
    UNIQUE (origin, permission)
  );
  CREATE TABLE site_settings (host TEXT PRIMARY KEY, json TEXT NOT NULL) WITHOUT ROWID;
  CREATE TABLE stats_totals (category TEXT PRIMARY KEY, count INTEGER NOT NULL) WITHOUT ROWID;
  CREATE TABLE stats_sites (host TEXT NOT NULL, category TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (host, category)) WITHOUT ROWID;
  `,
];
