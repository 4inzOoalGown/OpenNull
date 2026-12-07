import type { EngineFactory } from '@browser/adblock-engine';
import type { FilterListCategory } from '@browser/shared';
import { CUSTOM_RULES_ID, RESOURCES_ID } from './catalog.js';
import { emptyListMeta, sha256, type EngineMeta, type FilterStore } from './store.js';

export interface CompileRequest {
  /** Enabled lists in catalogue order. */
  lists: { id: string; category: FilterListCategory }[];
  customRules: string;
}

/**
 * Identifies one exact engine build. If nothing that feeds the engines changed,
 * the serialized engines on disk are reused and no list is parsed at startup.
 */
export function computeEngineKey(store: FilterStore, request: CompileRequest, factory: EngineFactory): string {
  const meta = store.readMeta();
  const parts = [factory.name, factory.version, sha256(request.customRules), meta.lists[RESOURCES_ID]?.sha256 ?? 'no-resources'];
  for (const list of request.lists) parts.push(`${list.id}:${store.hasList(list.id) ? (meta.lists[list.id]?.sha256 ?? 'unknown') : 'missing'}`);
  return sha256(parts.join('|'));
}

export function hasCompiledEngines(store: FilterStore, key: string): boolean {
  const meta = store.readMeta();
  return meta.engine?.key === key && store.readEngine('content') !== null && store.readEngine('tracker') !== null && store.readEngine('security') !== null;
}

/**
 * Parses all enabled lists and writes three serialized engines:
 *  - content:  ads, privacy, annoyances, regional, custom lists and user rules (network + cosmetic + scriptlets)
 *  - tracker:  privacy lists only, used to label a blocked request as "tracker"
 *  - security: malware / phishing lists, evaluated independently of any site exception
 * Runs in a separate utility process so list parsing never blocks the browser.
 */
export function compileEngines(store: FilterStore, request: CompileRequest, factory: EngineFactory): EngineMeta {
  const started = performance.now();
  const key = computeEngineKey(store, request, factory);
  const texts = new Map<string, string>();
  for (const list of request.lists) {
    const text = store.readList(list.id);
    if (text !== null) texts.set(list.id, text);
  }
  const pick = (predicate: (category: FilterListCategory) => boolean) =>
    request.lists.filter((l) => predicate(l.category) && texts.has(l.id)).map((l) => ({ id: l.id, text: texts.get(l.id)! }));

  const contentLists = pick((c) => c !== 'security');
  if (request.customRules.trim() !== '') contentLists.push({ id: CUSTOM_RULES_ID, text: request.customRules });
  const resources = store.readList(RESOURCES_ID) ?? undefined;

  const content = factory.compile({ lists: contentLists, resources });
  const tracker = factory.compile({ lists: pick((c) => c === 'privacy'), networkOnly: true });
  const security = factory.compile({ lists: pick((c) => c === 'security'), networkOnly: true });

  store.writeEngine('content', content.engine.serialize());
  store.writeEngine('tracker', tracker.engine.serialize());
  store.writeEngine('security', security.engine.serialize());

  const meta = store.readMeta();
  for (const [id, counts] of Object.entries({ ...content.perList, ...security.perList })) {
    if (id === CUSTOM_RULES_ID) continue;
    meta.lists[id] = { ...(meta.lists[id] ?? emptyListMeta()), ...counts };
  }
  const engineMeta: EngineMeta = {
    key,
    compiledAt: Date.now(),
    compileMs: Math.round(performance.now() - started),
    networkFilters: content.counts.networkFilters + security.counts.networkFilters,
    cosmeticFilters: content.counts.cosmeticFilters,
    customRuleCount: content.perList[CUSTOM_RULES_ID] ? content.perList[CUSTOM_RULES_ID]!.networkFilters + content.perList[CUSTOM_RULES_ID]!.cosmeticFilters : 0,
  };
  meta.engine = engineMeta;
  store.writeMeta(meta);
  return engineMeta;
}
