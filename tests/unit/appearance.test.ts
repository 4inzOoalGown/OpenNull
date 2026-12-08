import { describe, expect, it } from 'vitest';
import { ACCENT_PRESET_IDS, ACCENT_PRESETS, DEFAULT_SETTINGS, GestureTracker, accentColours, contrastRatio, isValidAccent, sanitizeSettings, SITE_SETTING_KEYS } from '@browser/shared';

const FRAME = { light: '#f7f7f9', dark: '#26262a' } as const;

describe('accent colours', () => {
  it('accept presets and #rrggbb, nothing else', () => {
    for (const id of ACCENT_PRESET_IDS) expect(isValidAccent(id)).toBe(true);
    for (const ok of ['#000000', '#ff8800', '#a1b2c3']) expect(isValidAccent(ok)).toBe(true);
    for (const bad of ['', 'Green', '#FF8800', '#fff', '#ff88001', 'red;}body{display:none', 'constructor', '__proto__', 'var(--x)']) expect(isValidAccent(bad)).toBe(false);
  });

  it('settings keep a valid accent and drop an invalid one', () => {
    expect(sanitizeSettings({ appearance: { accent: '#ff8800' } }).appearance.accent).toBe('#ff8800');
    expect(sanitizeSettings({ appearance: { accent: 'blue' } }).appearance.accent).toBe('blue');
    expect(sanitizeSettings({ appearance: { accent: 'url(x)' } }).appearance.accent).toBe(DEFAULT_SETTINGS.appearance.accent);
    expect(sanitizeSettings({ appearance: { accent: 5 } }).appearance.accent).toBe(DEFAULT_SETTINGS.appearance.accent);
  });

  it('every preset and scheme is readable: text on the accent ≥ 4.5:1, accent on the frame ≥ 3:1', () => {
    for (const id of ACCENT_PRESET_IDS) {
      for (const scheme of ['light', 'dark'] as const) {
        const { accent, onAccent } = accentColours(id, scheme);
        expect(accent).toBe(ACCENT_PRESETS[id][scheme]);
        expect(contrastRatio(accent, onAccent), `${id}/${scheme} text`).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(accent, FRAME[scheme]), `${id}/${scheme} frame`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it('a custom colour is adapted until it stands out against the frame of each scheme', () => {
    for (const hex of ['#ffff00', '#000000', '#ffffff', '#7f7f7f', '#3a7bd5', '#00ff00']) {
      for (const scheme of ['light', 'dark'] as const) {
        const { accent, onAccent } = accentColours(hex, scheme);
        expect(accent).toMatch(/^#[0-9a-f]{6}$/);
        expect(contrastRatio(accent, FRAME[scheme]), `${hex}/${scheme}`).toBeGreaterThanOrEqual(3);
        expect(contrastRatio(accent, onAccent), `${hex}/${scheme} text`).toBeGreaterThanOrEqual(4.5);
      }
    }
    // A colour that already works is left alone.
    expect(accentColours('#1f66c9', 'light').accent).toBe('#1f66c9');
  });

  it('unknown values fall back to the default preset', () => {
    expect(accentColours('nonsense', 'dark').accent).toBe(ACCENT_PRESETS.green.dark);
  });
});

describe('page colour exceptions', () => {
  it('are a per-site setting', () => {
    expect(SITE_SETTING_KEYS).toContain('darkMode');
    expect(DEFAULT_SETTINGS.appearance.forceDarkPages).toBe(false);
  });
});

describe('mouse gestures', () => {
  const draw = (points: [number, number][]) => {
    const g = new GestureTracker();
    g.start(...points[0]!);
    for (const p of points.slice(1)) g.move(...p);
    return { drawing: g.drawing, pattern: g.pattern, action: g.end() };
  };

  it('recognise the five gestures', () => {
    expect(draw([[200, 200], [150, 205], [100, 210]]).action).toBe('back');
    expect(draw([[200, 200], [260, 195]]).action).toBe('forward');
    expect(draw([[200, 200], [205, 260]]).action).toBe('new-tab');
    expect(draw([[200, 200], [200, 260], [260, 262]]).action).toBe('close-tab');
    expect(draw([[200, 200], [202, 140], [200, 210]]).action).toBe('reload');
  });

  it('small movements are a plain right-click, not a gesture', () => {
    const result = draw([[200, 200], [210, 205], [220, 190], [225, 210]]);
    expect(result).toEqual({ drawing: false, pattern: '', action: null });
  });

  it('a long stroke in one direction counts once', () => {
    expect(draw([[0, 0], [40, 2], [90, 5], [140, 3], [300, 8]]).pattern).toBe('R');
  });

  it('unknown patterns do nothing', () => {
    const result = draw([[200, 200], [140, 200], [140, 140]]);
    expect(result.drawing).toBe(true);
    expect(result.pattern).toBe('LU');
    expect(result.action).toBeNull();
  });

  it('end() and cancel() reset the tracker', () => {
    const g = new GestureTracker();
    g.start(0, 0);
    g.move(-100, 0);
    g.cancel();
    expect(g.active).toBe(false);
    expect(g.end()).toBeNull();
    g.move(-200, 0);
    expect(g.drawing).toBe(false);
  });
});
