import { app, shell, type DownloadItem, type Session, type WebContents } from 'electron';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { OPEN_DOWNLOAD_STATUSES } from '@browser/database';
import { hostnameOf, type BrowsingScope, type DownloadAction, type DownloadEntry, type DownloadStatus } from '@browser/shared';
import { isDangerousFilename, sanitizeFilename, uniquePath } from '@browser/security-engine';
import type { Services } from './services.js';

/** Suffix of a held executable. The file cannot be started by a double click until the user confirms it. */
const HOLD_SUFFIX = '.unconfirmed';

interface ActiveDownload {
  entry: DownloadEntry;
  item: DownloadItem;
  persistent: boolean;
  scope: BrowsingScope;
  webContentsId: number | null;
  lastBytes: number;
  lastTime: number;
  speed: number;
}

/** A dangerous download that finished (or is still running) but has not been confirmed yet. */
interface HeldDownload {
  entry: DownloadEntry;
  persistent: boolean;
  scope: BrowsingScope;
  tempPath: string;
  directory: string;
  sourceUrl: string;
  finished: boolean;
  /** User already chose "keep" while the transfer was still running. */
  confirmed: boolean;
}

/** A file of an unfinished or unconfirmed download that could not be removed (diagnostics). */
export interface CleanupFailure {
  path: string;
  purpose: string;
  code: string;
  message: string;
}

/** Ended state an open entry gets when its transfer can no longer continue. */
function closedStatus(entry: DownloadEntry): DownloadStatus {
  return entry.status === 'awaiting-confirmation' || entry.path.endsWith(HOLD_SUFFIX) ? 'cancelled' : 'interrupted';
}

/** Marks a file as "downloaded from the Internet" so SmartScreen / Defender apply their checks. */
function ensureMarkOfTheWeb(path: string, sourceUrl: string): void {
  if (process.platform !== 'win32') return;
  const stream = `${path}:Zone.Identifier`;
  try {
    if (readFileSync(stream, 'utf8').includes('ZoneId=')) return;
  } catch {
    /* stream missing → write it */
  }
  try {
    const safeUrl = sourceUrl.startsWith('http') ? sourceUrl.replace(/[\r\n]/g, '').slice(0, 2000) : 'about:internet';
    writeFileSync(stream, `[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=${safeUrl}\r\n`);
  } catch {
    /* file system without alternate data streams (FAT, network share) */
  }
}

export class DownloadService {
  private readonly active = new Map<number, ActiveDownload>();
  private readonly held = new Map<number, HeldDownload>();
  /** Finished downloads from private windows – memory only, gone when the last private window closes. */
  private privateFinished: DownloadEntry[] = [];
  /** Browsing scope (private or onion) of every download that is kept in memory only. */
  private readonly scopeOfId = new Map<number, BrowsingScope>();
  private nextPrivateId = -1;
  private notifyTimer: NodeJS.Timeout | null = null;

  private shuttingDown = false;
  /** Files that could not be removed since the start (diagnostics; also written to the log). */
  readonly cleanupFailures: CleanupFailure[] = [];

  constructor(private readonly services: Services) {
    this.recoverAfterRestart();
  }

  /**
   * Removes a file that must not stay behind (partial download, unconfirmed executable).
   * Returns true when the file is gone. A failure – typically Windows holding the file open
   * (virus scanner, indexer) – is logged and recorded instead of interrupting the caller.
   */
  private removeFile(path: string, purpose: string): boolean {
    if (!path) return true;
    try {
      rmSync(path, { force: true });
      return true;
    } catch (error) {
      const failure: CleanupFailure = { path, purpose, code: (error as NodeJS.ErrnoException).code ?? 'unknown', message: error instanceof Error ? error.message : String(error) };
      if (this.cleanupFailures.length < 100) this.cleanupFailures.push(failure);
      console.warn(`[downloads] could not remove ${purpose} (${failure.code}): ${path}`);
      return false;
    }
  }

  /**
   * Entries that were still open when the browser last stopped (normal exit, crash or power loss),
   * found by their status however old they are. None of them can be continued, so the list must say
   * so and no half-written file may stay behind under the name of a finished download. Ended
   * downloads are not touched.
   *
   * A file that cannot be removed now keeps its entry open, so the next start tries again; until then
   * the list shows the entry as ended (see list()).
   */
  private recoverAfterRestart(): void {
    const now = Date.now();
    for (const entry of this.services.downloadStore.listOpen()) {
      const held = entry.status === 'awaiting-confirmation' || entry.path.endsWith(HOLD_SUFFIX);
      let removed = true;
      if (held) {
        // Never confirmed: the parked data is removed and the entry counts as cancelled.
        if (entry.path.endsWith(HOLD_SUFFIX)) removed = this.removeFile(entry.path, 'unconfirmed download');
      } else if (entry.path) {
        let incomplete = false;
        try {
          incomplete = existsSync(entry.path) && (entry.totalBytes <= 0 || statSync(entry.path).size < entry.totalBytes);
        } catch {
          incomplete = false;
        }
        if (incomplete) removed = this.removeFile(entry.path, 'partial download');
      }
      if (!removed) continue;
      this.services.downloadStore.update(entry.id, { status: held ? 'cancelled' : 'interrupted', receivedBytes: entry.receivedBytes, totalBytes: entry.totalBytes, endedAt: entry.endedAt ?? now });
    }
  }

