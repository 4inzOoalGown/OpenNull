import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { engineFactory, hasWellFormedArguments } from '@browser/adblock-engine';
import {
  PatchHealth, SUSPEND_AFTER, YOUTUBE_PATCHES, activePatches, evaluateProbe, evaluateReport, moduleRules, patchById, patchCompatibility, sanitizeProbe, sanitizeReport,
  type PlaybackReport,
} from '@browser/youtube-module';

const library = readFileSync(join(process.cwd(), 'apps', 'desktop', 'assets', 'scriptlets', 'resources.json'), 'utf8');
const libraryEntries = JSON.parse(library).scriptlets as { name: string; aliases: string[]; requiresTrust: boolean }[];
const ALL_ON = { enabled: true, disabledPatches: [] as string[] };
const WATCH = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';

describe('YouTube module: patch registry', () => {
  it('has complete, consistent metadata', () => {
    const ids = YOUTUBE_PATCHES.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const [index, patch] of YOUTUBE_PATCHES.entries()) {
      expect(patch.id).toMatch(/^[a-z][a-z-]+$/);
      for (const text of [patch.title.de, patch.title.en, patch.description.de, patch.description.en, patch.affects, patch.conditions, patch.security, patch.sideEffects]) expect(text.length).toBeGreaterThan(3);
      expect(patch.kind === 'rules' ? patch.rules.length > 0 : patch.rules.length === 0, `${patch.id}: rules match kind`).toBe(true);
      // Dependencies exist and come earlier (no cycles).
      for (const dependency of patch.dependsOn) expect(ids.indexOf(dependency), `${patch.id} → ${dependency}`).toBeGreaterThanOrEqual(0);
      for (const dependency of patch.dependsOn) expect(ids.indexOf(dependency)).toBeLessThan(index);
      expect(patch.clientVersions.verifiedFrom <= patch.clientVersions.verifiedTo).toBe(true);
    }
    // Reacting to an ad that arrived is never labelled as prevention.
    expect(patchById('fallback-skip')!.preventive).toBe(false);
  });

  it('uses only scriptlets of the pinned library, and none that needs special trust', () => {
    const known = new Map<string, boolean>();
    for (const s of libraryEntries) for (const n of [s.name, ...s.aliases]) known.set(n.replace(/\.js$/, ''), s.requiresTrust);
    for (const patch of YOUTUBE_PATCHES) {
      for (const rule of patch.rules) {
        const match = /##\+js\(([^,)]+)/.exec(rule);
        if (!match) continue;
        const name = match[1]!.trim();
        expect(known.has(name), `${patch.id}: scriptlet ${name} exists`).toBe(true);
        expect(known.get(name), `${patch.id}: scriptlet ${name} needs no trust`).toBe(false);
      }
    }
  });

  it('compiles completely: every rule is understood and yields a well-formed script', () => {
    const text = moduleRules(ALL_ON);
    const ruleCount = YOUTUBE_PATCHES.reduce((n, p) => n + p.rules.length, 0);
    const { engine, perList } = engineFactory.compile({ lists: [{ id: 'yt', text, trusted: true }], resources: library });
    expect(perList.yt!.unsupported).toBe(0);
    expect(perList.yt!.rejected).toBe(0);
    expect(perList.yt!.networkFilters + perList.yt!.cosmeticFilters).toBe(ruleCount);
    const { scripts } = engine.getInitialCosmetics(WATCH, { styles: false, scriptlets: true });
    expect(scripts.length).toBe(YOUTUBE_PATCHES.flatMap((p) => p.rules).filter((r) => r.includes('##+js(')).length);
    for (const script of scripts) expect(hasWellFormedArguments(script)).toBe(true);
    // Nothing is injected anywhere else.
    expect(engine.getInitialCosmetics('https://example.org/', { styles: false, scriptlets: true }).scripts).toHaveLength(0);
    expect(engine.getInitialCosmetics('https://notyoutube.com/watch', { styles: false, scriptlets: true }).scripts).toHaveLength(0);
  });

  it('blocks ad requests and never content', () => {
    const { engine } = engineFactory.compile({ lists: [{ id: 'yt', text: moduleRules(ALL_ON), trusted: true }], resources: library });
    const decide = (url: string, type: string, method: string, sourceUrl = WATCH) => engine.match({ url, type, sourceUrl, method }).action;
    const video = (expire: string, extra = '') => `https://rr3---sn-4g5e6nzz.googlevideo.com/videoplayback?expire=${expire}&ei=x&source=youtube${extra}`;
    // Observed ad / decoy requests: GET, expiry more than a century ahead.
    for (const expire of ['4803619061', '7040933475', '4422794177', '5301265948', '8258243885']) expect(decide(video(expire, '&itag=18&ctier=L'), 'xhr', 'GET'), expire).toBe('block');
    expect(decide(video('4803619061', '&itag=18'), 'xhr', 'GET')).toBe('block');
    // Content: POST (current streaming), and GET with a plausible expiry – today, next year, in six years.
    expect(decide(video('1796744324', '&sabr=1'), 'xhr', 'POST')).toBe('allow');
    for (const expire of ['1796744324', '1801234567', '1987654321']) expect(decide(video(expire, '&itag=248'), 'xhr', 'GET'), expire).toBe('allow');
    expect(decide(video('4803619061'), 'xhr', 'POST')).toBe('allow');
    // Media elements (old-style progressive playback) are not touched by the rule at all.
    expect(decide(video('4803619061'), 'media', 'GET')).toBe('allow');
    // The same address requested by another site is none of this module's business.
    expect(decide(video('4803619061'), 'xhr', 'GET', 'https://other.example/')).toBe('allow');

    const mustLoad: [string, string, string][] = [
      ['https://www.youtube.com/youtubei/v1/player?prettyPrint=false', 'xhr', 'POST'],
      ['https://www.youtube.com/youtubei/v1/next?prettyPrint=false', 'xhr', 'POST'],
      ['https://www.youtube.com/youtubei/v1/browse?prettyPrint=false', 'xhr', 'POST'],
      ['https://www.youtube.com/s/player/4478f82b/player_es6.vflset/de_DE/base.js', 'script', 'GET'],
      ['https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg', 'image', 'GET'],
      ['https://www.youtube.com/api/stats/watchtime?ns=yt', 'xhr', 'GET'],
      ['https://www.youtube.com/api/stats/playback?ns=yt', 'xhr', 'GET'],
      ['https://www.youtube.com/api/timedtext?v=x&lang=de', 'xhr', 'GET'],
      ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'mainFrame', 'GET'],
    ];
    for (const [url, type, method] of mustLoad) expect(decide(url, type, method), url).toBe('allow');
    const mustNotLoad: [string, string, string][] = [
      ['https://www.youtube.com/pagead/adview?ai=x', 'image', 'GET'],
      ['https://www.youtube.com/api/stats/ads?ver=2', 'xhr', 'GET'],
      ['https://www.youtube.com/youtubei/v1/player/ad_break?prettyPrint=false', 'xhr', 'POST'],
      ['https://googleads.g.doubleclick.net/pagead/id', 'xhr', 'GET'],
    ];
    for (const [url, type, method] of mustNotLoad) expect(decide(url, type, method), url).toBe('block');
  });

  it('switches patches individually and respects dependencies', () => {
    expect(activePatches({ enabled: false, disabledPatches: [] })).toEqual([]);
    expect(moduleRules({ enabled: false, disabledPatches: [] })).toBe('');
    const withoutInitial = activePatches({ enabled: true, disabledPatches: ['initial-player-response'] }).map((p) => p.id);
    expect(withoutInitial).not.toContain('initial-player-response');
    // Depends on the one that was switched off.
    expect(withoutInitial).not.toContain('player-api-response');
    expect(withoutInitial).toContain('ad-requests');
    const suspended = activePatches(ALL_ON, new Set(['ad-requests'])).map((p) => p.id);
    expect(suspended).not.toContain('ad-requests');
    expect(moduleRules(ALL_ON, new Set(['ad-requests']))).not.toContain('pagead');
    // Same input, same text – the text identifies the compiled engine.
    expect(moduleRules(ALL_ON)).toBe(moduleRules({ enabled: true, disabledPatches: [] }));
    expect(moduleRules({ enabled: true, disabledPatches: ['does-not-exist'] })).toBe(moduleRules(ALL_ON));
  });

  it('knows which player versions it was verified with', () => {
    const patch = patchById('initial-player-response')!;
    expect(patchCompatibility(patch, '2.20261206.00.00')).toBe('verified');
    expect(patchCompatibility(patch, '2.20270301.00.00')).toBe('unverified-version');
    expect(patchCompatibility(patch, '2.20250101.00.00')).toBe('unverified-version');
    expect(patchCompatibility(patch, null)).toBe('unknown-version');
    expect(patchCompatibility(patch, 'garbage<script>')).toBe('unknown-version');
    expect(patchCompatibility({ ...patch, clientVersions: { ...patch.clientVersions, max: '2.20261231.00.00' } }, '2.20270101.00.00')).toBe('incompatible');
  });
});

