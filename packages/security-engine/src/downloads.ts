import { basename, extname, join, resolve, sep } from 'node:path';

/** Extensions that can execute code on Windows, macOS or Linux when opened. */
const DANGEROUS_EXTENSIONS = new Set([
  'exe', 'msi', 'msix', 'msixbundle', 'appx', 'appxbundle', 'bat', 'cmd', 'com', 'scr', 'pif', 'cpl', 'dll', 'sys', 'drv',
  'ps1', 'psm1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'hta', 'jar', 'reg', 'lnk', 'url', 'scf', 'inf', 'msc', 'gadget',
  'application', 'appref-ms', 'settingcontent-ms', 'iso', 'img', 'vhd', 'vhdx', 'chm', 'xll', 'docm', 'xlsm', 'pptm', 'dotm',
  'app', 'dmg', 'pkg', 'command', 'sh', 'bash', 'run', 'deb', 'rpm', 'appimage', 'desktop', 'apk', 'py', 'pyw', 'rb', 'pl',
]);
const RESERVED_WINDOWS = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

export function isDangerousFilename(filename: string): boolean {
  const lower = filename.toLowerCase().replace(/[. ]+$/, '');
  const ext = extname(lower).slice(1);
  if (DANGEROUS_EXTENSIONS.has(ext)) return true;
  // "invoice.pdf.exe" style double extensions and right-to-left override tricks.
  return /[‪-‮⁦-⁩]/.test(filename);
}

/**
 * Produces a safe file name: no path components, no control characters, no
 * reserved device names, no trailing dots/spaces, bounded length.
 */
export function sanitizeFilename(suggested: string): string {
  let name = basename(suggested.replace(/\\/g, '/'));
  name = name.replace(/[\u0000-\u001f\u007f<>:"/\\|?*‪-‮⁦-⁩]/g, '_');
  name = name.replace(/^[. ]+/, '').replace(/[. ]+$/, '');
  if (name === '' || name === '.' || name === '..') name = 'download';
  if (RESERVED_WINDOWS.test(name)) name = `_${name}`;
  if (name.length > 180) {
    const ext = extname(name).slice(0, 20);
    name = name.slice(0, 180 - ext.length) + ext;
  }
  return name;
}

/** Joins directory and file name and guarantees the result stays inside the directory. */
export function resolveInside(directory: string, filename: string): string {
  const dir = resolve(directory);
  const target = resolve(join(dir, sanitizeFilename(filename)));
  if (target !== dir && !target.startsWith(dir + sep)) throw new Error('path escapes download directory');
  return target;
}

/** Finds a free name ("file (1).ext") so existing files are never overwritten. */
export function uniquePath(directory: string, filename: string, exists: (path: string) => boolean): string {
  const first = resolveInside(directory, filename);
  if (!exists(first)) return first;
  const safe = basename(first);
  const ext = extname(safe);
  const stem = safe.slice(0, safe.length - ext.length);
  for (let i = 1; i < 10_000; i++) {
    const candidate = resolveInside(directory, `${stem} (${i})${ext}`);
    if (!exists(candidate)) return candidate;
  }
  throw new Error('no free file name found');
}
