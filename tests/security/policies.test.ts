import { resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ALWAYS_DENIED, AUTO_GRANTED, GESTURE_WINDOW_MS, checkContentNavigation, decidePopup, detectLookalike, isAllowedBrowserInitiated, isCertificateError, isDangerousFilename,
  isHttpsFallbackError, isPermissionCapableOrigin, mapElectronPermission, resolveInside, sanitizeFilename, shouldUpgradeToHttps, uniquePath,
} from '@browser/security-engine';
import { BRANDING, PERMISSION_NAMES } from '@browser/shared';

const INTERNAL = `${BRANDING.internalScheme}://settings/`;

describe('navigation policy for web content', () => {
  it('allows ordinary web navigation', () => {
    for (const url of ['https://example.com/', 'http://example.com/x', 'about:blank', 'blob:https://example.com/123']) expect(checkContentNavigation(url, true), url).toBe('allow');
  });
  it('blocks internal pages, local files and protocol handlers', () => {
    for (const url of [INTERNAL, `${BRANDING.internalScheme}://chrome/`, 'file:///C:/Windows/win.ini', 'file://server/share/x', 'chrome://gpu', 'devtools://devtools/x', 'javascript:alert(1)', 'ms-settings:', 'vbscript:x', 'about:config', 'view-source:https://a.example/', 'not a url', '']) {
      expect(checkContentNavigation(url, true), url).toBe('block');
      expect(checkContentNavigation(url, false), `${url} (frame)`).toBe('block');
    }
  });
  it('blocks top-level data: URLs but allows them in frames', () => {
    expect(checkContentNavigation('data:text/html,<h1>login</h1>', true)).toBe('block');
    expect(checkContentNavigation('data:text/html,<h1>x</h1>', false)).toBe('allow');
  });
  it('browser-initiated navigation may open internal pages and files, never script URLs', () => {
    for (const url of ['https://example.com/', INTERNAL, 'file:///C:/doc.pdf', 'about:blank']) expect(isAllowedBrowserInitiated(url), url).toBe(true);
    for (const url of ['javascript:alert(1)', 'data:text/html,x', 'chrome://settings', 'vbscript:x', 'about:srcdoc', '']) expect(isAllowedBrowserInitiated(url), url).toBe(false);
  });
});

describe('HTTPS-first', () => {
  const none = new Set<string>();
  it('upgrades public HTTP navigations', () => {
    expect(shouldUpgradeToHttps('http://example.com/a?b=1#c', none)).toBe('https://example.com/a?b=1#c');
    expect(shouldUpgradeToHttps('http://example.com:80/', none)).toBe('https://example.com/');
    expect(shouldUpgradeToHttps('http://example.com:8080/', none)).toBe('https://example.com:8080/');
  });
  it('leaves HTTPS, local hosts and user-approved hosts alone', () => {
    expect(shouldUpgradeToHttps('https://example.com/', none)).toBeNull();
    for (const url of ['http://localhost:3000/', 'http://192.168.1.1/', 'http://router/', 'http://dev.localhost/']) expect(shouldUpgradeToHttps(url, none), url).toBeNull();
    expect(shouldUpgradeToHttps('http://old.example/', new Set(['old.example']))).toBeNull();
    expect(shouldUpgradeToHttps('http://other.example/', new Set(['old.example']))).toBe('https://other.example/');
  });
  it('classifies network errors', () => {
    expect(isHttpsFallbackError(-102)).toBe(true);
    expect(isHttpsFallbackError(-105)).toBe(false);
    for (const code of [-200, -201, -202, -207]) expect(isCertificateError(code), String(code)).toBe(true);
    expect(isCertificateError(-102)).toBe(false);
  });
});

describe('download file names', () => {
  it('strips paths, control characters and reserved names', () => {
    const cases: [string, string][] = [
      ['..\\..\\Windows\\System32\\evil.dll', 'evil.dll'],
      ['../../../etc/passwd', 'passwd'],
      ['C:\\Users\\x\\Startup\\run.bat', 'run.bat'],
      ['a<b>c:d"e|f?g*.txt', 'a_b_c_d_e_f_g_.txt'],
      ['file\u0000name\r\n.txt', 'file_name__.txt'],
      ['...hidden', 'hidden'],
      ['trailing.txt. . .', 'trailing.txt'],
      ['CON', '_CON'],
      ['nul.txt', '_nul.txt'],
      ['', 'download'],
      ['..', 'download'],
      ['/', 'download'],
    ];
    for (const [input, expected] of cases) expect(sanitizeFilename(input), JSON.stringify(input)).toBe(expected);
    expect(sanitizeFilename(`${'x'.repeat(400)}.pdf`)).toHaveLength(180);
    expect(sanitizeFilename(`${'x'.repeat(400)}.pdf`).endsWith('.pdf')).toBe(true);
    expect(sanitizeFilename('invoice\u202Efdp.exe')).not.toContain('\u202E');
  });
  it('never resolves outside the download directory', () => {
    const dir = resolve('/tmp/downloads');
    for (const name of ['..\\..\\evil.txt', '../../evil.txt', '/abs/evil.txt', 'C:\\evil.txt', '....//evil.txt', 'ok.txt']) {
      const target = resolveInside(dir, name);
      expect(target.startsWith(dir + sep), name).toBe(true);
    }
  });
  it('finds a free name instead of overwriting', () => {
    const dir = resolve('/tmp/downloads');
    const taken = new Set([resolve(dir, 'report.pdf'), resolve(dir, 'report (1).pdf')]);
    expect(uniquePath(dir, 'report.pdf', (p) => taken.has(p))).toBe(resolve(dir, 'report (2).pdf'));
    expect(uniquePath(dir, 'new.pdf', (p) => taken.has(p))).toBe(resolve(dir, 'new.pdf'));
    expect(uniquePath(dir, 'noext', (p) => p === resolve(dir, 'noext'))).toBe(resolve(dir, 'noext (1)'));
  });
  it('flags files that can execute code', () => {
    for (const name of ['setup.exe', 'SETUP.EXE', 'a.msi', 'run.bat', 'x.ps1', 'macro.docm', 'app.dmg', 'tool.AppImage', 'link.lnk', 'invoice.pdf.exe', 'trailing.exe. ', 'photo\u202Egpj.exe', 'x.jar', 'disk.iso', 'install.sh']) {
      expect(isDangerousFilename(name), name).toBe(true);
    }
    for (const name of ['photo.jpg', 'doc.pdf', 'archive.zip', 'notes.txt', 'data.bin', 'movie.mp4', 'exe', 'my.exe.txt', 'sheet.xlsx']) expect(isDangerousFilename(name), name).toBe(false);
  });
});

