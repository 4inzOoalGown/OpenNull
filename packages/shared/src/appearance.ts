/**
 * Accent colours of the browser interface. A preset has a tuned variant for the light and the
 * dark scheme; a colour of the user's own choice ('#rrggbb') is adapted to each scheme so that
 * text on it and it on the frame stay readable.
 */
export const ACCENT_PRESETS = {
  green: { light: '#12824c', dark: '#2fc27a' },
  blue: { light: '#1f66c9', dark: '#6aa8ff' },
  purple: { light: '#6d45c4', dark: '#b193ff' },
  pink: { light: '#b3307a', dark: '#f07cc0' },
  red: { light: '#bd2c2c', dark: '#ff7b7b' },
  orange: { light: '#a8520a', dark: '#f5a04a' },
  teal: { light: '#0d7686', dark: '#4cc9dd' },
  grey: { light: '#55555f', dark: '#b4b4bf' },
} as const;
export type AccentPreset = keyof typeof ACCENT_PRESETS;
export const ACCENT_PRESET_IDS = Object.keys(ACCENT_PRESETS) as AccentPreset[];
export const DEFAULT_ACCENT: AccentPreset = 'green';

const HEX = /^#[0-9a-f]{6}$/;

export function isValidAccent(value: string): boolean {
  return Object.hasOwn(ACCENT_PRESETS, value) || HEX.test(value);
}

type Rgb = [number, number, number];
const toRgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const toHex = (rgb: Rgb): string => `#${rgb.map((c) => Math.round(Math.max(0, Math.min(255, c))).toString(16).padStart(2, '0')).join('')}`;
const mix = (a: Rgb, b: Rgb, amount: number): Rgb => a.map((c, i) => c + (b[i]! - c) * amount) as Rgb;

/** WCAG relative luminance, 0 (black) … 1 (white). */
export function luminance(hex: string): number {
  const [r, g, b] = toRgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Frame colours of the two schemes (tokens.css); the accent has to stand out against them. */
const FRAME = { light: '#f7f7f9', dark: '#26262a' } as const;

const TEXT_LIGHT = '#ffffff';
const TEXT_DARK = '#111114';
const textOn = (accent: string): string => (contrastRatio(accent, TEXT_LIGHT) >= contrastRatio(accent, TEXT_DARK) ? TEXT_LIGHT : TEXT_DARK);
const readable = (accent: string, frame: string): boolean => contrastRatio(accent, frame) >= 3 && contrastRatio(accent, textOn(accent)) >= 4.5;

/**
 * Moves a colour towards black (light scheme) or white (dark scheme) until it stands out against
 * the frame (3:1) and text on it is readable (4.5:1). Both improve in that direction.
 */
function makeReadable(hex: string, scheme: 'light' | 'dark'): string {
  const towards: Rgb = scheme === 'light' ? [0, 0, 0] : [255, 255, 255];
  let rgb = toRgb(hex);
  for (let step = 0; step < 20 && !readable(toHex(rgb), FRAME[scheme]); step++) rgb = mix(rgb, towards, 0.12);
  return toHex(rgb);
}

export interface AccentColours {
  accent: string;
  /** Text and icons drawn on the accent colour. */
  onAccent: string;
}

/** The accent for one scheme. Unknown values fall back to the default preset. */
export function accentColours(value: string, scheme: 'light' | 'dark'): AccentColours {
  let accent: string;
  if (Object.hasOwn(ACCENT_PRESETS, value)) accent = ACCENT_PRESETS[value as AccentPreset][scheme];
  else if (HEX.test(value)) accent = makeReadable(value, scheme);
  else accent = ACCENT_PRESETS[DEFAULT_ACCENT][scheme];
  return { accent, onAccent: textOn(accent) };
}