  /**
   * Browser is quitting: running transfers are stopped in an orderly way (Chromium removes its
   * partial files) and recorded as interrupted; unconfirmed executables are removed. Every download
   * is handled on its own – one file Windows will not let go must not stop the others (nor the rest
   * of the shutdown). Such an entry stays open in the database; the next start removes the file.
   */
  shutdown(): void {
    this.shuttingDown = true;
    const now = Date.now();
    const done = new Set<number>();
    for (const record of [...this.active.values()]) {
      done.add(record.entry.id);
      const { entry } = record;
      const heldRecord = this.held.get(entry.id);
      try {
        entry.receivedBytes = record.item.getReceivedBytes();
        record.item.cancel();
      } catch {
        /* already finished */
      }
      const partial = record.item.getSavePath() || entry.path;
      const removed = this.removeFile(partial, heldRecord ? 'unconfirmed download' : 'partial download');
      entry.endedAt = now;
      // Not removed: keep the open status in the database (the next start finishes the cleanup).
      if (removed) entry.status = heldRecord && !heldRecord.confirmed ? 'cancelled' : 'interrupted';
      else if (heldRecord && !heldRecord.confirmed) entry.status = 'awaiting-confirmation';
      else entry.status = 'progressing';
      this.persistSafely(record);
    }
    this.active.clear();
    for (const heldRecord of this.held.values()) {
      if (done.has(heldRecord.entry.id)) continue;
      const removed = this.removeFile(heldRecord.tempPath, 'unconfirmed download');
      if (removed && heldRecord.entry.status === 'awaiting-confirmation') {
        heldRecord.entry.status = 'cancelled';
        heldRecord.entry.endedAt = now;
        this.persistSafely(heldRecord);
      }
    }
    this.held.clear();
  }

  /** persist() for the shutdown: a database error for one entry is logged and does not stop the others. */
  private persistSafely(record: { entry: DownloadEntry; persistent: boolean }): void {
    try {
      this.persist(record);
    } catch (error) {
      console.error(`[downloads] could not record the final state of download ${record.entry.id}`, error);
    }
  }

  downloadDirectory(): string {
    const configured = this.services.settings.get().downloads.directory;
    const dir = configured || app.getPath('downloads');
    try {
      mkdirSync(dir, { recursive: true });
      return dir;
    } catch {
      return app.getPath('downloads');
    }
  }

  install(session: Session, scope: BrowsingScope): void {
    session.on('will-download', (_event, item, webContents) => this.onWillDownload(item, webContents, scope));
  }

  private persist(record: { entry: DownloadEntry; persistent: boolean }): void {
    const { entry } = record;
    if (record.persistent) {
      this.services.downloadStore.update(entry.id, { status: entry.status, receivedBytes: entry.receivedBytes, totalBytes: entry.totalBytes, endedAt: entry.endedAt, path: entry.path, filename: entry.filename });
    } else if (!this.privateFinished.includes(entry) && entry.status !== 'progressing' && entry.status !== 'paused') {
      this.privateFinished.unshift(entry);
    }
  }