describe('popup policy', () => {
  const base = { msSinceUserGesture: 100, popupsSinceGesture: 0, targetIsAd: false, siteAllowsPopups: false, blockAdTargets: true };
  it('allows exactly one popup per recent user gesture', () => {
    expect(decidePopup(base)).toEqual({ allow: true });
    expect(decidePopup({ ...base, popupsSinceGesture: 1 })).toEqual({ allow: false, reason: 'rate-limit' });
  });
  it('blocks popups without a gesture', () => {
    expect(decidePopup({ ...base, msSinceUserGesture: GESTURE_WINDOW_MS + 1 })).toEqual({ allow: false, reason: 'no-user-gesture' });
    expect(decidePopup({ ...base, msSinceUserGesture: Number.MAX_SAFE_INTEGER })).toEqual({ allow: false, reason: 'no-user-gesture' });
  });
  it('blocks ad targets even after a click, unless that check is disabled', () => {
    expect(decidePopup({ ...base, targetIsAd: true })).toEqual({ allow: false, reason: 'ad-target' });
    expect(decidePopup({ ...base, targetIsAd: true, blockAdTargets: false })).toEqual({ allow: true });
  });
  it('respects a site-level permission by the user', () => {
    expect(decidePopup({ ...base, siteAllowsPopups: true, msSinceUserGesture: 999_999, popupsSinceGesture: 5, targetIsAd: true })).toEqual({ allow: true });
  });
});

describe('permission policy', () => {
  it('maps known Chromium permissions and denies everything else', () => {
    expect(mapElectronPermission('media', ['video', 'audio'])).toEqual(['camera', 'microphone']);
    expect(mapElectronPermission('media', ['audio'])).toEqual(['microphone']);
    expect(mapElectronPermission('media', [])).toEqual([]);
    expect(mapElectronPermission('geolocation')).toEqual(['geolocation']);
    expect(mapElectronPermission('display-capture')).toEqual(['screen']);
    for (const unknown of ['openExternal', 'idle-detection', 'window-management', 'local-fonts', 'sensors', 'unknown', 'storage-access', 'totally-new-permission', '__proto__', 'constructor']) {
      expect(mapElectronPermission(unknown), unknown).toEqual([]);
    }
  });
  it('never auto-grants powerful permissions and always denies device access', () => {
    for (const name of ['camera', 'microphone', 'geolocation', 'notifications', 'clipboard-read', 'midi'] as const) expect(AUTO_GRANTED.has(name), name).toBe(false);
    for (const name of ['usb', 'bluetooth', 'hid', 'serial', 'filesystem', 'screen'] as const) expect(ALWAYS_DENIED.has(name), name).toBe(true);
    for (const name of AUTO_GRANTED) expect(PERMISSION_NAMES).toContain(name);
  });
  it('only secure origins may ask', () => {
    expect(isPermissionCapableOrigin('https://example.com')).toBe(true);
    expect(isPermissionCapableOrigin('http://localhost:3000')).toBe(true);
    expect(isPermissionCapableOrigin('http://example.com')).toBe(false);
    expect(isPermissionCapableOrigin('file://')).toBe(false);
    expect(isPermissionCapableOrigin('')).toBe(false);
    expect(isPermissionCapableOrigin('null')).toBe(false);
  });
});

describe('look-alike domains', () => {
  it('detects character swaps, typos and punycode imitations', () => {
    expect(detectLookalike('paypa1.com', 'paypa1.com')).toMatchObject({ brand: 'paypal', reason: 'confusable-characters' });
    expect(detectLookalike('www.g00gle.com', 'g00gle.com')).toMatchObject({ brand: 'google' });
    expect(detectLookalike('rnicrosoft.com', 'rnicrosoft.com')).toMatchObject({ brand: 'microsoft' });
    expect(detectLookalike('faceboook.com', 'faceboook.com')).toMatchObject({ brand: 'facebook', reason: 'typo' });
    // "pаypal" with a Cyrillic "а"
    expect(detectLookalike('xn--pypal-4ve.com', 'xn--pypal-4ve.com')).toMatchObject({ brand: 'paypal', reason: 'punycode' });
  });
  it('does not flag the real sites or unrelated names', () => {
    for (const [host, domain] of [['www.paypal.com', 'paypal.com'], ['mail.google.com', 'google.com'], ['amazon.de', 'amazon.de'], ['github.com', 'github.com'], ['example.com', 'example.com'], ['apple-pie-recipes.example', 'apple-pie-recipes.example'], ['goo.gl', 'goo.gl'], ['amazing.com', 'amazing.com'], ['googleplex-tours.com', 'googleplex-tours.com']] as const) {
      expect(detectLookalike(host, domain), host).toBeNull();
    }
  });
});
