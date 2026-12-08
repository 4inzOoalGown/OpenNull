// YouTube start-up benchmark with randomised order, separate cold and warm starts, and full statistics.
//
//   OPENNULL_APP_DIR=<snapshot> node scripts/compare/yt-bench.mjs --configs opennull,opennull-nomodule,opennull010,brave,firefox,edge \
//        --launches 20 --warm 3 --seed 20261208 --out docs/reports/youtube-performance.json [--resume]
//
// How it works
//   1. Preparation, once per configuration: a profile is created, the consent dialog is answered with
//      "reject all", the blocker gets time to set itself up (Brave downloads its lists, uBlock Origin
//      compiles them), the player's quality preference is set to 1080p (same for every browser), and one
//      video outside the test set is played. Afterwards every cache folder is deleted from that profile.
//   2. Blocks: one block = one browser start with a fresh copy of the prepared profile, then one cold view
//      (first watch page after the start, empty HTTP cache) and `--warm` warm views (browser running,
//      player script cached). All blocks of all configurations are shuffled with a seeded generator, so
//      changes of the network or of YouTube over time hit every configuration alike.
//   3. Each view: navigation to the watch page, sampling until 5 s of the video have played (or 45 s passed).
//
// Responsible use: one browser and one tab at a time, a video every ~15 s – comparable to a person
// zapping through videos. Nobody is signed in.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { browserCatalog, consentDialogOpen, keepDisplayAwake, launch, machineInfo, settleConsent, sleep } from './lib.mjs';
import { SAMPLER, classifyNetwork, openVideo, read, readPhases } from './yt-common.mjs';
import { shuffled, statistics } from './stats.mjs';

const arg = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : process.argv[index + 1];
};
const CONFIGS = {
  opennull: { browser: 'opennull', label: 'OpenNull 0.2.0-dev, YouTube module on' },
  'opennull-nomodule': { browser: 'opennull', label: 'OpenNull 0.2.0-dev, YouTube module off', settings: { youtube: { module: false } } },
  opennull010: { browser: 'opennull010', label: 'OpenNull 0.1.0 (previous release)' },
  brave: { browser: 'brave', label: 'Brave (standard protection)' },
  firefox: { browser: 'firefox', label: 'Firefox + uBlock Origin (default lists)' },
  edge: { browser: 'edge', label: 'Microsoft Edge without blocker (reference)' },
};
const configs = arg('--configs', Object.keys(CONFIGS).join(',')).split(',');
const launches = Number(arg('--launches', '20'));
const warm = Number(arg('--warm', '3'));
const seed = Number(arg('--seed', '20261208'));
const out = arg('--out', join('docs', 'reports', 'youtube-performance.json'));
const work = arg('--work', join(tmpdir(), 'on-bench', 'yt-bench'));
const resume = process.argv.includes('--resume');
const quality = Number(arg('--quality', '1080'));
const catalog = browserCatalog(arg('--portable', join(tmpdir(), 'on-browsers')));
const VIDEOS = arg('--videos', 'kJQP7kiw5Fk,9bZkp7q19f0,JGwWNGJdvx8,OPf0YbXqDm0').split(',');
const PREPARE_VIDEO = 'aqz-KE-bpKQ';
const VIEW_LIMIT_MS = 45_000;