  private onWillDownload(item: DownloadItem, webContents: WebContents | undefined, scope: BrowsingScope): void {
    const isPrivate = scope !== 'normal';
    const settings = this.services.settings.get();
    const filename = sanitizeFilename(item.getFilename());
    const dangerous = isDangerousFilename(filename);
    const hold = dangerous && settings.downloads.warnExecutables;
    const dir = this.downloadDirectory();
    const url = item.getURL();
    let path = '';
    if (hold) {
      // Executables are written under a neutral name and only get their real name after explicit confirmation.
      path = uniquePath(dir, `${filename}${HOLD_SUFFIX}`, existsSync);
      item.setSavePath(path);
    } else if (settings.downloads.askWhereToSave) {
      item.setSaveDialogOptions({ defaultPath: uniquePath(dir, filename, existsSync) });
    } else {
      path = uniquePath(dir, filename, existsSync);
      item.setSavePath(path);
    }
    const entry: DownloadEntry = {
      id: 0,
      url: url.startsWith('data:') ? 'data:' : url.slice(0, 2000),
      sourceHost: hostnameOf(webContents?.getURL() ?? '') || hostnameOf(url),
      filename,
      path,
      mime: item.getMimeType().slice(0, 200),
      totalBytes: item.getTotalBytes(),
      receivedBytes: 0,
      status: hold ? 'awaiting-confirmation' : 'progressing',
      dangerous,
      startedAt: Date.now(),
      endedAt: null,
    };
    entry.id = isPrivate ? this.nextPrivateId-- : this.services.downloadStore.insert(entry);
    if (isPrivate) this.scopeOfId.set(entry.id, scope);
    const record: ActiveDownload = { entry, item, persistent: !isPrivate, scope, webContentsId: webContents?.id ?? null, lastBytes: 0, lastTime: Date.now(), speed: 0 };
    this.active.set(entry.id, record);
    if (hold) this.held.set(entry.id, { entry, persistent: !isPrivate, scope, tempPath: path, directory: dir, sourceUrl: url, finished: false, confirmed: false });

    item.on('updated', (_e, state) => {
      const now = Date.now();
      const received = item.getReceivedBytes();
      const elapsed = (now - record.lastTime) / 1000;
      if (elapsed >= 0.5) {
        const instant = (received - record.lastBytes) / elapsed;
        record.speed = record.speed === 0 ? instant : record.speed * 0.7 + instant * 0.3;
        record.lastBytes = received;
        record.lastTime = now;
      }
      entry.receivedBytes = received;
      entry.totalBytes = item.getTotalBytes();
      if (!entry.path && !hold) {
        // Path chosen in the save dialog: record it right away, so a crash does not leave an unknown partial file.
        const chosen = item.getSavePath();
        if (chosen) {
          entry.path = chosen;
          entry.filename = basename(chosen);
          if (record.persistent) this.persist(record);
        }
      }
      if (entry.status !== 'awaiting-confirmation') entry.status = state === 'interrupted' ? 'interrupted' : item.isPaused() ? 'paused' : 'progressing';
      this.notify();
    });

    item.once('done', (_e, state) => {
      // During shutdown the final state was already recorded by shutdown().
      if (this.shuttingDown) return;
      this.active.delete(entry.id);
      entry.receivedBytes = item.getReceivedBytes();
      entry.totalBytes = item.getTotalBytes() || entry.receivedBytes;
      const heldRecord = this.held.get(entry.id);
      if (heldRecord) {
        if (state !== 'completed') {
          this.held.delete(entry.id);
          this.removeFile(heldRecord.tempPath, 'unconfirmed download');
          entry.status = state === 'cancelled' ? 'cancelled' : 'interrupted';
          entry.endedAt = Date.now();
        } else {
          heldRecord.finished = true;
          ensureMarkOfTheWeb(heldRecord.tempPath, url);
          if (heldRecord.confirmed) this.release(heldRecord);
        }
        this.persist(record);
        this.notify(true);
        return;
      }
      const finalPath = item.getSavePath() || entry.path;
      entry.path = finalPath;
      entry.filename = finalPath ? basename(finalPath) : entry.filename;
      entry.status = (state === 'completed' ? 'completed' : state === 'cancelled' ? 'cancelled' : 'interrupted') as DownloadStatus;
      entry.endedAt = Date.now();
      if (state === 'completed' && finalPath) ensureMarkOfTheWeb(finalPath, url);
      this.persist(record);
      this.notify(true);
    });
    this.notify(true);
  }

  /** Gives a confirmed, completely downloaded file its real name. */
  private release(heldRecord: HeldDownload): void {
    const { entry } = heldRecord;
    this.held.delete(entry.id);
    try {
      const finalPath = uniquePath(heldRecord.directory, entry.filename, existsSync);
      renameSync(heldRecord.tempPath, finalPath);
      ensureMarkOfTheWeb(finalPath, heldRecord.sourceUrl);
      entry.path = finalPath;
      entry.filename = basename(finalPath);
      entry.status = 'completed';
    } catch (error) {
      // The confirmed data stays under its neutral name; the user can still find it via "show in folder".
      console.warn(`[downloads] could not give the confirmed download its name (${(error as NodeJS.ErrnoException).code ?? 'unknown'}): ${heldRecord.tempPath}`);
      entry.status = 'interrupted';
    }
    entry.endedAt = Date.now();
  }

  private live(record: ActiveDownload): DownloadEntry {
    const { entry, item, speed } = record;
    const remaining = entry.totalBytes > 0 && speed > 0 ? Math.max(0, Math.round((entry.totalBytes - entry.receivedBytes) / speed)) : null;
    return { ...entry, bytesPerSecond: Math.round(item.isPaused() ? 0 : speed), secondsRemaining: item.isPaused() ? null : remaining, canResume: item.canResume() };
  }

