import { readFileSync } from 'node:fs';
import { sha256 } from './store.js';
import { SCRIPTLET_PIN } from './scriptlets-pin.js';

/**
 * Scriptlets and redirect resources that filter rules can refer to.
 *
 * Scriptlets run inside web pages, so the library is treated as code of this
 * application: it ships with the installer, is never fetched at runtime and is
 * only used when its SHA-256 matches the value pinned at build time. A changed
 * or damaged file disables scriptlets instead of running unknown code.
 */
export interface ScriptletLibrary {
  /** JSON text in the engine's resource format. */
  text: string;
  sha256: string;
}

export class ScriptletIntegrityError extends Error {}

export function loadScriptletLibrary(path: string, expectedSha256: string = SCRIPTLET_PIN.sha256): ScriptletLibrary {
  const bytes = readFileSync(path);
  const actual = sha256(bytes);
  if (actual !== expectedSha256) throw new ScriptletIntegrityError(`scriptlet library hash mismatch (expected ${expectedSha256.slice(0, 12)}…, found ${actual.slice(0, 12)}…)`);
  const text = bytes.toString('utf8');
  const parsed = JSON.parse(text) as { scriptlets?: unknown; redirects?: unknown };
  if (!Array.isArray(parsed.scriptlets) || !Array.isArray(parsed.redirects)) throw new ScriptletIntegrityError('scriptlet library has an unexpected structure');
  return { text, sha256: actual };
}

export { SCRIPTLET_PIN };