describe('YouTube module: health checks and rollback', () => {
  const good: PlaybackReport = sanitizeReport({ videoId: 'dQw4w9WgXcQ', surface: 'watch', clientVersion: '2.20261206.00.00', playerBuild: '4478f82b', playerSeenAt: 800, firstPlayAt: 1500, firstFrameAt: 2100, playedSeconds: 12, observedMs: 15000, totalFrames: 300, droppedFrames: 1 });

  it('passes a clean playback and names what failed in a bad one', () => {
    expect(Object.values(evaluateReport(good)).every((r) => r !== 'fail')).toBe(true);
    const bad = evaluateReport({ ...good, initialAdKeys: ['adPlacements'], adShownMs: 4000, enforcementMessage: true, playerError: 'Fehler', firstFrameAt: null, playedSeconds: 0 });
    expect(bad).toMatchObject({ 'initial-ad-keys-absent': 'fail', 'no-ad-reached-player': 'fail', 'no-enforcement-message': 'fail', 'no-player-error': 'fail', 'playback-started': 'fail' });
    // A page that was closed right away proves nothing about playback.
    expect(evaluateReport({ ...good, firstFrameAt: null, playedSeconds: 0, observedMs: 2000 })['playback-started']).toBe('not-applicable');
    expect(evaluateProbe(sanitizeProbe({ playerAdKeys: ['adSlots'] }))['player-ad-keys-absent']).toBe('fail');
  });

  it('suspends a rule patch after repeated failures, keeps the others, and can be reset', () => {
    const health = new PatchHealth();
    const active = () => activePatches(ALL_ON, health.suspended);
    const failing = evaluateProbe(sanitizeProbe({ initialAdKeys: ['adPlacements'] }));
    for (let i = 1; i < SUSPEND_AFTER; i++) expect(health.record(failing, '2.20261206.00.00', active())).toEqual([]);
    expect(health.record(failing, '2.20261206.00.00', active())).toEqual(['initial-player-response']);
    expect(health.suspended.has('initial-player-response')).toBe(true);
    const status = health.status(ALL_ON);
    expect(status.find((s) => s.id === 'initial-player-response')).toMatchObject({ state: 'suspended', failures: SUSPEND_AFTER, lastFailed: ['initial-ad-keys-absent'] });
    // Its dependant stops with it; unrelated patches keep running.
    expect(status.find((s) => s.id === 'player-api-response')!.state).toBe('inactive-dependency');
    expect(status.find((s) => s.id === 'ad-requests')!.state).toBe('active');
    expect(active().map((p) => p.id)).not.toContain('initial-player-response');
    // Not suspended twice.
    expect(health.record(failing, null, active())).toEqual([]);
    health.reset('initial-player-response');
    expect(health.status(ALL_ON).find((s) => s.id === 'initial-player-response')).toMatchObject({ state: 'active', failures: 0 });
  });

  it('a success in between resets the count; observers are never suspended', () => {
    const health = new PatchHealth();
    const active = activePatches(ALL_ON);
    const fail = evaluateProbe(sanitizeProbe({ initialAdKeys: ['adSlots'] }));
    const pass = evaluateProbe(sanitizeProbe({}));
    for (let i = 0; i < SUSPEND_AFTER * 2; i++) {
      health.record(fail, null, active);
      health.record(pass, null, active);
    }
    expect(health.suspended.size).toBe(0);
    const warned = evaluateReport({ ...good, enforcementMessage: true });
    for (let i = 0; i < SUSPEND_AFTER + 2; i++) health.record(warned, null, active);
    expect(health.suspended.size).toBe(0);
    expect(health.status(ALL_ON).find((s) => s.id === 'playback-watch')).toMatchObject({ state: 'active', lastFailed: ['no-enforcement-message'] });
    expect(health.status({ enabled: true, disabledPatches: ['shorts-feed'] }).find((s) => s.id === 'shorts-feed')!.state).toBe('disabled');
    expect(health.status({ enabled: false, disabledPatches: [] }).every((s) => s.state === 'disabled')).toBe(true);
  });
});

