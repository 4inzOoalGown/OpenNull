import { open } from 'node:fs/promises';

/** Upper bounds for files the user imports (they are read completely into memory). */
export const IMPORT_LIMITS = { bookmarksHtml: 50 * 1024 * 1024, dataExport: 50 * 1024 * 1024 } as const;

/**
 * Reads a text file the user picked, refusing it *before* reading when it is larger than `maxBytes`.
 * Reading first and checking afterwards would load an arbitrarily large file into the browser process.
 * Never reads more than `maxBytes + 1` bytes, also when the file grows while it is being read.
 */
export async function readTextFileLimited(path: string, maxBytes: number): Promise<string> {
  const handle = await open(path, 'r');
  try {
    const { size } = await handle.stat();
    if (size > maxBytes) throw new Error('file too large');
    const buffer = Buffer.alloc(Math.min(size, maxBytes) + 1);
    let filled = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
      if (filled > maxBytes) throw new Error('file too large');
      if (filled === buffer.length) break;
    }
    return buffer.subarray(0, filled).toString('utf8');
  } finally {
    await handle.close();
  }
}
