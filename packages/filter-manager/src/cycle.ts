import type { EngineFactory } from '@browser/adblock-engine';
import type { FilterListDefinition } from './catalog.js';
import { computeEngineKey, hasCompiledEngines, type CompileRequest } from './compile.js';
import type { FilterStore } from './store.js';
import type { FilterListManager } from './updater.js';

export interface CycleOptions {
  store: FilterStore;
  manager: FilterListManager;
  defs: readonly Pick<FilterListDefinition, 'id' | 'url'>[];
  request: CompileRequest;
  factory: EngineFactory;
  scriptletsSha256: string | null;
  /** Compiles the engines for `request` into the store (in-process or in a utility process). */
  compile(request: CompileRequest): Promise<void>;
  download: boolean;
  force: boolean;
  maxAgeHours: number;
}

export interface CycleResult {
  /** Lists whose content changed in this cycle. */
  updated: string[];
  /** Lists whose download failed or was rejected; their working copies are untouched. */
  failed: string[];
  compiled: boolean;
  /** Lists put back to their previous version because the new engine could not be built. */
  rolledBack: string[];
  error: string | null;
}

/**
 * One complete update: download due lists → compile → on failure go back.
 *
 * Failure handling, in order:
 *  - a download that fails or does not validate never replaces the working copy (FilterListManager);
 *  - if compiling the new set fails, every list changed in this cycle is restored to its previous
 *    version. The engines on disk were built from exactly those versions, so the browser keeps
 *    running – and starts next time – with the last known-good state.
 */
export async function runUpdateCycle(o: CycleOptions): Promise<CycleResult> {
  const result: CycleResult = { updated: [], failed: [], compiled: false, rolledBack: [], error: null };
  if (o.download) {
    const outcome = await o.manager.updateAll(o.defs, { force: o.force, maxAgeHours: o.maxAgeHours });
    result.updated = outcome.updated;
    result.failed = outcome.failed;
    if (outcome.failed.length) result.error = `update failed for: ${outcome.failed.join(', ')}`;
  }
  const key = computeEngineKey(o.store, o.request, o.factory, o.scriptletsSha256);
  if (hasCompiledEngines(o.store, key)) return result;
  try {
    await o.compile(o.request);
    if (!hasCompiledEngines(o.store, key)) throw new Error('compiler finished without producing engines');
    result.compiled = true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    for (const id of result.updated) if (o.manager.restorePrevious(id)) result.rolledBack.push(id);
    result.error = result.rolledBack.length ? `${message} (rolled back: ${result.rolledBack.join(', ')})` : message;
  }
  return result;
}