describe('YouTube module: reports from pages are untrusted input', () => {
  it('keeps only well-formed, bounded values and no addresses', () => {
    const report = sanitizeReport({
      videoId: '../../etc/passwd', surface: 'evil', clientVersion: '2.2026<script>', playerBuild: 'x'.repeat(500), initialAdKeys: ['adPlacements', '__proto__', 7, 'cookie'], playerAdKeys: 'adSlots',
      playerSeenAt: -5, firstPlayAt: Number.POSITIVE_INFINITY, firstFrameAt: '12', bufferingMs: 1e15, adShownMs: Number.NaN, adsSkipped: 1e9, enforcementMessage: 'yes',
      playerError: `Fehler\nsiehe https://accounts.example/token?sid=SECRET ${'x'.repeat(500)}`, totalFrames: -1, droppedFrames: 1.7, playedSeconds: 1e9, observedMs: {}, cookie: 'SID=secret', extra: { nested: true },
    });
    expect(report).toMatchObject({ videoId: null, surface: 'other', clientVersion: null, playerBuild: null, initialAdKeys: ['adPlacements'], playerAdKeys: [], playerSeenAt: null, firstPlayAt: null, firstFrameAt: null, adShownMs: 0, adsSkipped: 1000, enforcementMessage: false, totalFrames: 0, droppedFrames: 2, playedSeconds: 86400, observedMs: 0 });
    expect(report.bufferingMs).toBe(86_400_000);
    expect(report.playerError).not.toContain('SECRET');
    expect(report.playerError).not.toContain('\n');
    expect(report.playerError!.length).toBeLessThanOrEqual(160);
    expect(Object.keys(report)).not.toContain('cookie');
    expect(Object.keys(report)).not.toContain('extra');
    for (const junk of [null, undefined, 5, 'text', [], () => 1]) expect(sanitizeReport(junk).videoId).toBeNull();
  });
});
