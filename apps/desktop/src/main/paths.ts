import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** Bundles live in dist/<kind>/…; every entry point sits exactly one level below dist. */
const DIST = join(__dirname, '..');

/**
 * Filter baseline data (large, outside the application archive).
 * Packaged: <install dir>/resources/baseline. Development: apps/desktop/baseline (created by `npm run baseline`).
 */
function baselineDataDir(): string {
  const packaged = typeof process.resourcesPath === 'string' ? join(process.resourcesPath, 'baseline') : '';
  if (packaged && existsSync(packaged)) return packaged;
  return join(DIST, '..', 'baseline');
}

/**
 * Tor (OpenNull Onion): the official Tor Expert Bundle, unpacked (tor/tor.exe, data/geoip*).
 * Packaged: <install dir>/resources/tor. Development: apps/desktop/vendor/tor (created by `npm run fetch-tor`).
 */
function torDir(): string {
  const packaged = typeof process.resourcesPath === 'string' ? join(process.resourcesPath, 'tor') : '';
  if (packaged && existsSync(packaged)) return packaged;
  return join(DIST, '..', 'vendor', 'tor');
}

export const PATHS = {
  rendererDir: join(DIST, 'renderer'),
  contentPreload: join(DIST, 'preload', 'content.cjs'),
  internalPreload: join(DIST, 'preload', 'internal.cjs'),
  filterWorker: join(DIST, 'main', 'filter-worker.cjs'),
  /** Scriptlet library; inside the application archive, verified by hash before use. */
  scriptletLibrary: join(DIST, 'assets', 'scriptlets.json'),
  /** Baseline manifest; inside the application archive, i.e. covered by its integrity check. */
  baselineManifest: join(DIST, 'assets', 'baseline-manifest.json'),
  baselineData: baselineDataDir(),
  /** Cookie dialog rules (DuckDuckGo autoconsent, compact format); inside the application archive. */
  consentRules: join(DIST, 'assets', 'autoconsent-rules.json'),
  torDir: torDir(),
} as const;
