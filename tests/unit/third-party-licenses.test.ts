import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error – plain JavaScript build helper without type declarations
import { collectLicenses, packageDirOf, renderLicenses } from '../../scripts/third-party-licenses.mjs';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'licenses-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function pkg(path: string, json: object, files: Record<string, string>): void {
  const dir = join(root, 'node_modules', path);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify(json));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
}

describe('licences of bundled packages', () => {
  it('maps bundled modules to their package, scoped and nested ones included', () => {
    expect(packageDirOf(join(root, 'node_modules', 'react', 'cjs', 'react.production.js'))).toBe(join(root, 'node_modules', 'react'));
    expect(packageDirOf(`${root}/node_modules/@ghostery/adblocker/dist/index.js`)).toBe(join(root, 'node_modules', '@ghostery', 'adblocker'));
    expect(packageDirOf(join(root, 'node_modules', 'a', 'node_modules', 'b', 'x.js'))).toBe(join(root, 'node_modules', 'a', 'node_modules', 'b'));
    expect(packageDirOf(join(root, 'packages', 'shared', 'src', 'index.ts'))).toBeNull();
  });

  it('keeps the full notice of every package the bundles use, once per package', () => {
    pkg('tiny', { name: 'tiny', version: '1.0.0', license: 'MIT' }, { LICENSE: 'MIT License\nCopyright (c) Tiny Author' });
    pkg('@scope/engine', { name: '@scope/engine', version: '2.0.0', license: 'MPL-2.0' }, { 'LICENSE.md': 'Mozilla Public License 2.0' });
    const modules = [join(root, 'node_modules', 'tiny', 'a.js'), join(root, 'node_modules', 'tiny', 'b.js'), join(root, 'node_modules', '@scope', 'engine', 'i.js'), join(root, 'src', 'own.ts')];
    const packages = collectLicenses(modules);
    expect(packages.map((p: { name: string }) => p.name)).toEqual(['@scope/engine', 'tiny']);
    const text = renderLicenses(packages);
    expect(text).toContain('Copyright (c) Tiny Author');
    expect(text).toContain('@scope/engine 2.0.0 – MPL-2.0');
  });

  it('refuses to build when a package has no licence text', () => {
    pkg('silent', { name: 'silent', version: '1.0.0', license: 'MIT' }, {});
    expect(() => collectLicenses([join(root, 'node_modules', 'silent', 'index.js')])).toThrow(/silent: no licence file/);
  });
});
