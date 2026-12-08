// Smoke test of a packaged build (installed or unpacked OpenNull.exe) with a temporary profile:
// filter status, a public ad-test page, a YouTube video, clean exit and session restore.
//   node scripts/compare/smoke-packaged.mjs <path to OpenNull.exe> [--out result.json]
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { keepDisplayAwake, launch, settleConsent, sleep, waitFor } from './lib.mjs';
import { SAMPLER, read } from './yt-common.mjs';

const exe = process.argv[2];
const outIndex = process.argv.indexOf('--out');
if (!exe || !existsSync(exe)) throw new Error(`OpenNull.exe not found: ${exe}`);
// --portable: the portable build keeps its profile next to the executable ("OpenNull-Data") and ignores
// --user-data-dir; run it from a folder of its own.
const portable = process.argv.includes('--portable');
const profileDir = portable ? join(dirname(exe), 'OpenNull-Data') : mkdtempSync(join(tmpdir(), 'smoke-'));
const result = { exe, date: new Date().toISOString(), checks: [] };
const check = (name, ok, detail) => {
  result.checks.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? `  ${JSON.stringify(detail).slice(0, 300)}` : ''}`);
};
const release = keepDisplayAwake();
const spec = { label: 'OpenNull (packaged)', kind: 'cdp', exe, opennull: true };
let browser;
try {
  // ---------------------------------------------------------------- first start
  browser = await launch(spec, { url: 'https://example.com/', profileDir, settingsPatch: { general: { restoreSession: true } } });
  const { page } = browser;
  await sleep(2000);
  const info = await browser.invoke('app.info');
  const sameDir = (a, b) => String(a ?? '').replace(/[\\/]+$/, '').toLowerCase() === String(b).replace(/[\\/]+$/, '').toLowerCase();
  check('uses the temporary test profile', sameDir(info?.userDataPath, profileDir), { userDataPath: info?.userDataPath, files: readdirSync(profileDir).length });
  if (!sameDir(info?.userDataPath, profileDir)) throw new Error('not the test profile – stopping so no real profile is touched');
  check('version of the package', String(info?.version ?? '').startsWith('0.2.0-dev'), { version: info?.version, electron: info?.electron, chromium: info?.chromium });
  const status = await browser.invoke('adblock.status');
  check('filters active right after the first start', status?.ready === true, { source: status?.source, ready: status?.ready, lists: status?.lists?.length ?? status?.listCount, lastError: status?.lastError ?? null });
  check('scriptlet library loaded and verified', (status?.scriptlets?.count ?? 0) > 0, status?.scriptlets ? { count: status.scriptlets.count, uboTag: status.scriptlets.uboTag } : null);
  check('filter snapshot shipped with the package', (status?.baselineDate ?? 0) > 0 && status?.networkFilters > 100_000, { baselineDate: status?.baselineDate ? new Date(status.baselineDate).toISOString() : null, networkFilters: status?.networkFilters, cosmeticFilters: status?.cosmeticFilters });
  check('page renders', (await page.evaluate('document.title')) === 'Example Domain');

  // ---------------------------------------------------------------- a real, ad-heavy news site
  // (The formerly used public ad-test page d3ward.github.io/toolz/adblock is archived and runs no tests any more.)
  const network = await page.recordNetwork();
  await page.navigate('https://www.20min.ch/');
  await sleep(15_000);
  const title = await page.evaluate('document.title').catch(() => '');
  const totals = (await browser.invoke('stats.get'))?.totals ?? {};
  const requests = network();
  check('news site 20min.ch loads, ads and trackers are blocked', title.length > 0 && (totals.ads ?? 0) + (totals.trackers ?? 0) > 0, { title: title.slice(0, 60), blocked: { ads: totals.ads, trackers: totals.trackers }, requests: requests.length, stoppedInPage: requests.filter((r) => r.blocked).length });

  // ---------------------------------------------------------------- YouTube
  await page.addStartupScript(SAMPLER);
  await page.navigate('https://www.youtube.com/');
  await sleep(3000);
  await settleConsent(page);
  await page.navigate('https://www.youtube.com/watch?v=kJQP7kiw5Fk');
  const m = await waitFor(async () => {
    const s = await read(page).catch(() => null);
    return s && s.reached3sAt !== null ? s : null;
  }, 'YouTube video plays 3 s', 45_000, 500).catch(() => null);
  const last = m ?? (await read(page).catch(() => null));
  check('YouTube video starts without ads', m !== null && (last?.adMs ?? 1) === 0 && !last?.enforcement, { startMs: m ? m.reached3sAt - 3000 : null, adSeconds: last ? Math.round(last.adMs / 100) / 10 : null, enforcement: last?.enforcement ?? null, height: last?.height ?? null });

  // ---------------------------------------------------------------- clean exit
  await page.navigate('https://example.com/');
  await sleep(2500);
  await browser.page.connection.send('Browser.close').catch(() => undefined);
  const exited = await waitFor(() => browser.exited, 'process exit', 20_000, 200).catch(() => null);
  check('closes cleanly', exited !== null, exited);
  await sleep(1500);

  // ---------------------------------------------------------------- restart with session restore
  // Without "--no-session-restore" this time.
  browser = await launch(spec, { url: 'https://example.org/', profileDir, sessionRestore: true });
  await sleep(4000);
  const { targetInfos } = await browser.page.connection.send('Target.getTargets');
  const pages = targetInfos.filter((t) => t.type === 'page' && /^https?:/.test(t.url)).map((t) => t.url);
  check('previous session restored after the restart', pages.some((u) => u.startsWith('https://example.com/')), pages);
  const status2 = await browser.invoke('adblock.status');
  check('filters from the profile cache on the second start', status2?.ready === true, { source: status2?.source, loadMs: status2?.loadMs });
} catch (error) {
  check('run completed', false, error instanceof Error ? error.message : String(error));
} finally {
  await browser?.close().catch(() => undefined);
  release();
  rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
const failed = result.checks.filter((c) => !c.ok).length;
console.log(`\n${result.checks.length - failed} passed, ${failed} failed`);
if (outIndex !== -1) writeFileSync(process.argv[outIndex + 1], JSON.stringify(result, null, 1));
process.exit(failed ? 1 : 0);
