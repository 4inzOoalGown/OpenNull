/**
 * Utility process: parses filter lists and serializes the engines.
 * It has no access to browser state; input is a directory and a list of ids,
 * output are files inside that directory plus a small result message.
 */
import { engineFactory } from '@browser/adblock-engine';
import { compileEngines, FilterStore, loadScriptletLibrary, type CompileRequest, type EngineMeta } from '@browser/filter-manager';

export interface WorkerJob {
  dir: string;
  request: CompileRequest;
  /** Path and expected hash of the scriptlet library; null compiles without scriptlets. */
  scriptlets: { path: string; sha256: string } | null;
}
export type WorkerResult = { ok: true; meta: EngineMeta } | { ok: false; error: string };

process.parentPort.on('message', (event: { data: WorkerJob }) => {
  let result: WorkerResult;
  try {
    const { dir, request, scriptlets } = event.data;
    const store = new FilterStore(dir);
    // The worker verifies the library itself; it never trusts bytes handed over by another process.
    const library = scriptlets ? loadScriptletLibrary(scriptlets.path, scriptlets.sha256) : null;
    result = { ok: true, meta: compileEngines(store, request, engineFactory, library) };
  } catch (error) {
    result = { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  process.parentPort.postMessage(result);
});
