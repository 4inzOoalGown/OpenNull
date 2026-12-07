import type { FilterListStatus } from '@browser/shared';
import type { FilterListDefinition } from './catalog.js';
import { RESOURCES_ID, RESOURCES_URL } from './catalog.js';
import { emptyListMeta, sha256, type FilterStore } from './store.js';
import { MAX_LIST_BYTES, validateListText } from './validate.js';

export type FetchTextResult = { notModified: true } | { notModified: false; text: string; etag: string | null };
export type FetchText = (url: string, options: { etag: string | null; maxBytes: number }) => Promise<FetchTextResult>;

type FetchLike = (url: string, init: { headers: Record<string, string>; signal: AbortSignal; redirect: 'follow'; credentials?: 'omit'; cache?: 'no-store' }) => Promise<{
  status: number;
  ok: boolean;
  headers: { get(name: string): string | null };
  body: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> } } | null;
}>;

/** Wraps a fetch implementation with an HTTPS-only policy, a timeout and a hard size limit while streaming. */
export function createTextFetcher(fetchImpl: FetchLike, timeoutMs = 60_000): FetchText {
  return async (url, { etag, maxBytes }) => {
    if (!url.startsWith('https://')) throw new Error('filter lists must be served over HTTPS');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers: Record<string, string> = { Accept: 'text/plain,*/*;q=0.5' };
      if (etag) headers['If-None-Match'] = etag;
      const response = await fetchImpl(url, { headers, signal: controller.signal, redirect: 'follow', credentials: 'omit', cache: 'no-store' });
      if (response.status === 304) return { notModified: true };
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const declared = Number(response.headers.get('content-length') ?? '0');
      if (declared > maxBytes) throw new Error(`file larger than ${maxBytes} bytes`);
      if (!response.body) throw new Error('empty response');
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw new Error(`file larger than ${maxBytes} bytes`);
        }
        chunks.push(value);
      }
      const text = new TextDecoder('utf-8', { fatal: false }).decode(Buffer.concat(chunks));
      return { notModified: false, text, etag: response.headers.get('etag') };
    } finally {
      clearTimeout(timer);
    }
  };
}

export type UpdateOutcome = 'updated' | 'unchanged' | 'failed';

export class FilterListManager {
  constructor(readonly store: FilterStore, private readonly fetchText: FetchText) {}

  /** Downloads one list. A failed or invalid download never touches the working copy. */
  async updateList(def: Pick<FilterListDefinition, 'id' | 'url'>, isResources = false): Promise<UpdateOutcome> {
    const meta = this.store.readMeta();
    const entry = meta.lists[def.id] ?? emptyListMeta();
    const now = Date.now();
    let outcome: UpdateOutcome;
    try {
      const result = await this.fetchText(def.url, { etag: this.store.hasList(def.id) ? entry.etag : null, maxBytes: MAX_LIST_BYTES });
      if (result.notModified) {
        outcome = 'unchanged';
        entry.error = null;
      } else {
        const hash = sha256(result.text);
        if (hash === entry.sha256 && this.store.hasList(def.id)) {
          outcome = 'unchanged';
          entry.etag = result.etag;
          entry.error = null;
        } else {
          if (isResources) {
            const parsed = JSON.parse(result.text) as unknown;
            if (typeof parsed !== 'object' || parsed === null) throw new Error('resources file is not a JSON object');
          } else {
            const validation = validateListText(result.text, entry.rules > 0 ? entry.rules : null);
            if (!validation.ok) throw new Error(validation.reason);
            entry.version = validation.version;
            entry.rules = validation.lines;
          }
          this.store.writeList(def.id, result.text);
          entry.sha256 = hash;
          entry.bytes = Buffer.byteLength(result.text, 'utf8');
          entry.etag = result.etag;
          entry.lastUpdated = now;
          entry.error = null;
          outcome = 'updated';
        }
      }
    } catch (error) {
      entry.error = error instanceof Error ? error.message.slice(0, 300) : 'unknown error';
      outcome = 'failed';
    }
    entry.lastChecked = now;
    // Re-read so parallel updates of other lists are not overwritten.
    const fresh = this.store.readMeta();
    fresh.lists[def.id] = entry;
    if (outcome !== 'failed') fresh.lastUpdate = now;
    this.store.writeMeta(fresh);
    return outcome;
  }

  /**
   * Updates all given lists plus the scriptlet resources. Lists checked more
   * recently than `maxAgeHours` are skipped unless `force` is set.
   */
  async updateAll(defs: readonly Pick<FilterListDefinition, 'id' | 'url'>[], options: { force: boolean; maxAgeHours: number }): Promise<{ changed: boolean; failed: string[] }> {
    const meta = this.store.readMeta();
    const cutoff = Date.now() - options.maxAgeHours * 3_600_000;
    const due = [...defs.map((d) => ({ def: d, resources: false })), { def: { id: RESOURCES_ID, url: RESOURCES_URL }, resources: true }].filter(({ def }) => {
      const entry = meta.lists[def.id];
      return options.force || !this.store.hasList(def.id) || !entry?.lastChecked || entry.lastChecked < cutoff;
    });
    let changed = false;
    const failed: string[] = [];
    // Sequential in small batches: polite to list servers and avoids meta.json write races.
    for (const { def, resources } of due) {
      const outcome = await this.updateList(def, resources);
      if (outcome === 'updated') changed = true;
      if (outcome === 'failed') failed.push(def.id);
    }
    return { changed, failed };
  }

  /** Imports list text from a local file chosen by the user. */
  importText(id: string, text: string): void {
    const validation = validateListText(text, null);
    if (!validation.ok) throw new Error(validation.reason);
    this.store.writeList(id, text);
    const meta = this.store.readMeta();
    meta.lists[id] = { ...emptyListMeta(), version: validation.version, rules: validation.lines, sha256: sha256(text), bytes: Buffer.byteLength(text, 'utf8'), lastUpdated: Date.now(), lastChecked: Date.now() };
    this.store.writeMeta(meta);
  }

  restorePrevious(id: string): boolean {
    if (!this.store.restorePrevious(id)) return false;
    const text = this.store.readList(id) ?? '';
    const validation = validateListText(text, null);
    const meta = this.store.readMeta();
    const entry = meta.lists[id] ?? emptyListMeta();
    meta.lists[id] = { ...entry, sha256: sha256(text), bytes: Buffer.byteLength(text, 'utf8'), etag: null, version: validation.ok ? validation.version : null, rules: validation.ok ? validation.lines : 0, lastUpdated: Date.now(), error: null };
    this.store.writeMeta(meta);
    return true;
  }

  status(defs: readonly FilterListDefinition[], enabledIds: readonly string[]): FilterListStatus[] {
    const meta = this.store.readMeta();
    return defs.map((def) => {
      const entry = meta.lists[def.id] ?? emptyListMeta();
      return {
        id: def.id, name: def.name, category: def.category, url: def.url, license: def.license, homepage: def.homepage,
        enabled: enabledIds.includes(def.id), custom: def.custom === true, lastUpdated: entry.lastUpdated, lastChecked: entry.lastChecked,
        version: entry.version, bytes: entry.bytes, networkFilters: entry.networkFilters, cosmeticFilters: entry.cosmeticFilters,
        unsupported: entry.unsupported, error: entry.error, hasPrevious: this.store.hasPrevious(def.id),
      };
    });
  }
}
