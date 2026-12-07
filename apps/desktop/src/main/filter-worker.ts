/**
 * Utility process: parses filter lists and serializes the engines.
 * It has no access to browser state; input is a directory and a list of ids,
 * output are files inside that directory plus a small result message.
 */
import { engineFactory } from '@browser/adblock-engine';
import { compileEngines, FilterStore, type CompileRequest, type EngineMeta } from '@browser/filter-manager';

export interface WorkerJob {
  dir: string;
  request: CompileRequest;
}
export type WorkerResult = { ok: true; meta: EngineMeta } | { ok: false; error: string };

process.parentPort.on('message', (event: { data: WorkerJob }) => {
  let result: WorkerResult;
  try {
    const store = new FilterStore(event.data.dir);
    result = { ok: true, meta: compileEngines(store, event.data.request, engineFactory) };
  } catch (error) {
    result = { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  process.parentPort.postMessage(result);
});
