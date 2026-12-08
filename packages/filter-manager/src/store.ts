import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, copyFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export interface ListMeta {
  lastUpdated: number | null;
  lastChecked: number | null;
  version: string | null;
  bytes: number;
  rules: number;
  sha256: string | null;
  etag: string | null;
  error: string | null;
  networkFilters: number;
  cosmeticFilters: number;
  unsupported: number;
  /** Rules dropped because this list is not allowed to use them (scriptlets that need trust). */
  rejected: number;
}

export interface EngineMeta {
  key: string;
  /** Which lists and user rules were enabled (independent of their contents). */
  configKey?: string;
  compiledAt: number;
  compileMs: number;
  networkFilters: number;
  cosmeticFilters: number;
  customRuleCount: number;
  customRulesRejected?: number;
}

export interface StoreMeta {
  lists: Record<string, ListMeta>;
  engine: EngineMeta | null;
  lastUpdate: number | null;
}

export const emptyListMeta = (): ListMeta => ({
  lastUpdated: null, lastChecked: null, version: null, bytes: 0, rules: 0, sha256: null, etag: null, error: null, networkFilters: 0, cosmeticFilters: 0, unsupported: 0, rejected: 0,
});

/** `blocklist` is the compact malware/phishing matcher; the other three are filter engines. */
export type EngineKind = 'content' | 'tracker' | 'security' | 'blocklist';
export const ENGINE_KINDS: readonly EngineKind[] = ['content', 'tracker', 'security', 'blocklist'];
const SAFE_ID = /^[a-z0-9_-]{1,64}$/;

export const sha256 = (text: string | Uint8Array): string => createHash('sha256').update(text).digest('hex');

/** On-disk cache: raw list texts (current + previous version), metadata and compiled engines. */
export class FilterStore {
  private readonly listDir: string;
  private readonly metaFile: string;

  constructor(readonly dir: string) {
    this.listDir = join(dir, 'lists');
    this.metaFile = join(dir, 'meta.json');
    mkdirSync(this.listDir, { recursive: true });
  }

  private listPath(id: string, previous = false): string {
    if (!SAFE_ID.test(id)) throw new Error(`invalid list id: ${id}`);
    return join(this.listDir, `${id}${previous ? '.prev' : ''}.txt`);
  }

  enginePath(kind: EngineKind): string {
    return join(this.dir, `engine-${kind}.bin`);
  }

  readMeta(): StoreMeta {
    try {
      const parsed = JSON.parse(readFileSync(this.metaFile, 'utf8')) as Partial<StoreMeta>;
      const lists: Record<string, ListMeta> = {};
      if (parsed.lists && typeof parsed.lists === 'object') {
        for (const [id, meta] of Object.entries(parsed.lists)) if (SAFE_ID.test(id)) lists[id] = { ...emptyListMeta(), ...meta };
      }
      return { lists, engine: parsed.engine ?? null, lastUpdate: typeof parsed.lastUpdate === 'number' ? parsed.lastUpdate : null };
    } catch {
      return { lists: {}, engine: null, lastUpdate: null };
    }
  }

  writeMeta(meta: StoreMeta): void {
    this.atomicWrite(this.metaFile, JSON.stringify(meta, null, 1));
  }

  private atomicWrite(file: string, data: string | Uint8Array): void {
    const tmp = `${file}.tmp-${process.pid}`;
    writeFileSync(tmp, data);
    renameSync(tmp, file);
  }

  hasList(id: string): boolean {
    return existsSync(this.listPath(id));
  }
  hasPrevious(id: string): boolean {
    return existsSync(this.listPath(id, true));
  }
  readList(id: string): string | null {
    try {
      return readFileSync(this.listPath(id), 'utf8');
    } catch {
      return null;
    }
  }
  /** Stores a new version and keeps the replaced one as rollback copy. */
  writeList(id: string, text: string): void {
    const current = this.listPath(id);
    if (existsSync(current)) copyFileSync(current, this.listPath(id, true));
    this.atomicWrite(current, text);
  }
  /** Swaps current and previous version. Returns false when there is nothing to restore. */
  restorePrevious(id: string): boolean {
    const current = this.listPath(id);
    const previous = this.listPath(id, true);
    if (!existsSync(previous)) return false;
    const swap = `${current}.swap`;
    if (existsSync(current)) renameSync(current, swap);
    renameSync(previous, current);
    if (existsSync(swap)) renameSync(swap, previous);
    return true;
  }
  /** Bytes of the current version of a list, or null. */
  readListBytes(id: string): Uint8Array | null {
    try {
      return readFileSync(this.listPath(id));
    } catch {
      return null;
    }
  }
  removeList(id: string): void {
    rmSync(this.listPath(id), { force: true });
    rmSync(this.listPath(id, true), { force: true });
  }

  readEngine(kind: EngineKind): Uint8Array | null {
    try {
      return readFileSync(this.enginePath(kind));
    } catch {
      return null;
    }
  }
  hasEngine(kind: EngineKind): boolean {
    return existsSync(this.enginePath(kind));
  }
  writeEngine(kind: EngineKind, bytes: Uint8Array): void {
    this.atomicWrite(this.enginePath(kind), bytes);
  }
  /** Forgets the compiled engines (damaged files): the next update cycle compiles them again from the lists. */
  clearEngines(): void {
    for (const kind of ENGINE_KINDS) rmSync(this.enginePath(kind), { force: true });
    const meta = this.readMeta();
    if (meta.engine) {
      meta.engine = null;
      this.writeMeta(meta);
    }
  }
  engineBytes(): number {
    let total = 0;
    for (const kind of ENGINE_KINDS) {
      try {
        total += statSync(this.enginePath(kind)).size;
      } catch {
        /* not compiled yet */
      }
    }
    return total;
  }
}
