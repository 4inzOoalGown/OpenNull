// Download manager: what the browser leaves behind when it quits or crashes.
// The real DownloadService runs against a real database; Electron's DownloadItem is replaced by a
// small stand-in that writes the partial file, and file deletion can be made to fail on purpose.
import * as fs from 'node:fs';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppDatabase, DownloadStore } from '@browser/database';
import { DEFAULT_SETTINGS, type DownloadEntry } from '@browser/shared';

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() }, shell: { openPath: async () => '', showItemInFolder: () => undefined } }));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, rmSync: vi.fn(actual.rmSync) };
});

const { DownloadService } = await import('../../apps/desktop/src/main/downloads.js');
const { runShutdownSteps } = await import('../../apps/desktop/src/main/shutdown-steps.js');
const realRmSync = (await vi.importActual<typeof import('node:fs')>('node:fs')).rmSync;

/** Makes deleting exactly these paths fail like a file Windows holds open. */
function lockFiles(paths: string[]): void {
  vi.mocked(fs.rmSync).mockImplementation((path, options) => {
    if (paths.includes(String(path))) throw Object.assign(new Error(`EBUSY: resource busy or locked, unlink '${String(path)}'`), { code: 'EBUSY' });
    realRmSync(path, options);
  });
}
function unlockFiles(): void {
  vi.mocked(fs.rmSync).mockImplementation((path, options) => realRmSync(path, options));
}

interface FakeItem {
  emit(event: string, state: string): void;
  getSavePath(): string;
}
/** Stand-in for Electron's DownloadItem: the browser sets the save path, the "network" writes part of the file. */
function fakeItem(filename: string, received = 40, total = 100): FakeItem & Record<string, unknown> {
  const handlers: Record<string, ((event: unknown, state: string) => void)[]> = {};
  let savePath = '';
  return {
    getFilename: () => filename, getURL: () => `https://files.example/${filename}`, getMimeType: () => 'application/octet-stream',
    getTotalBytes: () => total, getReceivedBytes: () => received,
    setSavePath: (path: string) => {
      savePath = path;
      writeFileSync(path, 'x'.repeat(received));
    },
    getSavePath: () => savePath, setSaveDialogOptions: () => undefined,
    on: (event: string, cb: (e: unknown, s: string) => void) => (handlers[event] ??= []).push(cb),
    once: (event: string, cb: (e: unknown, s: string) => void) => (handlers[event] ??= []).push(cb),
    emit: (event: string, state: string) => handlers[event]?.forEach((cb) => cb({}, state)),
    cancel: () => undefined, pause: () => undefined, resume: () => undefined, isPaused: () => false, canResume: () => false,
  };
}

let dir: string;
let db: AppDatabase;
let store: DownloadStore;
let warn: ReturnType<typeof vi.spyOn>;

function services() {
  const settings = { ...DEFAULT_SETTINGS, downloads: { directory: dir, askWhereToSave: false, warnExecutables: true } };
  return { downloadStore: store, settings: { get: () => settings }, windows: { broadcastDownloads: () => undefined } } as never;
}
/** A browser start: the download manager is created (recovery runs) and listens to a session. */
function start(): { service: InstanceType<typeof DownloadService>; download: (item: Record<string, unknown>) => void } {
  const service = new DownloadService(services());
  let listener: ((event: unknown, item: unknown, webContents: unknown) => void) | null = null;
  service.install({ on: (_name: string, cb: typeof listener) => (listener = cb) } as never, 'normal');
  return { service, download: (item) => listener!({}, item, undefined) };
}
const byName = (name: string): DownloadEntry => store.list(10_000).find((e) => e.filename === name)!;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'browser-downloads-'));
  db = AppDatabase.open(join(dir, 'browser.db')).db;
  store = new DownloadStore(db);
  unlockFiles();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  warn.mockRestore();
  unlockFiles();
  if (db.isOpen) db.close();
  realRmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe('downloads: shutdown with a file Windows will not let go (DL-001)', () => {
  it('cleans up every other download, keeps the stuck one for the next start, and the session is still saved', () => {
    const first = start();
    const stuck = fakeItem('setup.exe'); // executable: held under a neutral name until confirmed
    const partial = fakeItem('big.zip');
    const finishedUnconfirmed = fakeItem('tool.exe', 100, 100);
    first.download(stuck);
    first.download(partial);
    first.download(finishedUnconfirmed);
    finishedUnconfirmed.emit('done', 'completed');
    const stuckPath = stuck.getSavePath();
    expect(stuckPath.endsWith('setup.exe.unconfirmed')).toBe(true);
    lockFiles([stuckPath]);

    // The two steps of the real 'before-quit' handler: the session step must still run.
    const sessionSaved = vi.fn();
    const failedSteps = runShutdownSteps([['downloads', () => first.service.shutdown()], ['session', sessionSaved]]);

    expect(failedSteps).toEqual([]);
    expect(sessionSaved).toHaveBeenCalledOnce();
    // The other downloads were cleaned up although the first one failed.
    expect(existsSync(partial.getSavePath())).toBe(false);
    expect(byName('big.zip').status).toBe('interrupted');
    expect(existsSync(finishedUnconfirmed.getSavePath())).toBe(false);
    expect(byName('tool.exe').status).toBe('cancelled');
    // The stuck file is reported with its cause, and its entry stays open for the next start.
    expect(existsSync(stuckPath)).toBe(true);
    expect(byName('setup.exe').status).toBe('awaiting-confirmation');
    expect(first.service.cleanupFailures).toEqual([expect.objectContaining({ path: stuckPath, purpose: 'unconfirmed download', code: 'EBUSY' })]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('EBUSY'));

    // Next start, file still locked: nothing is lost, the list does not claim it is running.
    const second = start();
    expect(existsSync(stuckPath)).toBe(true);
    expect(byName('setup.exe').status).toBe('awaiting-confirmation');
    expect(second.service.list('normal').find((e) => e.filename === 'setup.exe')?.status).toBe('cancelled');
    second.service.shutdown();

    // Start after the lock was released: the leftover is removed and the entry is closed.
    unlockFiles();
    start();
    expect(existsSync(stuckPath)).toBe(false);
    expect(byName('setup.exe').status).toBe('cancelled');
  });

  it('a failing step does not stop the following shutdown steps', () => {
    const log = vi.fn();
    const ran: string[] = [];
    const failed = runShutdownSteps(
      [
        ['downloads', () => { throw new Error('EBUSY'); }],
        ['session', () => ran.push('session')],
        ['database', () => ran.push('database')],
      ],
      log,
    );
    expect(failed).toEqual(['downloads']);
    expect(ran).toEqual(['session', 'database']);
    expect(log).toHaveBeenCalledWith('[shutdown] downloads failed', expect.any(Error));
  });
});

