/**
 * Filter baseline: a snapshot of the filter lists and of the engines compiled
 * from them, shipped inside the installer. It makes the browser protect from
 * the very first request – before any list could be downloaded and without
 * network access to the list servers.
 *
 * Layout of a baseline directory:
 *   manifest.json              what is inside, with a SHA-256 for every file
 *   lists/<id>.txt.gz          the list texts exactly as published (the "source" of the engines)
 *   engine-<kind>.bin          engines compiled from the default lists
 *
 * Trust: the application reads the manifest from its own, integrity-protected
 * package and checks every data file against it before use. A baseline that
 * fails the check is ignored (the browser then holds web requests until it has
 * compiled engines from downloaded lists).
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzip, gzipSync } from 'node:zlib';
import { promisify } from 'node:util';
import type { EngineFactory } from '@browser/adblock-engine';
import type { FilterListDefinition } from './catalog.js';
import { computeEngineKey, type CompileRequest } from './compile.js';
import { ENGINE_KINDS, emptyListMeta, sha256, type EngineKind, type EngineMeta, type FilterStore } from './store.js';
import { validateListText } from './validate.js';

const gunzipAsync = promisify(gunzip);
export const BASELINE_FORMAT = 1;
const SAFE_ID = /^[a-z0-9_-]{1,64}$/;
const SHA256 = /^[0-9a-f]{64}$/;

export interface BaselineList {
  id: string;
  /** SHA-256 of the uncompressed list text. */
  sha256: string;
  bytes: number;
  rules: number;
  version: string | null;
  url: string;
  license: string;
}

export interface BaselineManifest {
  format: number;
  createdAt: number;
  engine: { name: string; version: string; meta: EngineMeta; scriptletsSha256: string | null };
  /** Lists the engines were compiled from, in order. */
  enabledLists: string[];
  lists: BaselineList[];
  engines: Record<EngineKind, { sha256: string; bytes: number }>;
}

export interface Baseline {
  dir: string;
  manifest: BaselineManifest;
}

export class BaselineIntegrityError extends Error {}

/** Writes a baseline from a store that holds the lists and freshly compiled engines. */
export function createBaseline(store: FilterStore, outDir: string, defs: readonly FilterListDefinition[], request: CompileRequest, factory: EngineFactory, scriptletsSha256: string | null): BaselineManifest {
  const meta = store.readMeta();
  const key = computeEngineKey(store, request, factory, scriptletsSha256);
  if (!meta.engine || meta.engine.key !== key) throw new Error('store has no engines for the requested configuration');
  mkdirSync(join(outDir, 'lists'), { recursive: true });
  const lists: BaselineList[] = [];
  for (const def of defs) {
    const text = store.readList(def.id);
    const entry = meta.lists[def.id];
    if (text === null || !entry) throw new Error(`list ${def.id} is missing in the store`);
    // mtime 0 keeps the archive identical for identical input.
    writeFileSync(join(outDir, 'lists', `${def.id}.txt.gz`), gzipSync(Buffer.from(text, 'utf8'), { level: 9 }));
    lists.push({ id: def.id, sha256: sha256(text), bytes: Buffer.byteLength(text, 'utf8'), rules: entry.rules, version: entry.version, url: def.url, license: def.license });
  }
  const engines = {} as BaselineManifest['engines'];
  for (const kind of ENGINE_KINDS) {
    const bytes = store.readEngine(kind);
    if (!bytes) throw new Error(`engine ${kind} is missing in the store`);
    copyFileSync(store.enginePath(kind), join(outDir, `engine-${kind}.bin`));
    engines[kind] = { sha256: sha256(bytes), bytes: bytes.byteLength };
  }
  const manifest: BaselineManifest = {
    format: BASELINE_FORMAT,
    createdAt: Date.now(),
    engine: { name: factory.name, version: factory.version, meta: meta.engine, scriptletsSha256 },
    enabledLists: request.lists.map((l) => l.id),
    lists,
    engines,
  };
  writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 1));
  return manifest;
}

