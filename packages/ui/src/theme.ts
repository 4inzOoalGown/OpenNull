import { useEffect } from 'react';
import { accentColours, type Settings } from '@browser/shared';

/**
 * Applies the user's appearance choices to the document: the accent colour for both schemes
 * (tokens.css picks the one of the active scheme) and, in the toolbar only, the tinted frame.
 */
export function useAppearance(settings: Settings | undefined, surface: 'toolbar' | 'page'): void {
  const accent = settings?.appearance.accent;
  const tint = surface === 'toolbar' && (settings?.appearance.tintFrame ?? false);
  useEffect(() => {
    const root = document.documentElement;
    if (!accent) return;
    for (const scheme of ['light', 'dark'] as const) {
      const colours = accentColours(accent, scheme);
      root.style.setProperty(`--accent-${scheme}`, colours.accent);
      root.style.setProperty(`--on-accent-${scheme}`, colours.onAccent);
    }
  }, [accent]);
  useEffect(() => {
    document.documentElement.dataset.tint = String(tint);
  }, [tint]);
}
