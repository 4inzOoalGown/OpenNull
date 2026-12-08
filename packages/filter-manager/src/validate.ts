export const MAX_LIST_BYTES = 40 * 1024 * 1024;
/**
 * Real lists contain rules with domain lists of more than 20,000 characters (AdGuard Base: 23,069 on 2026-12-08).
 * The limit only has to stop binary garbage and absurd inputs.
 */
export const MAX_LINE_LENGTH = 200_000;

export type ListValidation = { ok: true; version: string | null; lines: number } | { ok: false; reason: string };

/**
 * Structural sanity checks on a downloaded filter list before it replaces the
 * working copy. Protects against truncated downloads, captive-portal HTML,
 * binary garbage and absurdly large files.
 */
export function validateListText(text: string, previousLineCount: number | null): ListValidation {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes === 0) return { ok: false, reason: 'empty file' };
  if (bytes > MAX_LIST_BYTES) return { ok: false, reason: `file larger than ${MAX_LIST_BYTES} bytes` };
  if (text.includes('\u0000')) return { ok: false, reason: 'binary content' };
  const head = text.slice(0, 2000).trimStart().toLowerCase();
  if (head.startsWith('<!doctype') || head.startsWith('<html') || head.startsWith('<?xml')) return { ok: false, reason: 'HTML/XML instead of a filter list' };

  let rules = 0;
  let version: string | null = null;
  let start = 0;
  while (start < text.length) {
    let end = text.indexOf('\n', start);
    if (end === -1) end = text.length;
    if (end - start > MAX_LINE_LENGTH) return { ok: false, reason: 'line exceeds maximum length' };
    const first = text.charCodeAt(start);
    if (first === 33 /* ! */) {
      if (version === null && end - start < 200) {
        const m = /^!\s*(?:Version|Last modified|TimeUpdated):\s*(.+?)\s*$/i.exec(text.slice(start, end));
        if (m) version = m[1]!.slice(0, 80);
      }
    } else if (end > start && first !== 13 && first !== 91 /* [ */) {
      rules += 1;
    }
    start = end + 1;
  }
  if (rules === 0) return { ok: false, reason: 'no filter rules found' };
  if (previousLineCount !== null && previousLineCount > 2000 && rules < previousLineCount * 0.5) {
    return { ok: false, reason: `list shrank from ${previousLineCount} to ${rules} rules – refusing likely truncated update` };
  }
  return { ok: true, version, lines: rules };
}
