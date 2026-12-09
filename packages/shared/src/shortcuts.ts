/** Keyboard shortcuts handled centrally in the main process (see shortcuts.ts in the desktop app). */
export interface ShortcutDef {
  id: string;
  /** Normalised accelerator: modifiers in the order Ctrl+Alt+Shift, then the key. */
  accelerator: string;
}

export const SHORTCUTS: readonly ShortcutDef[] = [
  { id: 'new-tab', accelerator: 'Ctrl+T' },
  { id: 'close-tab', accelerator: 'Ctrl+W' },
  { id: 'reopen-tab', accelerator: 'Ctrl+Shift+T' },
  { id: 'new-window', accelerator: 'Ctrl+N' },
  { id: 'new-private-window', accelerator: 'Ctrl+Shift+N' },
  { id: 'new-onion-window', accelerator: 'Alt+Shift+N' },
  { id: 'next-tab', accelerator: 'Ctrl+Tab' },
  { id: 'prev-tab', accelerator: 'Ctrl+Shift+Tab' },
  { id: 'focus-address', accelerator: 'Ctrl+L' },
  { id: 'focus-address-alt', accelerator: 'F6' },
  { id: 'reload', accelerator: 'Ctrl+R' },
  { id: 'reload-f5', accelerator: 'F5' },
  { id: 'hard-reload', accelerator: 'Ctrl+Shift+R' },
  { id: 'stop', accelerator: 'Escape' },
  { id: 'back', accelerator: 'Alt+ArrowLeft' },
  { id: 'forward', accelerator: 'Alt+ArrowRight' },
  { id: 'home', accelerator: 'Alt+Home' },
  { id: 'find', accelerator: 'Ctrl+F' },
  { id: 'zoom-in', accelerator: 'Ctrl++' },
  { id: 'zoom-in-alt', accelerator: 'Ctrl+=' },
  { id: 'zoom-out', accelerator: 'Ctrl+-' },
  { id: 'zoom-reset', accelerator: 'Ctrl+0' },
  { id: 'fullscreen', accelerator: 'F11' },
  { id: 'print', accelerator: 'Ctrl+P' },
  { id: 'bookmark', accelerator: 'Ctrl+D' },
  { id: 'bookmarks', accelerator: 'Ctrl+Shift+O' },
  { id: 'toggle-bookmarks-bar', accelerator: 'Ctrl+Shift+B' },
  { id: 'history', accelerator: 'Ctrl+H' },
  { id: 'downloads', accelerator: 'Ctrl+J' },
  { id: 'task-manager', accelerator: 'Shift+Escape' },
  { id: 'devtools', accelerator: 'F12' },
  { id: 'devtools-alt', accelerator: 'Ctrl+Shift+I' },
  { id: 'settings', accelerator: 'Ctrl+,' },
  { id: 'clear-data', accelerator: 'Ctrl+Shift+Delete' },
  ...Array.from({ length: 9 }, (_, i) => ({ id: `tab-${i + 1}`, accelerator: `Ctrl+${i + 1}` })),
];

export interface KeyInput {
  key: string;
  control: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
}

/** Normalises a key event to the accelerator format above. `meta` counts as Ctrl on macOS. */
export function acceleratorFromInput(input: KeyInput, isMac = false): string {
  const parts: string[] = [];
  if (isMac ? input.meta : input.control) parts.push('Ctrl');
  if (input.alt) parts.push('Alt');
  if (input.shift) parts.push('Shift');
  let key = input.key;
  if (key.length === 1) key = key.toUpperCase();
  if (key === ' ') key = 'Space';
  // Shift+= arrives as "+", Shift+- as "_": treat as zoom keys without the Shift modifier.
  if (key === '+' || key === '_') {
    const i = parts.indexOf('Shift');
    if (i >= 0) parts.splice(i, 1);
    if (key === '_') key = '-';
  }
  parts.push(key);
  return parts.join('+');
}

const SHORTCUT_MAP = new Map(SHORTCUTS.map((s) => [s.accelerator, s.id]));
export function matchShortcut(input: KeyInput, isMac = false): string | null {
  return SHORTCUT_MAP.get(acceleratorFromInput(input, isMac)) ?? null;
}
