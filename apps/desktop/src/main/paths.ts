import { join } from 'node:path';

/** Bundles live in dist/<kind>/…; every entry point sits exactly one level below dist. */
const DIST = join(__dirname, '..');
export const PATHS = {
  rendererDir: join(DIST, 'renderer'),
  contentPreload: join(DIST, 'preload', 'content.cjs'),
  internalPreload: join(DIST, 'preload', 'internal.cjs'),
  filterWorker: join(DIST, 'main', 'filter-worker.cjs'),
} as const;
