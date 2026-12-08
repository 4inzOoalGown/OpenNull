/**
 * Pure parts of the update check (no network, no Electron), so they can be tested.
 * The check only reports a newer published release; it never downloads or installs anything.
 */

interface ParsedVersion {
  core: [number, number, number];
  /** Pre-release identifiers ("dev", "20261208"); empty for a final release. */
  pre: string[];
}

const VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseVersion(text: string): ParsedVersion | null {
  const m = VERSION.exec(text.trim());
  if (!m) return null;
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] };
}

/**
 * Semantic-version order: 0.2.0-dev.20261208 < 0.2.0-rc.1 < 0.2.0 < 0.2.1.
 * Returns a negative number, zero or a positive number like a sort comparator; unparsable versions sort first.
 */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return pa ? 1 : pb ? -1 : 0;
  for (let i = 0; i < 3; i++) if (pa.core[i] !== pb.core[i]) return pa.core[i]! - pb.core[i]!;
  // A final release is newer than any pre-release of the same version.
  if (pa.pre.length === 0 || pb.pre.length === 0) return pb.pre.length - pa.pre.length;
  for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
    const x = pa.pre[i];
    const y = pb.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) {
      if (Number(x) !== Number(y)) return Number(x) - Number(y);
    } else if (nx !== ny) return nx ? -1 : 1;
    else if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

export interface ReleaseInfo {
  tag_name?: unknown;
  html_url?: unknown;
  draft?: unknown;
  prerelease?: unknown;
}

/**
 * Newest published release from GitHub's release list. Pre-releases count: this project publishes
 * its versions as pre-releases until it is ready for everyday use, and GitHub's "latest release"
 * endpoint ignores them. Drafts and tags that are not versions are skipped; the release page must be
 * on the project's own repository.
 */
export function newestRelease(releases: unknown, repositoryUrl: string): { version: string; url: string | null; prerelease: boolean } | null {
  if (!Array.isArray(releases)) return null;
  let best: { version: string; url: string | null; prerelease: boolean } | null = null;
  for (const r of releases as ReleaseInfo[]) {
    if (!r || r.draft === true || typeof r.tag_name !== 'string' || !parseVersion(r.tag_name)) continue;
    const version = r.tag_name.replace(/^v/, '');
    if (best && compareVersions(version, best.version) <= 0) continue;
    const url = typeof r.html_url === 'string' && r.html_url.startsWith(`${repositoryUrl}/`) ? r.html_url : null;
    best = { version, url, prerelease: r.prerelease === true };
  }
  return best;
}
