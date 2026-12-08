// Public ad-blocking test pages, opened the same way in each browser with a fresh temporary profile:
// page text (where the score is), a full-page screenshot, and the requests the browser stopped.
//   node scripts/compare/adblock-testsites.mjs --browsers opennull-installed,brave,firefox [--out dir]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { browserCatalog, keepDisplayAwake, launch, sleep } from './lib.mjs';

const arg = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : process.argv[index + 1];
};
const out = arg('--out', join(tmpdir(), 'on-bench', 'testsites'));
const catalog = {
  ...browserCatalog(arg('--portable', join(tmpdir(), 'on-browsers'))),
  'opennull-installed': { label: 'OpenNull (installed package)', kind: 'cdp', exe: join(process.env.LOCALAPPDATA, 'Programs', 'OpenNull', 'OpenNull.exe'), opennull: true },
};
const browsers = arg('--browsers', 'opennull-installed').split(',');
const SITES = [
  { id: 'turtlecute', url: 'https://adblock.turtlecute.org/', wait: 30_000 },
  { id: 'adblock-tester', url: 'https://adblock-tester.com/', wait: 30_000 },
  { id: 'canyoublockit', url: 'https://canyoublockit.com/', wait: 15_000 },
  // The home page itself shows no ads; this page is filled with ad formats of large ad networks.
  { id: 'canyoublockit-extreme', url: 'https://canyoublockit.com/extreme-test/', wait: 25_000 },
].filter((s) => !arg('--sites', null) || arg('--sites', '').split(',').includes(s.id));
mkdirSync(out, { recursive: true });
const release = keepDisplayAwake();
const report = { date: new Date().toISOString(), browsers: {} };
for (const id of browsers) {
  const spec = catalog[id];
  const entry = (report.browsers[id] = { label: spec.label, sites: {} });
  let browser;
  try {
    browser = await launch(spec, { url: 'https://example.com/' });
    entry.version = browser.version;
    // Blockers of a fresh profile need a moment (Brave fetches its lists, uBlock Origin compiles them).
    await sleep(id === 'brave' ? 75_000 : id === 'firefox' ? 40_000 : 3000);
    browser.onTop(true);
    await browser.normalizeSize();
    const { page } = browser;
    const network = await page.recordNetwork().catch(() => null);
    for (const site of SITES) {
      const from = network ? network().length : 0;
      await page.navigate(site.url);
      await sleep(site.wait);
      const text = await page.evaluate('document.body ? document.body.innerText : ""').catch((e) => `error: ${e.message}`);
      const requests = network ? network().slice(from) : [];
      let shot = null;
      if (spec.kind === 'cdp') {
        const metrics = await page.send('Page.getLayoutMetrics').catch(() => null);
        const height = Math.min(9000, Math.ceil(metrics?.cssContentSize?.height ?? 2000));
        const r = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: Math.ceil(metrics?.cssLayoutViewport?.clientWidth ?? 1400), height, scale: 0.6 } }).catch(() => null);
        if (r?.data) writeFileSync((shot = join(out, `${id}-${site.id}.png`)), Buffer.from(r.data, 'base64'));
      } else {
        const r = await browser.page.connection.send('browsingContext.captureScreenshot', { context: page.context, origin: 'document' }).catch(() => null);
        if (r?.data) writeFileSync((shot = join(out, `${id}-${site.id}.png`)), Buffer.from(r.data, 'base64'));
      }
      writeFileSync(join(out, `${id}-${site.id}.txt`), text);
      entry.sites[site.id] = { url: site.url, requests: requests.length, stopped: requests.filter((r) => r.blocked).length, screenshot: shot, textFile: join(out, `${id}-${site.id}.txt`) };
      console.log(`${id} ${site.id}: requests ${requests.length}, stopped ${requests.filter((r) => r.blocked).length}`);
    }
  } catch (error) {
    entry.error = error instanceof Error ? error.message : String(error);
    console.log(`${id}: FAILED ${entry.error}`);
  } finally {
    browser?.onTop(false);
    await browser?.close().catch(() => undefined);
  }
}
writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 1));
release();