const CACHE_DIRS = new Set(['Cache', 'Code Cache', 'GPUCache', 'GrShaderCache', 'ShaderCache', 'GraphiteDawnCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'CacheStorage', 'cache2', 'startupCache', 'jumpListCache', 'thumbnails']);
function stripCaches(dir) {
  let removed = 0;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    let stat;
    try {
      stat = statSync(path);
    } catch {
      continue;
    }
    if (!stat.isDirectory()) continue;
    if (CACHE_DIRS.has(name)) {
      rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
      removed++;
    } else removed += stripCaches(path);
  }
  return removed;
}

const QUALITY_PREF = `(() => {
  const now = Date.now();
  localStorage.setItem('yt-player-quality', JSON.stringify({ data: JSON.stringify({ quality: ${quality}, previousQuality: ${quality} }), expiration: now + 365 * 864e5, creation: now }));
  return localStorage.getItem('yt-player-quality');
})()`;

async function prepare(id) {
  const config = CONFIGS[id];
  const spec = catalog[config.browser];
  const template = join(work, `template-${id}`);
  if (existsSync(join(template, '.prepared'))) return template;
  rmSync(template, { recursive: true, force: true });
  mkdirSync(template, { recursive: true });
  console.log(`prepare ${id}`);
  const browser = await launch(spec, { url: 'https://www.youtube.com/', profileDir: template, settingsPatch: config.settings });
  try {
    const { page } = browser;
    await sleep(3000);
    await settleConsent(page);
    await sleep(config.browser === 'brave' ? 75_000 : config.browser === 'firefox' ? 40_000 : 8000);
    if (await consentDialogOpen(page)) throw new Error('consent dialog still open after preparation');
    await page.evaluate(QUALITY_PREF);
    await openVideo(page, `https://www.youtube.com/watch?v=${PREPARE_VIDEO}`, 30_000);
    await sleep(10_000);
  } finally {
    await browser.close();
  }
  const removed = stripCaches(template);
  writeFileSync(join(template, '.prepared'), JSON.stringify({ at: new Date().toISOString(), removedCacheDirs: removed }));
  return template;
}

async function view(page, videoId, kind, network) {
  const from = network ? network().length : 0;
  const wall = Date.now();
  let nudged = false;
  let error = null;
  try {
    nudged = await openVideo(page, `https://www.youtube.com/watch?v=${videoId}`, 30_000);
  } catch (e) {
    error = e.message;
  }
  let m = await read(page).catch(() => null);
  while (Date.now() - wall < VIEW_LIMIT_MS && !(m && m.firstContentAt !== null && m.time > 5)) {
    await sleep(250);
    m = await read(page).catch(() => m);
  }
  const phases = await readPhases(page).catch(() => null);
  const playerError = await page.evaluate(`(() => { const e = document.querySelector('.ytp-error-content-wrap'); return e && e.getBoundingClientRect().height > 0 ? (e.innerText || 'error').slice(0, 120) : null; })()`).catch(() => null);
  const quality = await page.evaluate(`(() => { const v = document.querySelector('#movie_player video'); const q = v && v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : null; return { height: v ? v.videoHeight : null, frames: q ? q.totalVideoFrames : null, dropped: q ? q.droppedVideoFrames : null }; })()`).catch(() => null);
  const effective = m?.reached3sAt != null ? m.reached3sAt - 3000 : null;
  return {
    kind, videoId, at: new Date(wall).toISOString(), error, startedByScript: nudged, playerError, enforcement: m?.enforcement ?? null,
    effectiveStartMs: effective, firstContentMs: m?.firstContentAt ?? null, adSeconds: m ? Math.round(m.adMs / 100) / 10 : null,
    hiddenSamples: m?.hiddenSamples ?? null, video: quality, phases, network: network ? classifyNetwork(network().slice(from), m ? m.adMs / 1000 : 0) : null,
  };
}

async function runBlock(block, report) {
  const config = CONFIGS[block.config];
  const spec = catalog[config.browser];
  const template = await prepare(block.config);
  const profileDir = join(work, `run-${block.config}-${block.index}`);
  rmSync(profileDir, { recursive: true, force: true });
  cpSync(template, profileDir, { recursive: true });
  const entry = { ...block, views: [] };
  let browser;
  try {
    const started = Date.now();
    browser = await launch(spec, { url: 'https://example.com/', profileDir });
    entry.launchMs = Date.now() - started;
    entry.version = browser.version;
    const { page } = browser;
    await page.addStartupScript(SAMPLER);
    browser.onTop(true);
    entry.viewport = await browser.normalizeSize();
    await sleep(3000);
    const network = await page.recordNetwork().catch(() => null);
    const order = [VIDEOS[block.index % VIDEOS.length], ...VIDEOS.filter((_, i) => i !== block.index % VIDEOS.length)].slice(0, 1 + warm);
    for (let i = 0; i < order.length; i++) entry.views.push(await view(page, order[i], i === 0 ? 'cold' : 'warm', network));
  } catch (error) {
    entry.error = error instanceof Error ? error.message : String(error);
  } finally {
    browser?.onTop(false);
    await browser?.close().catch(() => undefined);
    rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
  report.blocks.push(entry);
  const v = entry.views;
  console.log(`${new Date().toISOString().slice(11, 19)} ${block.config.padEnd(18)} #${String(block.index).padStart(2)}  ${entry.error ? 'FAILED ' + entry.error : v.map((x) => `${x.kind[0]}:${x.effectiveStartMs ?? 'x'}/${x.video?.height ?? '?'}p`).join(' ')}`);
}

function summarise(report) {
  const summary = {};
  for (const id of configs) {
    const blocks = report.blocks.filter((b) => b.config === id);
    const views = blocks.flatMap((b) => (b.error ? [{ kind: 'cold', failedLaunch: true }] : b.views));
    const per = (kind) => {
      const vs = views.filter((v) => v.kind === kind);
      const started = (v) => (v.failedLaunch || v.error || v.playerError || v.enforcement ? null : v.effectiveStartMs);
      const phase = (pick) => statistics(vs.map((v) => { try { const x = pick(v.phases); return typeof x === 'number' ? x : null; } catch { return null; } })).median ?? null;
      const heights = {};
      for (const v of vs) heights[v.video?.height ?? 'none'] = (heights[v.video?.height ?? 'none'] ?? 0) + 1;
      return {
        effectiveStartMs: statistics(vs.map(started)),
        firstFrameMs: statistics(vs.map((v) => v.phases?.firstFrameAt ?? null)),
        failures: { notStartedInTime: vs.filter((v) => !v.failedLaunch && v.effectiveStartMs === null).length, launchFailed: vs.filter((v) => v.failedLaunch).length, playerErrors: vs.filter((v) => v.playerError).length, enforcement: vs.filter((v) => v.enforcement).length, startedByScript: vs.filter((v) => v.startedByScript).length },
        withAds: vs.filter((v) => (v.adSeconds ?? 0) > 0).length, adSeconds: Math.round(vs.reduce((a, v) => a + (v.adSeconds ?? 0), 0)),
        networkCategories: vs.reduce((acc, v) => { const c = v.network?.category ?? 'n/a'; acc[c] = (acc[c] ?? 0) + 1; return acc; }, {}),
        adMediaKB: vs.reduce((a, v) => a + (v.network?.adMedia.kB ?? 0), 0),
        videoHeights: heights,
        phaseMediansMs: {
          ttfb: phase((p) => p.nav.ttfb), documentEnd: phase((p) => p.nav.responseEnd), domInteractive: phase((p) => p.nav.domInteractive), dns: phase((p) => p.nav.dns), tls: phase((p) => p.nav.tls),
          playerScriptEnd: phase((p) => p.playerJs.end), playerElement: phase((p) => p.playerAt), firstVideoRequest: phase((p) => p.firstVideoRequest.start), loadedmetadata: phase((p) => p.media.loadedmetadata),
          canplay: phase((p) => p.media.canplay), firstFrame: phase((p) => p.firstFrameAt), playing: phase((p) => p.media.playing), threeSeconds: phase((p) => p.reached3sAt),
          bufferingBefore3s: phase((p) => p.buffering.ms), videoRequestsBefore3s: phase((p) => p.videoRequestsBefore3s), mainThreadLongFramesMs: phase((p) => p.mainThread.ms), mainThreadBlockingMs: phase((p) => p.mainThread.blockingMs),
        },
      };
    };
    summary[id] = { label: CONFIGS[id].label, blocks: blocks.length, cold: per('cold'), warm: per('warm') };
  }
  return summary;
}

mkdirSync(work, { recursive: true });
mkdirSync(dirname(out), { recursive: true });
const schedule = shuffled(configs.flatMap((config) => Array.from({ length: launches }, (_, index) => ({ config, index }))), seed);
let report = {
  date: new Date().toISOString(), machine: machineInfo(), seed, launches, warmViewsPerLaunch: warm, videos: VIDEOS, quality,
  app: process.env.OPENNULL_APP_DIR ? JSON.parse(readFileSync(join(process.env.OPENNULL_APP_DIR, 'SNAPSHOT.json'), 'utf8')) : 'source tree',
  method: 'See the header of scripts/compare/yt-bench.mjs. Effective start = moment 3 s of the video had played minus 3 s, from the start of the navigation (performance.now of the watch document). A view counts as failed when the video did not start within 45 s, showed a player error or an ad-blocker notice; failures are excluded from the time statistics and reported as failure rate. Percentiles: nearest rank. sd: sample standard deviation.',
  schedule: schedule.map((b) => `${b.config}#${b.index}`), blocks: [],
};
if (resume && existsSync(out)) {
  const previous = JSON.parse(readFileSync(out, 'utf8'));
  if (previous.seed === seed && previous.launches === launches) report = { ...previous, resumedAt: new Date().toISOString() };
}
const releaseDisplay = keepDisplayAwake();
try {
  for (const block of schedule) {
    if (report.blocks.some((b) => b.config === block.config && b.index === block.index && !b.error)) continue;
    report.blocks = report.blocks.filter((b) => !(b.config === block.config && b.index === block.index));
    await runBlock(block, report);
    report.summary = summarise(report);
    writeFileSync(out, JSON.stringify(report, null, 1));
  }
} finally {
  releaseDisplay();
}
report.finished = new Date().toISOString();
report.summary = summarise(report);
writeFileSync(out, JSON.stringify(report, null, 1));
console.log(JSON.stringify(Object.fromEntries(Object.entries(report.summary).map(([k, v]) => [k, { cold: v.cold.effectiveStartMs, warm: v.warm.effectiveStartMs }])), null, 1));
