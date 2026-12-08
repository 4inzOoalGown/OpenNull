// Hardening added before the UI work (SEC-006 … SEC-009, see docs/BUG_REPORT.md).
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isSavableResourceUrl } from '@browser/security-engine';
import { REFUSED_SWITCHES, REMOTE_DEBUGGING_SWITCHES, UNSAFE_SWITCHES, hardenCommandLine, refusedSwitches, switchesToRemove } from '../../apps/desktop/src/main/command-line.js';
import { readTextFileLimited } from '../../apps/desktop/src/main/files.js';
import { compareVersions, newestRelease } from '../../apps/desktop/src/main/update-check.js';

describe('command line of the installed program (SEC-006)', () => {
  const commandLine = (switches: string[]) => {
    const present = new Set(switches);
    return { hasSwitch: (n: string) => present.has(n), removeSwitch: (n: string) => void present.delete(n), present };
  };

  it('drops switches that switch off certificate checks, the GPU sandbox or web security', () => {
    const cl = commandLine(['ignore-certificate-errors', 'disable-gpu-sandbox', 'disable-web-security', 'host-resolver-rules', 'lang', 'proxy-server']);
    const { removed, refused } = hardenCommandLine(cl, true, () => undefined);
    expect(removed.sort()).toEqual(['disable-gpu-sandbox', 'disable-web-security', 'host-resolver-rules', 'ignore-certificate-errors']);
    expect(refused).toEqual([]);
    // Ordinary switches (language, proxy chosen by the user) stay.
    expect([...cl.present].sort()).toEqual(['lang', 'proxy-server']);
  });

  it('refuses to start with switches that take effect before the application code runs (sandbox, engine flags)', () => {
    // Removing --no-sandbox afterwards made the packaged browser hang (verified); it must not start at all.
    for (const name of ['no-sandbox', 'js-flags', 'disable-setuid-sandbox']) {
      expect(hardenCommandLine(commandLine([name, 'lang']), true, () => undefined).refused).toEqual([name]);
    }
    expect(refusedSwitches(() => true, false)).toEqual([]);
    expect(REFUSED_SWITCHES.some((n) => (UNSAFE_SWITCHES as readonly string[]).includes(n))).toBe(false);
  });

  it('refuses remote debugging of the regular profile, allows it for a separate profile (as Chrome 136+)', () => {
    expect(switchesToRemove((n) => n === 'remote-debugging-port', true)).toEqual(['remote-debugging-port']);
    expect(switchesToRemove((n) => n === 'remote-debugging-pipe', true)).toEqual(['remote-debugging-pipe']);
    expect(switchesToRemove((n) => n === 'remote-debugging-port' || n === 'user-data-dir', true)).toEqual([]);
  });

  it('leaves development and test builds alone', () => {
    expect(switchesToRemove(() => true, false)).toEqual([]);
  });

  it('covers every switch in the list', () => {
    const all = switchesToRemove(() => true, true);
    for (const name of UNSAFE_SWITCHES) expect(all).toContain(name);
    for (const name of REMOTE_DEBUGGING_SWITCHES) expect(all).not.toContain(name); // user-data-dir is "present" here
  });
});

describe('"save image as" in the context menu (SEC-007)', () => {
  it('only downloads web addresses, blobs and inline images on a page\'s behalf', () => {
    expect(isSavableResourceUrl('https://cdn.example/a.png')).toBe(true);
    expect(isSavableResourceUrl('http://cdn.example/a.png')).toBe(true);
    expect(isSavableResourceUrl('blob:https://site.example/1234')).toBe(true);
    expect(isSavableResourceUrl('data:image/png;base64,AAAA')).toBe(true);
    for (const url of ['file:///C:/Users/me/secret.txt', 'opennull://settings/', 'chrome://gpu', 'data:text/html,<script>x</script>', 'javascript:alert(1)', 'ms-msdt:/id', 'not a url']) {
      expect(isSavableResourceUrl(url)).toBe(false);
    }
  });
});

describe('imports read a bounded amount (SEC-008)', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'browser-import-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('reads a file within the limit completely', async () => {
    const file = join(dir, 'ok.html');
    writeFileSync(file, 'ä'.repeat(10)); // 20 bytes in UTF-8
    expect(await readTextFileLimited(file, 20)).toBe('ä'.repeat(10));
  });

  it('refuses a larger file before reading it', async () => {
    const file = join(dir, 'big.html');
    writeFileSync(file, 'x'.repeat(21));
    await expect(readTextFileLimited(file, 20)).rejects.toThrow('file too large');
  });
});

describe('update check (SEC-009)', () => {
  const REPO = 'https://github.com/owner/OpenNull';

  it('orders versions including pre-releases', () => {
    expect(compareVersions('0.2.0', '0.2.0-dev.20261208')).toBeGreaterThan(0);
    expect(compareVersions('0.2.0-dev.20261208', '0.2.0-dev.20261210')).toBeLessThan(0);
    expect(compareVersions('0.2.0-rc.1', '0.2.0-dev.20261208')).toBeGreaterThan(0);
    expect(compareVersions('v0.2.0', '0.1.0')).toBeGreaterThan(0);
    expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
  });

  it('finds the newest release, pre-releases included, and ignores drafts and foreign links', () => {
    const list = [
      { tag_name: 'v0.1.0', prerelease: true, draft: false, html_url: `${REPO}/releases/tag/v0.1.0` },
      { tag_name: 'v0.3.0', prerelease: false, draft: true, html_url: `${REPO}/releases/tag/v0.3.0` },
      { tag_name: 'v0.2.0', prerelease: true, draft: false, html_url: 'https://evil.example/download' },
      { tag_name: 'nightly', prerelease: true, draft: false, html_url: `${REPO}/releases/tag/nightly` },
    ];
    expect(newestRelease(list, REPO)).toEqual({ version: '0.2.0', url: null, prerelease: true });
    expect(newestRelease({ message: 'Not Found' }, REPO)).toBeNull();
  });
});
