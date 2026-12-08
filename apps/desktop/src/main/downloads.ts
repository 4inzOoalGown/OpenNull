import { app, shell, type DownloadItem, type Session, type WebContents } from 'electron';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { hostnameOf, type DownloadAction, type DownloadEntry, type DownloadStatus } from '@browser/shared';
import { isDangerousFilename, sanitizeFilename, uniquePath } from '@browser/security-engine';
import type { Services } from './services.js';

/** Suffix of a held executable. The file cannot be started by a double click until the user confirms it. */
const HOLD_SUFFIX = '.unconfirmed';

interface ActiveDownload {
  entry: DownloadEntry;
  item: DownloadItem;
  persistent: boolean;
  webContentsId: number | null;
  lastBytes: number;
  lastTime: number;
  speed: number;
}

/** A dangerous download that finished (or is still running) but has not been confirmed yet. */
interface HeldDownload {
  entry: DownloadEntry;
  persistent: boolean;
  tempPath: string;
  directory: string;
  sourceUrl: string;
  finished: boolean;
  /** User already chose "keep" while the transfer was still running. */
  confirmed: boolean;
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
  private nextPrivateId = -1;
  private notifyTimer: NodeJS.Timeout | null = null;

  private shuttingDown = false;

  constructor(private readonly services: Services) {
    this.recoverAfterRestart();
  }

  /**
   * Entries that were still open when the browser last stopped (normal exit, crash or power loss).
   * None of them can be continued, so the list must say so and no half-written file may stay
   * behind under the name of a finished download.
   */
  private recoverAfterRestart(): void {
    const now = Date.now();
    for (const entry of this.services.downloadStore.list(5000)) {
      if (entry.status !== 'progressing' && entry.status !== 'paused' && entry.status !== 'awaiting-confirmation') continue;
      const held = entry.status === 'awaiting-confirmation' || entry.path.endsWith(HOLD_SUFFIX);
      try {
        if (held) {
          // Never confirmed: the parked data is removed and the entry counts as cancelled.
          if (entry.path.endsWith(HOLD_SUFFIX)) rmSync(entry.path, { force: true });
        } else if (entry.path && existsSync(entry.path) && (entry.totalBytes <= 0 || statSync(entry.path).size < entry.totalBytes)) {
          rmSync(entry.path, { force: true });
        }
      } catch {
        /* file is locked or already gone */
      }
      this.services.downloadStore.update(entry.id, { status: held ? 'cancelled' : 'interrupted', receivedBytes: entry.receivedBytes, totalBytes: entry.totalBytes, endedAt: entry.endedAt ?? now });
    }
  }

  /**
   * Browser is quitting: running transfers are stopped in an orderly way (Chromium removes
   * its partial files) and recorded as interrupted; unconfirmed executables are removed.
   */
  shutdown(): void {
    this.shuttingDown = true;
    const now = Date.now();
    for (const record of [...this.active.values()]) {
      const heldRecord = this.held.get(record.entry.id);
      record.entry.status = heldRecord && !heldRecord.confirmed ? 'cancelled' : 'interrupted';
      record.entry.endedAt = now;
      record.entry.receivedBytes = record.item.getReceivedBytes();
      if (record.persistent) this.persist(record);
      const partial = record.item.getSavePath();
      try {
        record.item.cancel();
        if (partial) rmSync(partial, { force: true });
      } catch {
        /* already finished */
      }
    }
    this.active.clear();
    for (const heldRecord of this.held.values()) {
      rmSync(heldRecord.tempPath, { force: true });
      if (heldRecord.entry.status === 'awaiting-confirmation') {
        heldRecord.entry.status = 'cancelled';
        heldRecord.entry.endedAt = now;
        if (heldRecord.persistent) this.persist(heldRecord);
      }
    }
    this.held.clear();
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

  install(session: Session, isPrivate: boolean): void {
    session.on('will-download', (_event, item, webContents) => this.onWillDownload(item, webContents, isPrivate));
  }

  private persist(record: { entry: DownloadEntry; persistent: boolean }): void {
    const { entry } = record;
    if (record.persistent) {
      this.services.downloadStore.update(entry.id, { status: entry.status, receivedBytes: entry.receivedBytes, totalBytes: entry.totalBytes, endedAt: entry.endedAt, path: entry.path, filename: entry.filename });
    } else if (!this.privateFinished.includes(entry) && entry.status !== 'progressing' && entry.status !== 'paused') {
      this.privateFinished.unshift(entry);
    }
  }

  private onWillDownload(item: DownloadItem, webContents: WebContents | undefined, isPrivate: boolean): void {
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
    const record: ActiveDownload = { entry, item, persistent: !isPrivate, webContentsId: webContents?.id ?? null, lastBytes: 0, lastTime: Date.now(), speed: 0 };
    this.active.set(entry.id, record);
    if (hold) this.held.set(entry.id, { entry, persistent: !isPrivate, tempPath: path, directory: dir, sourceUrl: url, finished: false, confirmed: false });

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
          rmSync(heldRecord.tempPath, { force: true });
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
    } catch {
      entry.status = 'interrupted';
    }
    entry.endedAt = Date.now();
  }

  private live(record: ActiveDownload): DownloadEntry {
    const { entry, item, speed } = record;
    const remaining = entry.totalBytes > 0 && speed > 0 ? Math.max(0, Math.round((entry.totalBytes - entry.receivedBytes) / speed)) : null;
    return { ...entry, bytesPerSecond: Math.round(item.isPaused() ? 0 : speed), secondsRemaining: item.isPaused() ? null : remaining, canResume: item.canResume() };
  }

  list(includePrivate: boolean): DownloadEntry[] {
    const stored = this.services.downloadStore.list().map((e) => {
      const active = this.active.get(e.id);
      if (active) return this.live(active);
      return this.held.get(e.id)?.entry ?? e;
    });
    if (!includePrivate) return stored;
    const privateActive = [...this.active.values()].filter((r) => !r.persistent).map((r) => this.live(r));
    const privateHeld = [...this.held.values()].filter((h) => !h.persistent && h.finished && !this.privateFinished.includes(h.entry)).map((h) => h.entry);
    return [...privateActive, ...privateHeld, ...this.privateFinished, ...stored].sort((a, b) => b.startedAt - a.startedAt);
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
          rmSync(heldRecord.tempPath, { force: true });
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

  /** Called when the last private window closed. Unfinished and unconfirmed private downloads are removed. */
  clearPrivate(): void {
    for (const record of this.active.values()) {
      if (record.persistent) continue;
      const partial = record.item.getSavePath();
      record.item.cancel();
      if (partial) rmSync(partial, { force: true });
    }
    for (const [id, heldRecord] of this.held) {
      if (heldRecord.persistent) continue;
      this.held.delete(id);
      rmSync(heldRecord.tempPath, { force: true });
    }
    this.privateFinished = [];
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
