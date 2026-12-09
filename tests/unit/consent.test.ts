import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, SITE_SETTING_KEYS, applyProtectionLevel, sanitizeSettings, type BrowsingScope, type Settings } from '@browser/shared';
import { ConsentRules, consentWanted } from '../../apps/desktop/src/main/consent.js';
import type { Tab } from '../../apps/desktop/src/main/tab.js';
import { CONSENT_CONFIG } from '../../apps/desktop/src/preload/consent.js';

const RULES = join(process.cwd(), 'node_modules', '@duckduckgo', 'autoconsent', 'rules', 'compact-rules.json');
const tabIn = (scope: BrowsingScope) => ({ window: { scope } }) as unknown as Tab;
const withSettings = (change: (s: Settings) => Settings) => change(structuredClone(DEFAULT_SETTINGS));

describe('cookie dialog settings', () => {
  it('reject by default, strict Onion mode is off by default, both are sanitised', () => {
    expect(DEFAULT_SETTINGS.privacy.rejectCookieBanners).toBe(true);
    expect(DEFAULT_SETTINGS.onion.strict).toBe(false);
    const s = sanitizeSettings({ privacy: { rejectCookieBanners: 'yes' }, onion: { strict: 1 } });
    expect(s.privacy.rejectCookieBanners).toBe(true);
    expect(s.onion.strict).toBe(false);
    expect(sanitizeSettings({ privacy: { rejectCookieBanners: false }, onion: { strict: true } })).toMatchObject({ privacy: { rejectCookieBanners: false }, onion: { strict: true } });
    expect(SITE_SETTING_KEYS).toContain('cookieBanners');
  });

  it('are part of both protection levels: choosing a level switches rejecting back on', () => {
    const off = withSettings((s) => ({ ...s, privacy: { ...s.privacy, rejectCookieBanners: false } }));
    expect(applyProtectionLevel(off, 'standard').privacy.rejectCookieBanners).toBe(true);
    expect(applyProtectionLevel(off, 'strict').privacy.rejectCookieBanners).toBe(true);
    expect(applyProtectionLevel(off, 'custom').privacy.rejectCookieBanners).toBe(false);
  });
});

describe('where cookie dialogs are answered', () => {
  it('in normal, private and Onion windows – not when switched off, not on an excepted site, not in strict Onion mode', () => {
    const on = DEFAULT_SETTINGS;
    for (const scope of ['normal', 'private', 'onion'] as const) expect(consentWanted(on, {}, tabIn(scope))).toBe(true);
    const off = withSettings((s) => ({ ...s, privacy: { ...s.privacy, rejectCookieBanners: false } }));
    for (const scope of ['normal', 'private', 'onion'] as const) expect(consentWanted(off, {}, tabIn(scope))).toBe(false);
    expect(consentWanted(on, { cookieBanners: false }, tabIn('normal'))).toBe(false);
    const strict = withSettings((s) => ({ ...s, onion: { ...s.onion, strict: true } }));
    expect(consentWanted(strict, {}, tabIn('onion'))).toBe(false);
    // Strict mode is an Onion setting: other windows keep answering.
    expect(consentWanted(strict, {}, tabIn('normal'))).toBe(true);
    expect(consentWanted(strict, {}, tabIn('private'))).toBe(true);
  });

  it('only ever with "reject": opt-out as automatic action, no heuristic clicking', () => {
    expect(CONSENT_CONFIG.autoAction).toBe('optOut');
    expect(CONSENT_CONFIG.heuristicMode).toBe('off');
    expect(CONSENT_CONFIG.enableHeuristicDetection).toBe(false);
  });
});

describe('rules for a frame', () => {
  const shipped = JSON.parse(readFileSync(RULES, 'utf8')) as { index: { genericRuleRange: [number, number] } };
  const genericCount = shipped.index.genericRuleRange[1] - shipped.index.genericRuleRange[0];

  it('top documents get the generic rules, built once and shared', () => {
    const rules = new ConsentRules(RULES);
    const a = rules.forFrame('https://www.example.com/', true);
    const b = rules.forFrame('https://news.example.org/article', true);
    expect(a?.r.length).toBe(genericCount);
    expect(b).toBe(a);
  });

  it('a site with its own rule gets it in addition, other pages do not', () => {
    const rules = new ConsentRules(RULES);
    const specific = rules.forFrame('https://www.1pmobile.com/', true);
    expect(specific!.r.length).toBeGreaterThan(genericCount);
    expect(rules.forFrame('https://www.example.com/', true)!.r.length).toBe(genericCount);
  });

  it('frames get only rules meant for frames', () => {
    const rules = new ConsentRules(RULES);
    expect(rules.forFrame('https://cmp.example.net/frame.html', false)!.r.length).toBeLessThan(genericCount);
  });

  it('without a readable rules file nothing is answered, and nothing throws', () => {
    const dir = mkdtempSync(join(tmpdir(), 'consent-'));
    expect(new ConsentRules(join(dir, 'missing.json')).forFrame('https://example.com/', true)).toBeNull();
    writeFileSync(join(dir, 'bad.json'), '{"v":2}');
    expect(new ConsentRules(join(dir, 'bad.json')).forFrame('https://example.com/', true)).toBeNull();
  });

  it('the build ships the rules where the browser looks for them', () => {
    expect(readFileSync(join(process.cwd(), 'scripts', 'build.mjs'), 'utf8')).toContain("join(dist, 'assets', 'autoconsent-rules.json')");
    expect(readFileSync(join(process.cwd(), 'apps', 'desktop', 'src', 'main', 'paths.ts'), 'utf8')).toContain("join(DIST, 'assets', 'autoconsent-rules.json')");
  });
});
