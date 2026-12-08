import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { existsSync, renameSync, rmSync } from 'node:fs';
import { MIGRATIONS } from './migrations.js';

export interface OpenResult {
  db: AppDatabase;
  /** Set when a damaged database file was moved aside and a fresh one created. */
  recoveredFrom: string | null;
}

/**
 * Thin wrapper around node:sqlite (built into Electron's Node runtime, so no
 * native module has to be compiled). Statements are prepared once and cached.
 */
export class AppDatabase {
  private readonly statements = new Map<string, StatementSync>();

  private constructor(private readonly raw: DatabaseSync) {}

  static open(file: string): OpenResult {
    try {
      return { db: AppDatabase.openUnchecked(file), recoveredFrom: null };
    } catch (error) {
      if (file === ':memory:' || !existsSync(file)) throw error;
      const backup = `${file}.corrupt-${Date.now()}`;
      renameSync(file, backup);
      for (const suffix of ['-wal', '-shm']) rmSync(file + suffix, { force: true });
      return { db: AppDatabase.openUnchecked(file), recoveredFrom: backup };
    }
  }

  private static openUnchecked(file: string): AppDatabase {
    const raw = new DatabaseSync(file);
    try {
      raw.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 2000;');
      const check = raw.prepare('PRAGMA quick_check').get() as Record<string, unknown> | undefined;
      if (!check || Object.values(check)[0] !== 'ok') throw new Error('database integrity check failed');
      const db = new AppDatabase(raw);
      db.migrate();
      return db;
    } catch (error) {
      try {
        raw.close();
      } catch {
        /* already closed */
      }
      throw error;
    }
  }

  get schemaVersion(): number {
    const row = this.raw.prepare('PRAGMA user_version').get() as { user_version: number };
    return row.user_version;
  }

  private migrate(): void {
    let version = this.schemaVersion;
    if (version > MIGRATIONS.length) throw new Error(`database schema ${version} is newer than this application (${MIGRATIONS.length})`);
    while (version < MIGRATIONS.length) {
      this.raw.exec('BEGIN');
      try {
        this.raw.exec(MIGRATIONS[version]!);
        this.raw.exec(`PRAGMA user_version = ${version + 1}`);
        this.raw.exec('COMMIT');
      } catch (error) {
        this.raw.exec('ROLLBACK');
        throw error;
      }
      version += 1;
    }
  }

  private stmt(sql: string): StatementSync {
    let s = this.statements.get(sql);
    if (!s) {
      s = this.raw.prepare(sql);
      this.statements.set(sql, s);
    }
    return s;
  }

  run(sql: string, ...params: (string | number | null)[]): { changes: number; lastInsertRowid: number } {
    const r = this.stmt(sql).run(...params);
    return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
  }

  get<T>(sql: string, ...params: (string | number | null)[]): T | undefined {
    return this.stmt(sql).get(...params) as T | undefined;
  }

  all<T>(sql: string, ...params: (string | number | null)[]): T[] {
    return this.stmt(sql).all(...params) as T[];
  }

  transaction<T>(fn: () => T): T {
    this.raw.exec('BEGIN');
    try {
      const result = fn();
      this.raw.exec('COMMIT');
      return result;
    } catch (error) {
      this.raw.exec('ROLLBACK');
      throw error;
    }
  }

  /** False after close(); late callers can check instead of running into an error. */
  isOpen = true;

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.statements.clear();
    try {
      this.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch {
      /* in-memory or already closed */
    }
    this.raw.close();
  }
}
