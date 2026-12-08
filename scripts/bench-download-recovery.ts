// Start-up cost of finding downloads that were still open when the browser stopped:
// previous approach (load the 5,000 newest rows, filter in JavaScript) against the status query.
//   node scripts/run-ts.mjs scripts/bench-download-recovery.ts [rows] [rounds]
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { AppDatabase, DownloadStore, OPEN_DOWNLOAD_STATUSES } from '../packages/database/src/index';

const rows = Number(process.argv[2] ?? 5000);
const rounds = Number(process.argv[3] ?? 30);
const dir = mkdtempSync(join(tmpdir(), 'bench-downloads-'));
const { db } = AppDatabase.open(join(dir, 'browser.db'));
const store = new DownloadStore(db);
db.transaction(() => {
  for (let i = 0; i < rows; i++) {
    store.insert({ url: `https://files.example/f${i}.zip`, sourceHost: 'files.example', filename: `f${i}.zip`, path: `C:/Users/x/Downloads/f${i}.zip`, mime: 'application/zip', totalBytes: 1000 + i, receivedBytes: 1000 + i, status: i % 500 === 0 ? 'progressing' : 'completed', dangerous: false, startedAt: i, endedAt: i + 1 });
  }
});
const measure = (fn: () => number) => {
  const v: number[] = [];
  let found = 0;
  for (let i = 0; i < rounds; i++) {
    const t = performance.now();
    found = fn();
    v.push(performance.now() - t);
  }
  v.sort((a, b) => a - b);
  return { medianMs: +v[Math.floor(v.length / 2)].toFixed(2), minMs: +v[0].toFixed(2), maxMs: +v[v.length - 1].toFixed(2), found };
};
const before = measure(() => store.list(5000).filter((e) => OPEN_DOWNLOAD_STATUSES.includes(e.status)).length);
const after = measure(() => store.listOpen().length);
console.log(JSON.stringify({ rows, rounds, openEntries: Math.ceil(rows / 500), before, after }));
db.close();
rmSync(dir, { recursive: true, force: true });
