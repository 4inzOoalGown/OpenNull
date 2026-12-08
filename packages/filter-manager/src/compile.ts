import { renameSync, rmSync, writeFileSync } from 'node:fs';
import type { EngineFactory } from '@browser/adblock-engine';
import { CompactBlocklist } from '@browser/security-engine';
import type { FilterListCategory } from '@browser/shared';
import { CUSTOM_RULES_ID } from './catalog.js';
import type { ScriptletLibrary } from './scriptlets.js';
import { ENGINE_KINDS, emptyListMeta, sha256, type EngineKind, type EngineMeta, type FilterStore } from './store.js';

export interface CompileRequest {
  /** Enabled lists in catalogue order. */
  lists: { id: string; category: FilterListCategory }[];
  customRules: string;
  /** Rule sets that ship with the application (trusted, text given inline), e.g. the YouTube module's patches. */
  builtin?: { id: string; text: string }[];
}

/** Identifies the configuration (which lists, which user rules) independent of list contents. */
export function configKey(request: CompileRequest): string {
  return sha256(`${request.lists.map((l) => l.id).join(',')}|${sha256(request.customRules)}|${(request.builtin ?? []).map((b) => `${b.id}:${sha256(b.text)}`).join(',')}`);
}

/**
 * Identifies one exact engine build. If nothing that feeds the engines changed,
 * the serialized engines on disk are reused and no list is parsed at startup.
 */
export function computeEngineKey(store: FilterStore, request: CompileRequest, factory: EngineFactory, scriptletsSha256: string | null): string {
  const meta = store.readMeta();
  const parts = [factory.name, factory.version, sha256(request.customRules), scriptletsSha256 ?? 'no-scriptlets'];
  for (const list of request.lists) parts.push(`${list.id}:${store.hasList(list.id) ? (meta.lists[list.id]?.sha256 ?? 'unknown') : 'missing'}`);
  for (const builtin of request.builtin ?? []) parts.push(`${builtin.id}:${sha256(builtin.text)}`);
  return sha256(parts.join('|'));
}

export function hasCompiledEngines(store: FilterStore, key: string): boolean {
  const meta = store.readMeta();
  return meta.engine?.key === key && ENGINE_KINDS.every((kind) => store.hasEngine(kind));
}

export class EngineSanityError extends Error {}

/**
 * Parses all enabled lists and writes the serialized engines:
 *  - content:   ads, privacy, annoyances, regional, custom lists and user rules (network + cosmetic + scriptlets)
 *  - tracker:   privacy lists only, used to label a blocked request as "tracker"
 *  - blocklist: plain host / URL rules of the malware and phishing lists in a compact matcher
 *  - security:  whatever those lists contain beyond plain rules, in a normal filter engine
 * Security matching is independent of any site exception.
 *
 * The new engines replace the old ones only after all of them were built and
 * passed a sanity check; a failure leaves the previous engines untouched.
 * Runs in a separate utility process so list parsing never blocks the browser.
 */
export function compileEngines(store: FilterStore, request: CompileRequest, factory: EngineFactory, scriptlets: ScriptletLibrary | null): EngineMeta {
  const started = performance.now();
  const key = computeEngineKey(store, request, factory, scriptlets?.sha256 ?? null);
  const texts = new Map<string, string>();
  for (const list of request.lists) {
    const text = store.readList(list.id);
    if (text !== null) texts.set(list.id, text);
  }
  const present = request.lists.filter((l) => texts.has(l.id));
  const pick = (predicate: (category: FilterListCategory) => boolean) =>
    // Only the built-in catalogue is a trusted source; lists added by the user are not.
    present.filter((l) => predicate(l.category)).map((l) => ({ id: l.id, text: texts.get(l.id)!, trusted: l.category !== 'custom' }));

  const contentLists = pick((c) => c !== 'security');
  for (const builtin of request.builtin ?? []) contentLists.push({ id: builtin.id, text: builtin.text, trusted: true });
  if (request.customRules.trim() !== '') contentLists.push({ id: CUSTOM_RULES_ID, text: request.customRules, trusted: false });

  const content = factory.compile({ lists: contentLists, resources: scriptlets?.text });
  const tracker = factory.compile({ lists: pick((c) => c === 'privacy'), networkOnly: true });

  const securityLists = present.filter((l) => l.category === 'security');
  const compact = CompactBlocklist.buildMany(securityLists.map((l) => texts.get(l.id)!));
  const security = factory.compile({ lists: securityLists.map((l, i) => ({ id: l.id, text: compact.parts[i]!.remaining.join('\n'), trusted: true })), networkOnly: true });

  const networkFilters = content.counts.networkFilters + security.counts.networkFilters + compact.blocklist.size;
  const previous = store.readMeta().engine;
  const config = configKey(request);
  // Same configuration, less than half the rules: something is wrong with the inputs.
  if (previous && previous.configKey === config && previous.networkFilters > 2000 && networkFilters < previous.networkFilters * 0.5) {
    throw new EngineSanityError(`engine shrank from ${previous.networkFilters} to ${networkFilters} network rules – keeping the previous engine`);
  }

  // Write everything under temporary names first, then switch all files.
  const outputs: [EngineKind, Uint8Array][] = [
    ['content', content.engine.serialize()],
    ['tracker', tracker.engine.serialize()],
    ['security', security.engine.serialize()],
    ['blocklist', compact.blocklist.serialize()],
  ];
  const temporary = outputs.map(([kind, bytes]) => {
    const tmp = `${store.enginePath(kind)}.new-${process.pid}`;
    writeFileSync(tmp, bytes);
    return [kind, tmp] as const;
  });
  try {
    for (const [kind, tmp] of temporary) renameSync(tmp, store.enginePath(kind));
  } finally {
    for (const [, tmp] of temporary) rmSync(tmp, { force: true });
  }

  const meta = store.readMeta();
  for (const [id, counts] of Object.entries({ ...content.perList, ...security.perList })) {
    if (id === CUSTOM_RULES_ID || id.startsWith('_')) continue;
    meta.lists[id] = { ...(meta.lists[id] ?? emptyListMeta()), networkFilters: counts.networkFilters, cosmeticFilters: counts.cosmeticFilters, unsupported: counts.unsupported, rejected: counts.rejected };
  }
  securityLists.forEach((list, i) => {
    const entry = meta.lists[list.id];
    if (entry) entry.networkFilters += compact.parts[i]!.rules;
  });
  const custom = content.perList[CUSTOM_RULES_ID];
  const engineMeta: EngineMeta = {
    key,
    configKey: config,
    compiledAt: Date.now(),
    compileMs: Math.round(performance.now() - started),
    networkFilters,
    cosmeticFilters: content.counts.cosmeticFilters,
    customRuleCount: custom ? custom.networkFilters + custom.cosmeticFilters : 0,
    customRulesRejected: custom?.rejected ?? 0,
  };
  meta.engine = engineMeta;
  store.writeMeta(meta);
  return engineMeta;
}