function parseManifest(text: string): BaselineManifest {
  const m = JSON.parse(text) as Partial<BaselineManifest>;
  const fail = (reason: string): never => {
    throw new BaselineIntegrityError(`baseline manifest: ${reason}`);
  };
  if (typeof m !== 'object' || m === null || m.format !== BASELINE_FORMAT) fail('unknown format');
  if (typeof m.createdAt !== 'number' || !m.engine || typeof m.engine.version !== 'string' || typeof m.engine.name !== 'string' || !m.engine.meta || typeof m.engine.meta.key !== 'string') fail('engine description missing');
  if (!Array.isArray(m.enabledLists) || !m.enabledLists.every((id) => typeof id === 'string' && SAFE_ID.test(id))) fail('enabled lists malformed');
  if (!Array.isArray(m.lists)) fail('lists missing');
  for (const list of m.lists!) {
    if (!list || typeof list.id !== 'string' || !SAFE_ID.test(list.id) || typeof list.sha256 !== 'string' || !SHA256.test(list.sha256)) fail('list entry malformed');
  }
  for (const kind of ENGINE_KINDS) {
    const entry = m.engines?.[kind];
    if (!entry || typeof entry.sha256 !== 'string' || !SHA256.test(entry.sha256)) fail(`engine ${kind} missing`);
  }
  return m as BaselineManifest;
}

/**
 * `manifestPath` must come from a trusted place (the application package);
 * `dataDir` holds the files it describes. Returns null when no baseline was shipped.
 */
export function loadBaseline(manifestPath: string, dataDir: string): Baseline | null {
  if (!existsSync(manifestPath) || !existsSync(dataDir)) return null;
  return { dir: dataDir, manifest: parseManifest(readFileSync(manifestPath, 'utf8')) };
}

/** Engine bytes from the baseline, verified against the manifest. */
export function readBaselineEngine(baseline: Baseline, kind: EngineKind): Uint8Array {
  const bytes = readFileSync(join(baseline.dir, `engine-${kind}.bin`));
  if (sha256(bytes) !== baseline.manifest.engines[kind].sha256) throw new BaselineIntegrityError(`baseline engine "${kind}" does not match its manifest`);
  return bytes;
}

async function readBaselineList(baseline: Baseline, list: BaselineList): Promise<string> {
  const text = (await gunzipAsync(readFileSync(join(baseline.dir, 'lists', `${list.id}.txt.gz`)))).toString('utf8');
  if (sha256(text) !== list.sha256) throw new BaselineIntegrityError(`baseline list "${list.id}" does not match its manifest`);
  return text;
}

/**
 * Copies baseline lists into the profile's store. With `onlyMissing` only lists
 * the store does not have yet are written (first start); without it every
 * baseline list replaces the current version (reset to the shipped state – the
 * replaced versions stay available for rollback).
 *
 * When the store then describes exactly the configuration the baseline engines
 * were compiled for, those engines are taken over as well, so nothing has to be compiled.
 */
export async function seedStoreFromBaseline(
  store: FilterStore,
  baseline: Baseline,
  options: { onlyMissing: boolean; request: CompileRequest; factory: EngineFactory; scriptletsSha256: string | null },
): Promise<{ seeded: string[]; enginesAdopted: boolean }> {
  const seeded: string[] = [];
  for (const list of baseline.manifest.lists) {
    if (options.onlyMissing && store.hasList(list.id)) continue;
    if (!options.onlyMissing && store.readMeta().lists[list.id]?.sha256 === list.sha256 && store.hasList(list.id)) continue;
    const text = await readBaselineList(baseline, list);
    const validation = validateListText(text, null);
    if (!validation.ok) throw new BaselineIntegrityError(`baseline list "${list.id}": ${validation.reason}`);
    store.writeList(list.id, text);
    const meta = store.readMeta();
    meta.lists[list.id] = {
      ...emptyListMeta(),
      // lastChecked stays empty so the regular update looks for a newer version right away.
      lastUpdated: baseline.manifest.createdAt, version: validation.version, rules: validation.lines, bytes: Buffer.byteLength(text, 'utf8'), sha256: list.sha256,
    };
    store.writeMeta(meta);
    seeded.push(list.id);
  }
  let enginesAdopted = false;
  const { manifest } = baseline;
  const key = computeEngineKey(store, options.request, options.factory, options.scriptletsSha256);
  if (key === manifest.engine.meta.key && manifest.engine.version === options.factory.version && store.readMeta().engine?.key !== key) {
    for (const kind of ENGINE_KINDS) store.writeEngine(kind, readBaselineEngine(baseline, kind));
    const meta = store.readMeta();
    meta.engine = manifest.engine.meta;
    store.writeMeta(meta);
    enginesAdopted = true;
  }
  return { seeded, enginesAdopted };
}
