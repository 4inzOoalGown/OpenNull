/**
 * Command-line switches that switch off a protection of the browser. Anyone who can place a shortcut or
 * start the program with arguments could otherwise run the user's browser without certificate checks,
 * without sandbox or with a debugging port through which every page and cookie can be read.
 *
 * The installed and the portable program ignore them. Development and test builds keep them (the
 * automated tests and measurements rely on some of them).
 */
export const UNSAFE_SWITCHES = [
  // certificates and transport security
  'ignore-certificate-errors',
  'ignore-certificate-errors-spki-list',
  'ignore-urlfetcher-cert-requests',
  'unsafely-treat-insecure-origin-as-secure',
  'allow-running-insecure-content',
  // web security and process isolation
  'disable-web-security',
  'disable-site-isolation-trials',
  'disable-gpu-sandbox',
  // name resolution and the Node inspector (the latter is also switched off by a fuse in the package)
  'host-rules',
  'host-resolver-rules',
  'inspect',
  'inspect-brk',
  'inspect-port',
] as const;

/**
 * Switches Chromium acts on before any code of this application runs: the sandbox is set up (or not)
 * and the JavaScript engine configured during process start. Removing them afterwards is too late –
 * without the sandbox switch the browser would even hang. The program refuses to start instead.
 * (Verified against a packaged build: scripts/compare/verify-hardening.mjs.)
 */
export const REFUSED_SWITCHES = ['no-sandbox', 'disable-setuid-sandbox', 'js-flags'] as const;

/** Remote debugging gives full control over every page, cookie and stored password field. */
export const REMOTE_DEBUGGING_SWITCHES = ['remote-debugging-port', 'remote-debugging-pipe', 'remote-debugging-address'] as const;

interface CommandLine {
  hasSwitch(name: string): boolean;
  removeSwitch(name: string): void;
}

/**
 * Which switches must be removed. Remote debugging stays possible with an explicitly chosen, separate
 * profile (`--user-data-dir`), as in Chrome since version 136: it can then not reach the user's real
 * profile, and test automation keeps working.
 */
export function switchesToRemove(has: (name: string) => boolean, isPackaged: boolean): string[] {
  if (!isPackaged) return [];
  const remove: string[] = UNSAFE_SWITCHES.filter((name) => has(name));
  if (!has('user-data-dir')) remove.push(...REMOTE_DEBUGGING_SWITCHES.filter((name) => has(name)));
  return remove;
}

/** Switches present that make the packaged program refuse to start. */
export function refusedSwitches(has: (name: string) => boolean, isPackaged: boolean): string[] {
  return isPackaged ? REFUSED_SWITCHES.filter((name) => has(name)) : [];
}

/**
 * Must run before Electron's 'ready' event, while Chromium has not read the removable switches yet.
 * Returns what was removed and what makes the start impossible (the caller ends the program then).
 */
export function hardenCommandLine(commandLine: CommandLine, isPackaged: boolean, warn: (message: string) => void = (m) => console.warn(m)): { removed: string[]; refused: string[] } {
  const has = (name: string) => commandLine.hasSwitch(name);
  const refused = refusedSwitches(has, isPackaged);
  const removed = switchesToRemove(has, isPackaged);
  for (const name of removed) commandLine.removeSwitch(name);
  if (removed.length) warn(`[security] ignored command-line switches: ${removed.map((n) => `--${n}`).join(' ')}`);
  if (refused.length) warn(`[security] refusing to start with: ${refused.map((n) => `--${n}`).join(' ')}`);
  return { removed, refused };
}