  /** Downloads a window of `scope` may see: the stored ones plus the in-memory ones of its own scope. */
  list(scope: BrowsingScope): DownloadEntry[] {
    const stored = this.services.downloadStore.list().map((e) => {
      const active = this.active.get(e.id);
      if (active) return this.live(active);
      const heldEntry = this.held.get(e.id)?.entry;
      if (heldEntry) return heldEntry;
      // Still "open" in the database without a transfer in this session: left from an earlier run
      // whose file could not be removed yet. It is not running – show how it ended.
      if (OPEN_DOWNLOAD_STATUSES.includes(e.status)) return { ...e, status: closedStatus(e) };
      return e;
    });
    if (scope === 'normal') return stored;
    const privateActive = [...this.active.values()].filter((r) => !r.persistent && r.scope === scope).map((r) => this.live(r));
    const privateHeld = [...this.held.values()].filter((h) => !h.persistent && h.scope === scope && h.finished && !this.privateFinished.includes(h.entry)).map((h) => h.entry);
    const finished = this.privateFinished.filter((e) => this.scopeOfId.get(e.id) === scope);
    return [...privateActive, ...privateHeld, ...finished, ...stored].sort((a, b) => b.startedAt - a.startedAt);
  }

  hasActiveDownloads(webContentsId: number): boolean {
    for (const record of this.active.values()) if (record.webContentsId === webContentsId) return true;
    return false;
  }
  activeCount(): number {
    return this.active.size;
  }

  action(id: number, action: DownloadAction): void {
    const record = this.active.get(id);
    const heldRecord = this.held.get(id);
    const entry = record?.entry ?? heldRecord?.entry ?? (id < 0 ? (this.privateFinished.find((e) => e.id === id) ?? null) : this.services.downloadStore.get(id));
    if (!entry) return;
    switch (action) {
      case 'pause':
        record?.item.pause();
        break;
      case 'resume':
        if (record?.item.canResume()) record.item.resume();
        break;
      case 'keep':
        if (!heldRecord) break;
        heldRecord.confirmed = true;
        if (heldRecord.finished) {
          this.release(heldRecord);
          this.persist(heldRecord);
        } else {
          entry.status = 'progressing';
        }
        break;
      case 'cancel':
      case 'discard':
      case 'remove':
        if (record) {
          record.item.cancel();
        } else if (heldRecord) {
          this.held.delete(id);
          this.removeFile(heldRecord.tempPath, 'unconfirmed download');
          entry.status = 'cancelled';
          entry.endedAt = Date.now();
          this.persist(heldRecord);
        }
        if (action === 'remove') {
          if (id < 0) this.privateFinished = this.privateFinished.filter((e) => e.id !== id);
          else this.services.downloadStore.remove(id);
        }
        break;
      case 'open':
        // Only ever on an explicit click; the operating system applies its own checks (Mark of the Web).
        if (entry.status === 'completed' && entry.path && existsSync(entry.path)) void shell.openPath(entry.path);
        break;
      case 'show':
        if (entry.path && existsSync(entry.path)) shell.showItemInFolder(entry.path);
        else if (entry.path && existsSync(dirname(entry.path))) void shell.openPath(dirname(entry.path));
        break;
    }
    this.notify(true);
  }

  clearFinished(): void {
    this.services.downloadStore.clearFinished();
    this.privateFinished = this.privateFinished.filter((e) => this.held.has(e.id));
    this.notify(true);
  }

  /** Called when the last window of a private or onion scope closed. Its unfinished and unconfirmed downloads are removed. */
  clearScope(scope: Exclude<BrowsingScope, 'normal'>): void {
    for (const record of this.active.values()) {
      if (record.persistent || record.scope !== scope) continue;
      const partial = record.item.getSavePath();
      try {
        record.item.cancel();
      } catch {
        /* already finished */
      }
      this.removeFile(partial, 'partial private download');
    }
    for (const [id, heldRecord] of this.held) {
      if (heldRecord.persistent || heldRecord.scope !== scope) continue;
      this.held.delete(id);
      this.removeFile(heldRecord.tempPath, 'unconfirmed private download');
    }
    this.privateFinished = this.privateFinished.filter((e) => this.scopeOfId.get(e.id) !== scope);
    for (const [id, owner] of [...this.scopeOfId]) if (owner === scope && !this.active.has(id) && !this.held.has(id)) this.scopeOfId.delete(id);
    this.notify(true);
  }

  private notify(immediate = false): void {
    if (immediate) {
      if (this.notifyTimer) clearTimeout(this.notifyTimer);
      this.notifyTimer = null;
      this.services.windows.broadcastDownloads();
      return;
    }
    if (this.notifyTimer) return;
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null;
      this.services.windows.broadcastDownloads();
    }, 500);
  }
}
