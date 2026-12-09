// The packaged browser must contain what src/main/paths.ts looks for. Before this test, the scriptlet
// library and the filter baseline were missing from the installer and the portable build (PKG-001):
// such a package starts without scriptlets and without protection until the lists are downloaded.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const config = require(join(process.cwd(), 'apps', 'desktop', 'electron-builder.config.cjs')) as {
  files: string[];
  extraResources?: { from: string; to: string; filter?: string[] }[];
  asar: boolean;
};

describe('packaging (PKG-001)', () => {
  it('puts the verified scriptlet library and the baseline manifest into the application archive', () => {
    expect(config.asar).toBe(true);
    // paths.ts: dist/assets/scriptlets.json and dist/assets/baseline-manifest.json next to dist/main.
    expect(config.files).toContain('dist/assets/**');
  });

  it('ships the baseline data (lists and compiled engines) as resources/baseline', () => {
    const baseline = config.extraResources?.find((r) => r.to === 'baseline');
    expect(baseline).toBeDefined();
    expect(baseline!.from).toBe('baseline');
    for (const needed of ['manifest.json', 'engine-*.bin', 'lists/*.txt.gz']) expect(baseline!.filter).toContain(needed);
  });

  it('ships the project licence and the third-party notices with every package', () => {
    const targets = (config.extraResources ?? []).map((r) => [r.from, r.to]);
    expect(targets).toContainEqual(['../../LICENSE', 'licenses/LICENSE.txt']);
    expect(targets).toContainEqual(['../../THIRD_PARTY_NOTICES.md', 'licenses/THIRD_PARTY_NOTICES.md']);
    expect(targets).toContainEqual(['dist/assets/THIRD_PARTY_LICENSES.txt', 'licenses/THIRD_PARTY_LICENSES.txt']);
  });

  it('ships tor.exe with its licences, but no pluggable transports (bridges are not supported)', () => {
    const tor = (config.extraResources ?? []).find((r) => r.to === 'tor') as { from: string; filter: string[] } | undefined;
    expect(tor?.from).toBe('vendor/tor');
    expect(tor?.filter).toContain('tor/tor.exe');
    expect(tor?.filter).toContain('docs/*.txt');
    expect(tor?.filter.some((f) => f.includes('pluggable'))).toBe(false);
  });
});
