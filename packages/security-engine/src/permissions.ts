import type { PermissionName } from '@browser/shared';

/** Maps Electron/Chromium permission identifiers to the permissions this browser manages. Anything else is denied. */
const ELECTRON_TO_PERMISSION: Record<string, PermissionName> = {
  geolocation: 'geolocation',
  notifications: 'notifications',
  midi: 'midi',
  midiSysex: 'midi',
  'clipboard-read': 'clipboard-read',
  'clipboard-sanitized-write': 'clipboard-write',
  fullscreen: 'fullscreen',
  pointerLock: 'pointer-lock',
  'display-capture': 'screen',
  usb: 'usb',
  hid: 'hid',
  serial: 'serial',
  bluetooth: 'bluetooth',
  fileSystem: 'filesystem',
};

export function mapElectronPermission(permission: string, mediaTypes?: readonly string[]): PermissionName[] {
  if (permission === 'media') {
    const out: PermissionName[] = [];
    if (mediaTypes?.includes('video')) out.push('camera');
    if (mediaTypes?.includes('audio')) out.push('microphone');
    return out;
  }
  // Own-property check: names like "__proto__" must not resolve to inherited members.
  return Object.hasOwn(ELECTRON_TO_PERMISSION, permission) ? [ELECTRON_TO_PERMISSION[permission]!] : [];
}

/** Granted without a prompt: harmless and expected to "just work" after a user gesture. */
export const AUTO_GRANTED: ReadonlySet<PermissionName> = new Set(['fullscreen', 'pointer-lock', 'clipboard-write']);

/** Never granted in this version – no secure device chooser exists yet. */
export const ALWAYS_DENIED: ReadonlySet<PermissionName> = new Set(['usb', 'bluetooth', 'hid', 'serial', 'filesystem', 'screen']);

/** Only secure origins may ask for powerful permissions. */
export function isPermissionCapableOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return url.protocol === 'https:' || url.hostname === 'localhost' || url.hostname.endsWith('.localhost') || url.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}
