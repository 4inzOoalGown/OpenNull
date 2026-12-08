// Black-box check of the command-line hardening in a packaged build (SEC-006).
//   node scripts/compare/verify-hardening.mjs <unpacked OpenNull.exe> <portable .exe>
// 1. Portable program with --remote-debugging-port and no separate profile: the port must stay closed.
// 2. Separate test profile (debugging allowed) plus switches that would disable protections: the
//    protections must still be in force (certificate error, sandboxed renderers, same-origin policy).
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { launch, sleep } from './lib.mjs';

const [unpacked, portable] = process.argv.slice(2);
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? `  ${JSON.stringify(detail).slice(0, 300)}` : ''}`);
};
const ps = (command) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8' }).trim();
/**
 * Ends the test instance started with this debugging port, with all its child processes. (The portable
 * program unpacks itself into a temporary folder of its own, so its processes cannot be found by folder.)
 */
const killByPort = (port) => {
  const ids = ps(`@(Get-CimInstance Win32_Process -Filter "Name='OpenNull.exe'" | Where-Object { $_.CommandLine -like '*--remote-debugging-port=${port}*' } | ForEach-Object { $_.ProcessId }) -join ','`);
  for (const id of ids.split(',').filter(Boolean)) {
    try {
      execFileSync('taskkill.exe', ['/PID', id, '/T', '/F'], { stdio: 'ignore' });
    } catch {
      /* already gone */
    }
  }
};

// ------------------------------------------------------------------ 1. portable, no separate profile
{
  const dir = mkdtempSync(join(tmpdir(), 'harden-portable-'));
  const exe = join(dir, basename(portable));
  copyFileSync(portable, exe);
  const port = 9300 + Math.floor(Math.random() * 500);
  const child = spawn(exe, [`--remote-debugging-port=${port}`, 'https://example.com/'], { stdio: 'ignore', detached: false });
  let open = false;
  let started = false;
  for (let i = 0; i < 25; i++) {
    await sleep(1000);
    started ||= ps(`@(Get-Process -Name OpenNull -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '*Temp*' }).Count`) !== '0';
    open = await fetch(`http://127.0.0.1:${port}/json/version`).then(() => true, () => false);
    if (open) break;
  }
  check('portable program started', started);
  check('remote debugging refused without a separate profile', started && !open, { port, open });
  try {
    child.kill();
  } catch {
    /* ignore */
  }
  killByPort(port);
  await sleep(2000);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}

// ------------------------------------------------------------------ 2. switches that would disable protections
{
  const profileDir = mkdtempSync(join(tmpdir(), 'harden-profile-'));
  const browser = await launch({ label: 'packaged', kind: 'cdp', exe: unpacked, opennull: true }, {
    url: 'https://example.com/', profileDir,
    args: ['--ignore-certificate-errors', '--disable-gpu-sandbox', '--disable-web-security', '--allow-running-insecure-content'],
  });
  try {
    check('remote debugging allowed with a separate profile (test automation)', true);
    const { page } = browser;
    await sleep(2000);
    // Same-origin policy: reading another site's response without CORS must fail.
    const crossOrigin = await page.evaluate(`fetch('https://example.org/', { mode: 'cors' }).then(() => 'read', (e) => 'blocked: ' + e.message)`);
    check('same-origin policy in force despite --disable-web-security', String(crossOrigin).startsWith('blocked'), crossOrigin);
    // Renderer processes: none may run without sandbox.
    const renderers = JSON.parse(ps(`@(Get-CimInstance Win32_Process -Filter "Name='OpenNull.exe'" | Where-Object { $_.CommandLine -like '*${profileDir}*' -and $_.CommandLine -like '*--type=renderer*' } | ForEach-Object { [bool]($_.CommandLine -like '*--no-sandbox*') }) | ConvertTo-Json -Compress`) || '[]');
    const list = Array.isArray(renderers) ? renderers : [renderers];
    check('all renderer processes sandboxed', list.length > 0 && list.every((noSandbox) => noSandbox === false), { renderers: list.length, withoutSandbox: list.filter(Boolean).length });
    // The main process keeps its original command line as Windows recorded it; what counts is the GPU process.
    const gpuSandboxOff = ps(`@(Get-CimInstance Win32_Process -Filter "Name='OpenNull.exe'" | Where-Object { $_.CommandLine -like '*${profileDir}*' -and $_.CommandLine -like '*--type=gpu-process*' -and $_.CommandLine -like '*--disable-gpu-sandbox*' }).Count`);
    check('GPU process sandboxed despite --disable-gpu-sandbox', gpuSandboxOff === '0', { gpuProcessesWithSwitch: Number(gpuSandboxOff) });
    // Certificate errors: a site with an expired certificate must not load.
    await page.navigate('https://expired.badssl.com/');
    await sleep(6000);
    const loaded = await page.evaluate(`document.body ? document.body.innerText.slice(0, 80) : ''`).catch((e) => `error: ${e.message}`);
    const shown = /expired\./i.test(String(loaded)) && !/error/i.test(String(loaded));
    check('expired certificate still refused despite --ignore-certificate-errors', !shown, { pageText: loaded });
  } finally {
    await browser.close();
    rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
}
// ------------------------------------------------------------------ 3. switches that make the program refuse to start
for (const refused of ['--no-sandbox', '--js-flags=--expose-gc']) {
  const profileDir = mkdtempSync(join(tmpdir(), 'harden-refuse-'));
  const port = 9300 + Math.floor(Math.random() * 500);
  const child = spawn(unpacked, [`--user-data-dir=${profileDir}`, `--remote-debugging-port=${port}`, refused, 'https://example.com/'], { stdio: 'ignore' });
  await sleep(10_000);
  const open = await fetch(`http://127.0.0.1:${port}/json/version`).then(() => true, () => false);
  const renderers = ps(`@(Get-CimInstance Win32_Process -Filter "Name='OpenNull.exe'" | Where-Object { $_.CommandLine -like '*${profileDir}*' -and $_.CommandLine -like '*--type=renderer*' }).Count`);
  // Electron's error box: a window of the process itself (Windows titles it "Error").
  const dialogShown = ps(`@(Get-Process -Id ${child.pid} -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero -and $_.MainWindowTitle -ne '' }).Count`);
  check(`does not start with ${refused} (message shown, no page process, no debugging port)`, !open && renderers === '0' && dialogShown === '1', { open, renderers: Number(renderers), dialogShown: dialogShown === '1' });
  killByPort(port);
  try {
    execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } catch {
    /* already gone */
  }
  await sleep(1500);
  rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