describe('downloads: recovery after a crash (DL-002)', () => {
  it('handles open entries older than the 5,000 newest downloads and leaves finished ones alone', () => {
    const file = (name: string, bytes: number) => {
      const path = join(dir, name);
      writeFileSync(path, 'x'.repeat(bytes));
      return path;
    };
    const base = { url: 'https://files.example/f', sourceHost: 'files.example', mime: '', dangerous: false, endedAt: null };
    // Old entries, as left by a crash long ago.
    const oldPartial = store.insert({ ...base, filename: 'old.iso', path: file('old.iso', 30), totalBytes: 100, receivedBytes: 30, status: 'progressing', startedAt: 1 });
    const oldPaused = store.insert({ ...base, filename: 'paused.iso', path: file('paused.iso', 10), totalBytes: 100, receivedBytes: 10, status: 'paused', startedAt: 2 });
    const oldHeld = store.insert({ ...base, filename: 'setup.exe', path: file('setup.exe.unconfirmed', 50), totalBytes: 100, receivedBytes: 50, status: 'awaiting-confirmation', dangerous: true, startedAt: 3 });
    // Finished downloads must keep file and status – also when the recorded size does not match the file.
    const oldDone = store.insert({ ...base, filename: 'report.pdf', path: file('report.pdf', 20), totalBytes: 0, receivedBytes: 20, status: 'completed', startedAt: 4, endedAt: 5 });
    const oldCancelled = store.insert({ ...base, filename: 'keep.txt', path: file('keep.txt', 5), totalBytes: 100, receivedBytes: 5, status: 'cancelled', startedAt: 6, endedAt: 7 });
    // 5,000 newer finished downloads push the open ones out of the newest 5,000.
    db.transaction(() => {
      for (let i = 0; i < 5000; i++) store.insert({ ...base, filename: `n${i}.bin`, path: join(dir, `n${i}.bin`), totalBytes: 1, receivedBytes: 1, status: 'completed', startedAt: 1000 + i, endedAt: 1001 + i });
    });
    const newest = new Set(store.list(5000).map((e) => e.id));
    expect([oldPartial, oldPaused, oldHeld].some((id) => newest.has(id))).toBe(false);

    start();

    expect(store.get(oldPartial)).toMatchObject({ status: 'interrupted' });
    expect(existsSync(join(dir, 'old.iso'))).toBe(false);
    expect(store.get(oldPaused)).toMatchObject({ status: 'interrupted' });
    expect(existsSync(join(dir, 'paused.iso'))).toBe(false);
    expect(store.get(oldHeld)).toMatchObject({ status: 'cancelled' });
    expect(existsSync(join(dir, 'setup.exe.unconfirmed'))).toBe(false);
    expect(store.get(oldDone)).toMatchObject({ status: 'completed', endedAt: 5 });
    expect(readFileSync(join(dir, 'report.pdf'), 'utf8')).toHaveLength(20);
    expect(store.get(oldCancelled)).toMatchObject({ status: 'cancelled' });
    expect(existsSync(join(dir, 'keep.txt'))).toBe(true);
    expect(store.listOpen()).toEqual([]);
  });

  it('keeps a complete file of an entry that was still marked as running', () => {
    const path = join(dir, 'whole.zip');
    writeFileSync(path, 'x'.repeat(100));
    const id = store.insert({ url: 'https://files.example/whole.zip', sourceHost: 'files.example', filename: 'whole.zip', path, mime: '', totalBytes: 100, receivedBytes: 100, status: 'progressing', dangerous: false, startedAt: 1, endedAt: null });
    start();
    expect(existsSync(path)).toBe(true);
    expect(store.get(id)?.status).toBe('interrupted');
  });
});
