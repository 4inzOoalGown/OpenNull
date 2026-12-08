import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, LEVEL_LISTS, applyProtectionLevel, applySettingsPatch, resolveSearchEngine, sanitizeSettings, v, ValidationError } from '@browser/shared';

describe('settings defaults', () => {
  it('ship with protection on and data collection off', () => {
    const s = DEFAULT_SETTINGS;
    expect(s.adblock.enabled).toBe(true);
    expect(s.popups.enabled).toBe(true);
    expect(s.security.httpsFirst).toBe(true);
    expect(s.security.blockDangerousSites).toBe(true);
    expect(s.search.suggestions).toBe(false);
    expect(s.sponsorblock.enabled).toBe(false);
    expect(s.search.defaultEngine).toBe('duckduckgo');
  });
});

describe('sanitizeSettings', () => {
  it('returns defaults for garbage', () => {
    for (const input of [null, undefined, 42, 'x', [], { adblock: 'no' }]) expect(sanitizeSettings(input)).toEqual(DEFAULT_SETTINGS);
  });
  it('rejects wrong types, out-of-range numbers and unknown enum values', () => {
    const s = sanitizeSettings({
      adblock: { enabled: 'yes', level: 'ultra', updateIntervalHours: 99999, enabledLists: ['easylist', 5, 'x'.repeat(500)] },
      appearance: { theme: 'neon' },
      tabs: { hibernateAfterMinutes: -3 },
      privacy: { webrtcPolicy: 'off' },
    });
    expect(s.adblock.enabled).toBe(true);
    expect(s.adblock.level).toBe('standard');
    expect(s.adblock.updateIntervalHours).toBe(720);
    expect(s.adblock.enabledLists).toEqual(['easylist']);
    expect(s.appearance.theme).toBe('system');
    expect(s.tabs.hibernateAfterMinutes).toBe(1);
    expect(s.privacy.webrtcPolicy).toBe('public-only');
  });
  it('drops unknown keys and prototype pollution attempts', () => {
    const s = sanitizeSettings(JSON.parse('{"__proto__":{"polluted":true},"evil":{"x":1},"general":{"extra":1,"restoreSession":false}}')) as unknown as Record<string, unknown>;
    expect(s.evil).toBeUndefined();
    expect((s.general as Record<string, unknown>).extra).toBeUndefined();
    expect((s.general as Record<string, unknown>).restoreSession).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
  it('validates custom search engines and custom lists', () => {
    const s = sanitizeSettings({
      search: {
        defaultEngine: 'mine',
        customEngines: [
          { id: 'mine', name: 'Mine', url: 'https://mine.example/?q=%s' },
          { id: 'bad', name: 'No placeholder', url: 'https://x.example/' },
          { id: 'js', name: 'JS', url: 'javascript:alert(%s)' },
          { id: 'google', name: 'Shadow builtin', url: 'https://evil.example/?q=%s' },
        ],
      },
      adblock: { customLists: [{ id: 'custom-a1', name: 'A', url: 'https://lists.example/a.txt' }, { id: 'custom-b', name: 'HTTP', url: 'http://lists.example/b.txt' }, { id: '../x', name: 'X', url: 'https://x.example/' }] },
    });
    expect(s.search.customEngines.map((e) => e.id)).toEqual(['mine']);
    expect(resolveSearchEngine(s).url).toBe('https://mine.example/?q=%s');
    expect(s.adblock.customLists.map((l) => l.id)).toEqual(['custom-a1']);
  });
  it('falls back to the default engine when the selected one disappears', () => {
    expect(sanitizeSettings({ search: { defaultEngine: 'gone' } }).search.defaultEngine).toBe('duckduckgo');
  });
});

describe('patches and protection levels', () => {
  it('applies partial patches and keeps everything else', () => {
    const s = applySettingsPatch(DEFAULT_SETTINGS, { appearance: { theme: 'dark' }, nonsense: { a: 1 } });
    expect(s.appearance.theme).toBe('dark');
    expect(s.appearance.showBookmarksBar).toBe(false);
    expect(s.adblock).toEqual(DEFAULT_SETTINGS.adblock);
  });
  it('strict adds lists and tightens privacy; standard restores', () => {
    const strict = applyProtectionLevel(DEFAULT_SETTINGS, 'strict');
    expect(strict.adblock.enabledLists).toEqual(LEVEL_LISTS.strict);
    expect(strict.privacy.blockThirdPartyCookies).toBe(true);
    expect(strict.privacy.webrtcPolicy).toBe('disable-non-proxied');
    const back = applyProtectionLevel(strict, 'standard');
    expect(back.adblock.enabledLists).toEqual(LEVEL_LISTS.standard);
    expect(back.privacy.blockThirdPartyCookies).toBe(false);
  });
  it('a level re-enables protections the user had switched off, custom keeps them', () => {
    const off = { ...DEFAULT_SETTINGS, adblock: { ...DEFAULT_SETTINGS.adblock, enabled: false }, popups: { enabled: false, blockAdTargets: false } };
    expect(applyProtectionLevel(off, 'standard').adblock.enabled).toBe(true);
    expect(applyProtectionLevel(off, 'standard').popups.enabled).toBe(true);
    expect(applyProtectionLevel(off, 'custom').adblock.enabled).toBe(false);
  });
  it('keeps user-added lists when switching levels', () => {
    const withCustom = sanitizeSettings({ adblock: { customLists: [{ id: 'custom-x', name: 'X', url: 'https://x.example/l.txt' }], enabledLists: ['easylist', 'custom-x'] } });
    expect(applyProtectionLevel(withCustom, 'strict').adblock.enabledLists).toContain('custom-x');
  });
});

describe('validators', () => {
  it('accept valid and reject invalid values', () => {
    const shape = v.object({ id: v.int(1), name: v.string(5), flag: v.optional(v.boolean()), kind: v.literal('a', 'b') });
    expect(shape({ id: 3, name: 'abc', kind: 'a' })).toEqual({ id: 3, name: 'abc', kind: 'a' });
    for (const bad of [null, [], 'x', { id: 0, name: 'a', kind: 'a' }, { id: 1.5, name: 'a', kind: 'a' }, { id: 1, name: 'toolong', kind: 'a' }, { id: 1, name: 'a', kind: 'c' }, { id: 1, name: 'a', kind: 'a', extra: 1 }, { id: NaN, name: 'a', kind: 'a' }]) {
      expect(() => shape(bad), JSON.stringify(bad)).toThrow(ValidationError);
    }
  });
  it('limits array sizes', () => {
    expect(() => v.array(v.int(), 3)([1, 2, 3, 4])).toThrow(ValidationError);
    expect(v.array(v.int(), 3)([1, 2])).toEqual([1, 2]);
  });
});

describe('autoplay exception', () => {
  it('covers the media platforms and their subdomains, not look-alikes', async () => {
    const { isAutoplaySite, siteAllowsAutoplay } = await import('@browser/shared');
    for (const host of ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'www.youtube-nocookie.com', 'player.vimeo.com', 'WWW.YouTube.com']) expect(isAutoplaySite(host), host).toBe(true);
    for (const host of ['notyoutube.com', 'youtube.com.evil.example', 'fakeyoutube.com', 'youtube.co', 'youtube.com.', 'evil.example', '', 'xn--youtube-abc.com', 'youtubecom']) expect(isAutoplaySite(host), host).toBe(false);
    // The user's choice for a site always wins over the built-in list.
    expect(siteAllowsAutoplay('www.youtube.com', { autoplay: false })).toBe(false);
    expect(siteAllowsAutoplay('news.example', { autoplay: true })).toBe(true);
    expect(siteAllowsAutoplay('news.example', {})).toBe(false);
  });
});

describe('settings patches', () => {
  it('SEC-002 ignores names that only exist on the prototype chain', async () => {
    const { applySettingsPatch, DEFAULT_SETTINGS } = await import('@browser/shared');
    const assign = Object.assign;
    const keys = Object.keys;
    const patched = applySettingsPatch(DEFAULT_SETTINGS, JSON.parse('{"constructor":{"assign":"broken","keys":"broken"},"__proto__":{"polluted":true},"toString":{"call":1},"tabs":{"hasOwnProperty":true,"blockAutoplay":false}}'));
    expect(Object.assign).toBe(assign);
    expect(Object.keys).toBe(keys);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(patched.tabs.blockAutoplay).toBe(false);
    expect(Object.keys(patched)).toEqual(Object.keys(DEFAULT_SETTINGS));
  });

  it('accepts only plausible patch ids for the YouTube module', async () => {
    const { applySettingsPatch, DEFAULT_SETTINGS } = await import('@browser/shared');
    const patched = applySettingsPatch(DEFAULT_SETTINGS, { youtube: { disabledPatches: ['shorts-feed', '../x', 'A', 7, 'ad-requests', 'ad-requests'], diagnostics: 'yes', module: false } });
    expect(patched.youtube).toEqual({ module: false, disabledPatches: ['ad-requests', 'shorts-feed'], diagnostics: false });
  });
});
