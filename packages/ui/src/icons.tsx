/**
 * The complete icon set. Icons are simple 16×16 stroke drawings created for
 * this project; replace this file to change the icon style.
 */
import type { ReactElement } from 'react';

const PATHS = {
  back: 'M10 3 5 8l5 5',
  forward: 'M6 3l5 5-5 5',
  reload: 'M13 8a5 5 0 1 1-1.5-3.5M13 2.5V5h-2.5',
  stop: 'M4 4l8 8M12 4l-8 8',
  close: 'M4.5 4.5l7 7M11.5 4.5l-7 7',
  plus: 'M8 3v10M3 8h10',
  menu: 'M3 4.5h10M3 8h10M3 11.5h10',
  shield: 'M8 1.8 13 3.6v4.1c0 3-2.1 5.3-5 6.5-2.9-1.2-5-3.5-5-6.5V3.6L8 1.8Z',
  shieldCheck: 'M8 1.8 13 3.6v4.1c0 3-2.1 5.3-5 6.5-2.9-1.2-5-3.5-5-6.5V3.6L8 1.8ZM5.8 8l1.6 1.6 2.9-3',
  shieldOff: 'M8 1.8 13 3.6v4.1c0 3-2.1 5.3-5 6.5-2.9-1.2-5-3.5-5-6.5V3.6L8 1.8ZM3 2.5l10 11',
  lock: 'M4.5 7.5h7v5.5h-7zM6 7.5V5.5a2 2 0 0 1 4 0v2',
  warning: 'M8 2.5 14 13H2L8 2.5ZM8 6.5v3M8 11.2v.3',
  info: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12ZM8 7.2V11M8 5v.3',
  star: 'M8 2.2l1.8 3.7 4 .6-2.9 2.8.7 4L8 11.4l-3.6 1.9.7-4L2.2 6.5l4-.6L8 2.2Z',
  download: 'M8 2.5v8M4.8 7.5 8 10.7l3.2-3.2M3 13.5h10',
  search: 'M7 11.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9ZM10.3 10.3 13.5 13.5',
  globe: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12ZM2 8h12M8 2c1.8 1.6 2.6 3.6 2.6 6S9.8 12.4 8 14C6.2 12.4 5.4 10.4 5.4 8S6.2 3.6 8 2Z',
  history: 'M8 14A6 6 0 1 0 2.8 5M2.5 2.5V5H5M8 5v3.2l2.2 1.3',
  folder: 'M2 4.5h4l1.3 1.5H14v6.5H2z',
  settings: 'M8 10.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4ZM8 1.8v1.7M8 12.5v1.7M1.8 8h1.7M12.5 8h1.7M3.6 3.6l1.2 1.2M11.2 11.2l1.2 1.2M12.4 3.6l-1.2 1.2M4.8 11.2l-1.2 1.2',
  volume: 'M2.5 6.2h2.3L8 3.5v9L4.8 9.8H2.5zM10.5 6a3 3 0 0 1 0 4M12 4.3a5.2 5.2 0 0 1 0 7.4',
  mute: 'M2.5 6.2h2.3L8 3.5v9L4.8 9.8H2.5zM10.5 6.2l3.3 3.6M13.8 6.2l-3.3 3.6',
  pin: 'M6 2.5h4l-.6 4 2.1 2.2H4.5l2.1-2.2L6 2.5ZM8 8.7v4.8',
  trash: 'M3.5 4.5h9M6.2 4.5V3h3.6v1.5M4.8 4.5l.5 8.5h5.4l.5-8.5',
  eyeOff: 'M2 8s2.2-4 6-4 6 4 6 4-2.2 4-6 4-6-4-6-4ZM8 9.8a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6ZM3 2.5l10 11',
  gauge: 'M2.5 11.5a5.8 5.8 0 1 1 11 0M8 10.5l2.8-3.8',
  check: 'M3.5 8.5l3 3 6-6.5',
  chevronDown: 'M4 6l4 4 4-4',
  chevronRight: 'M6 4l4 4-4 4',
  external: 'M9 3h4v4M13 3 7.5 8.5M11 9.5V13H3V5h3.5',
  pause: 'M5.5 3.5v9M10.5 3.5v9',
  play: 'M5 3.5v9l7-4.5-7-4.5Z',
  home: 'M2.5 7.5 8 3l5.5 4.5M4 6.5V13h8V6.5',
  window: 'M2.5 3.5h11v9h-11zM2.5 6h11',
  popup: 'M2.5 5h8v8h-8zM5.5 5V2.5h8v8H11',
  cookie: 'M8 2a6 6 0 1 0 6 6 2.5 2.5 0 0 1-3-3 2.5 2.5 0 0 1-3-3ZM6 7.5v.2M9.5 10.5v.2M6.5 11v.2',
  keyboard: 'M1.8 4.5h12.4v7H1.8zM4 7h.2M6.5 7h.2M9 7h.2M11.5 7h.2M5 9.5h6',
  file: 'M4 2.5h5l3 3V13.5H4zM9 2.5v3h3',
  moon: 'M13.2 9.6A5.6 5.6 0 1 1 6.4 2.8a4.4 4.4 0 0 0 6.8 6.8Z',
  sun: 'M8 10.7a2.7 2.7 0 1 0 0-5.4 2.7 2.7 0 0 0 0 5.4ZM8 1.6v1.5M8 12.9v1.5M1.6 8h1.5M12.9 8h1.5M3.5 3.5l1 1M11.5 11.5l1 1M12.5 3.5l-1 1M4.5 11.5l-1 1',
  gesture: 'M3 12.5c1.5-4 3-6 4.5-6s1.5 3 3 3 2-2 2.5-4M10.5 4.5h2.5V7',
  onion: 'M8 2.2c-.5 1.3-1.2 2-2.5 3C4.1 6.3 3 7.6 3 9.5 3 12.3 5.2 14 8 14s5-1.7 5-4.5c0-1.9-1.1-3.2-2.5-4.3C9.2 4.2 8.5 3.5 8 2.2ZM8 6c-1 1-1.7 2-1.7 3.6S7 12.4 8 13.2M8 6c1 1 1.7 2 1.7 3.6S9 12.4 8 13.2',
  palette: 'M8 14a6 6 0 1 1 6-6c0 1.7-1.3 2.5-2.7 2.5H10a1.3 1.3 0 0 0-1 2.2c.4.5.1 1.3-1 1.3ZM5 7.5v.2M7 5v.2M10 5.2v.2',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 16, filled = false }: { name: IconName; size?: number; filled?: boolean }): ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  );
}
