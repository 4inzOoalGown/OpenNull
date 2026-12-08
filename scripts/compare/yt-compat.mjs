// YouTube playback compatibility, the same steps in every browser. Each scenario reports what was
// observed, never what was expected; a step the browser does not offer is reported as "not supported".
//
//   node scripts/compare/yt-compat.mjs --browsers opennull,brave,firefox,edge --scenarios embed,subtitles,pip,speed,seek,quality,hdr,midroll,longplay \
//        [--caption-video ID] [--hdr-video ID] [--midroll-video ID --midroll-offsets 600000,1200000] [--longplay-minutes 5] --out docs/reports/youtube-compat.json
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { browserCatalog, consentDialogOpen, keepDisplayAwake, launch, machineInfo, settleConsent, sleep, waitFor } from './lib.mjs';
import { SAMPLER, openVideo, player, read } from './yt-common.mjs';

const arg = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : process.argv[index + 1];
};
const browsers = arg('--browsers', 'opennull,brave,firefox,edge').split(',');
const scenarios = new Set(arg('--scenarios', 'embed,subtitles,pip,speed,seek,quality,hdr,longplay').split(','));
const out = arg('--out', join('docs', 'reports', 'youtube-compat.json'));
const catalog = browserCatalog(arg('--portable', join(tmpdir(), 'on-browsers')));
const settings = arg('--opennull-settings', null);
const BASE_VIDEO = arg('--video', 'aqz-KE-bpKQ');
const CAPTION_VIDEO = arg('--caption-video', null);
const HDR_VIDEO = arg('--hdr-video', null);
const MIDROLL_VIDEO = arg('--midroll-video', null);
const MIDROLL_OFFSETS = (arg('--midroll-offsets', '') || '').split(',').filter(Boolean).map(Number);
const LONGPLAY_MINUTES = Number(arg('--longplay-minutes', '5'));

const STATS = player(`const s = p.getStatsForNerds ? p.getStatsForNerds() : null; const v = p.querySelector('video'); const q = v && v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : null;
  return { codecs: s && s.codecs, dims: s && s.dims_and_frames, color: s && s.color, resolution: s && s.resolution, quality: p.getPlaybackQuality ? p.getPlaybackQuality() : null,
    height: v ? v.videoHeight : null, time: v ? v.currentTime : null, paused: v ? v.paused : null, rate: v ? v.playbackRate : null, frames: q ? q.totalVideoFrames : null, dropped: q ? q.droppedVideoFrames : null };`);

/** Embedded player on a local page, read through YouTube's own IFrame API (works across origins in every browser). */
function embedServer(videoId) {
  const html = `<!doctype html><title>embed test</title><div id="p"></div>
<script>window.state = { ready: false, states: [], error: null };
function onYouTubeIframeAPIReady() { window.yt = new YT.Player('p', { width: 960, height: 540, videoId: '${videoId}', playerVars: { autoplay: 1, mute: 1, playsinline: 1 },
  events: { onReady: (e) => { window.state.ready = true; e.target.mute(); e.target.playVideo(); }, onStateChange: (e) => window.state.states.push([Math.round(performance.now()), e.data]), onError: (e) => { window.state.error = e.data; } } }); }</script>
<script src="https://www.youtube.com/iframe_api"></script>`;
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}/embed.html` })));
}

async function embed(page) {
  const { server, url } = await embedServer(BASE_VIDEO);
  try {
    await page.navigate(url);
    await sleep(12_000);
    const s = await page.evaluate(`(() => ({ ready: window.state.ready, error: window.state.error, states: window.state.states, time: window.yt && window.yt.getCurrentTime ? window.yt.getCurrentTime() : null, playerState: window.yt && window.yt.getPlayerState ? window.yt.getPlayerState() : null }))()`);
    // State 1 = playing; time advancing shows real playback.
    return { ...s, playing: s.playerState === 1 && (s.time ?? 0) > 1 };
  } finally {
    server.close();
  }
}

async function subtitles(page) {
  if (!CAPTION_VIDEO) return { skipped: 'no video with captions given (--caption-video)' };
  await openVideo(page, `https://www.youtube.com/watch?v=${CAPTION_VIDEO}`, 30_000);
  const tracks = await page.evaluate(player(`p.loadModule && p.loadModule('captions'); const t = (p.getOption && p.getOption('captions', 'tracklist')) || []; return t.map((x) => x.languageCode);`)).catch(() => null);
  await page.evaluate(player(`const t = (p.getOption && p.getOption('captions', 'tracklist')) || []; if (t[0]) p.setOption('captions', 'track', t[0]); else if (p.toggleSubtitlesOn) p.toggleSubtitlesOn(); return true;`)).catch(() => null);
  const shown = await waitFor(() => page.evaluate(`(() => { const s = document.querySelector('.ytp-caption-segment'); return s && s.textContent.trim() ? s.textContent.trim().slice(0, 40) : null; })()`), 'caption text', 25_000, 500).catch(() => null);
  return { tracks, captionTextShown: !!shown, sample: shown };
}

async function pip(page, browser) {
  await openVideo(page, `https://www.youtube.com/watch?v=${BASE_VIDEO}`, 30_000);
  await sleep(3000);
  const supported = await page.evaluate(`'pictureInPictureEnabled' in document && document.pictureInPictureEnabled === true`).catch(() => false);
  if (!supported) return { supported: false, note: 'the browser does not offer the Picture-in-Picture web API to pages' };
  // A real user gesture is required; Chromium's debugging protocol can mark an evaluation as one.
  const entered = browser.spec.kind === 'cdp'
    ? await page.send('Runtime.evaluate', { expression: `document.querySelector('#movie_player video').requestPictureInPicture().then(() => true, (e) => 'error: ' + e.message)`, awaitPromise: true, userGesture: true, returnByValue: true }).then((r) => r.result?.value)
    : 'not attempted (no user-gesture evaluation in this protocol)';
  await sleep(4000);
  const during = await page.evaluate(`(() => { const v = document.querySelector('#movie_player video'); return { pipElement: !!document.pictureInPictureElement, time: v && v.currentTime, paused: v && v.paused }; })()`);
  await sleep(4000);
  const later = await page.evaluate(`(() => { const v = document.querySelector('#movie_player video'); return { time: v && v.currentTime }; })()`);
  await page.evaluate(`document.pictureInPictureElement ? document.exitPictureInPicture().then(() => true) : false`).catch(() => null);
  await sleep(1500);
  const left = await page.evaluate(`!document.pictureInPictureElement`).catch(() => null);
  return { supported: true, entered, pipActive: during.pipElement, advancedInPip: later.time > during.time + 2, left };
}

async function speed(page) {
  await openVideo(page, `https://www.youtube.com/watch?v=${BASE_VIDEO}`, 30_000);
  await sleep(3000);
  const rows = [];
  for (const rate of [2, 0.5, 1]) {
    await page.evaluate(player(`p.setPlaybackRate(${rate}); return true;`));
    await sleep(1000);
    const a = await page.evaluate(STATS);
    const t0 = Date.now();
    await sleep(5000);
    const b = await page.evaluate(STATS);
    rows.push({ requested: rate, elementRate: b.rate, mediaSecondsPerSecond: +((b.time - a.time) / ((Date.now() - t0) / 1000)).toFixed(2) });
  }
  return rows;
}

async function seek(page) {
  await openVideo(page, `https://www.youtube.com/watch?v=${BASE_VIDEO}`, 30_000);
  await sleep(2000);
  const rows = [];
  for (const target of [300, 60, 500]) {
    const t0 = Date.now();
    await page.evaluate(player(`p.seekTo(${target}, true); return true;`));
    const resumed = await waitFor(async () => {
      const s = await page.evaluate(STATS);
      return s && !s.paused && s.time > target + 0.5 ? Date.now() - t0 : null;
    }, `seek ${target}`, 20_000, 100).catch(() => null);
    rows.push({ target, playingAgainAfterMs: resumed });
    await sleep(2000);
  }
  return rows;
}

/** Highest qualities, 60 fps and the codec the browser receives, on a 2160p60 video. */
async function quality(page, videoId) {
  await openVideo(page, `https://www.youtube.com/watch?v=${videoId}`, 30_000);
  await sleep(2000);
  const available = await page.evaluate(player(`return p.getAvailableQualityLevels ? p.getAvailableQualityLevels() : null;`)).catch(() => null);
  const rows = [];
  for (const q of ['hd2160', 'hd1440', 'hd1080', 'hd720']) {
    if (!available?.includes(q)) {
      rows.push({ quality: q, offered: false });
      continue;
    }
    await page.evaluate(player(`p.setPlaybackQualityRange('${q}', '${q}'); return true;`));
    const expected = { hd2160: 2160, hd1440: 1440, hd1080: 1080, hd720: 720 }[q];
    const reached = await waitFor(async () => {
      const s = await page.evaluate(STATS);
      return s && s.height >= expected * 0.9 ? s : null;
    }, q, 25_000, 500).catch(() => null);
    if (!reached) {
      rows.push({ quality: q, offered: true, reached: false, ...(await page.evaluate(STATS).catch(() => ({}))) });
      continue;
    }
    // Ten seconds of playback at this quality: frames rendered and dropped in that window.
    const a = await page.evaluate(STATS);
    await sleep(10_000);
    const b = await page.evaluate(STATS);
    const frames = b.frames - a.frames;
    rows.push({ quality: q, offered: true, reached: true, codecs: b.codecs, color: b.color, dims: b.dims, framesIn10s: frames, droppedIn10s: b.dropped - a.dropped, droppedPercent: frames > 0 ? +((100 * (b.dropped - a.dropped)) / frames).toFixed(2) : null });
  }
  return { videoId, available, rows };
}

async function midroll(page) {
  if (!MIDROLL_VIDEO || MIDROLL_OFFSETS.length === 0) return { skipped: 'no video with known mid-roll positions given (--midroll-video, --midroll-offsets from a run without blocker)' };
  await openVideo(page, `https://www.youtube.com/watch?v=${MIDROLL_VIDEO}`, 30_000);
  const rows = [];
  for (const offsetMs of MIDROLL_OFFSETS) {
    const before = (await read(page))?.adMs ?? 0;
    // Start a few seconds before the announced break and play through it.
    await page.evaluate(player(`p.seekTo(${Math.max(0, offsetMs / 1000 - 6)}, true); p.playVideo(); return true;`));
    await sleep(25_000);
    const m = await read(page);
    rows.push({ offsetMs, adSeconds: Math.round((m.adMs - before) / 100) / 10, positionAfter: Math.round(m.time), passedBreak: m.time > offsetMs / 1000 + 5, paused: m.paused });
  }
  return { videoId: MIDROLL_VIDEO, rows };
}

async function longplay(page) {
  await openVideo(page, `https://www.youtube.com/watch?v=${BASE_VIDEO}`, 30_000);
  await sleep(2000);
  const a = await page.evaluate(STATS);
  const startAd = (await read(page))?.adMs ?? 0;
  const samples = [];
  const end = Date.now() + LONGPLAY_MINUTES * 60_000;
  while (Date.now() < end) {
    await sleep(30_000);
    const s = await page.evaluate(STATS).catch(() => null);
    if (s) samples.push({ t: s.time, dropped: s.dropped, frames: s.frames, paused: s.paused });
  }
  const b = await page.evaluate(STATS);
  const m = await read(page);
  const wall = LONGPLAY_MINUTES * 60;
  return {
    minutes: LONGPLAY_MINUTES, mediaSecondsPlayed: Math.round(b.time - a.time), wallSeconds: wall, stallSeconds: Math.max(0, Math.round(wall - (b.time - a.time))),
    frames: b.frames - a.frames, dropped: b.dropped - a.dropped, droppedPercent: b.frames - a.frames > 0 ? +((100 * (b.dropped - a.dropped)) / (b.frames - a.frames)).toFixed(2) : null,
    adSeconds: Math.round((m.adMs - startAd) / 100) / 10, codecs: b.codecs, height: b.height, pausedSamples: samples.filter((s) => s.paused).length,
  };
}

const report = { date: new Date().toISOString(), machine: machineInfo(), videos: { base: BASE_VIDEO, captions: CAPTION_VIDEO, hdr: HDR_VIDEO, midroll: MIDROLL_VIDEO, midrollOffsets: MIDROLL_OFFSETS }, browsers: {} };
mkdirSync(dirname(out), { recursive: true });
const releaseDisplay = keepDisplayAwake();
for (const id of browsers) {
  const spec = catalog[id];
  const entry = { label: spec.label };
  report.browsers[id] = entry;
  console.log(`\n=== ${spec.label}`);
  let browser;
  try {
    browser = await launch(spec, { url: 'https://www.youtube.com/', settingsPatch: id === 'opennull' && settings ? JSON.parse(settings) : undefined });
    entry.version = browser.version;
    const { page } = browser;
    await page.addStartupScript(SAMPLER);
    await sleep(3000);
    await settleConsent(page);
    await sleep(id === 'brave' ? 75_000 : id === 'firefox' ? 40_000 : 8000);
    if (await consentDialogOpen(page)) throw new Error('consent dialog still open');
    browser.onTop(true);
    entry.viewport = await browser.normalizeSize();
    const run = async (name, fn) => {
      if (!scenarios.has(name)) return;
      entry[name] = await fn().catch((e) => ({ error: e.message }));
      console.log(`  ${name}: ${JSON.stringify(entry[name]).slice(0, 700)}`);
      writeFileSync(out, JSON.stringify(report, null, 1));
    };
    await run('embed', () => embed(page));
    await run('subtitles', () => subtitles(page));
    await run('pip', () => pip(page, browser));
    await run('speed', () => speed(page));
    await run('seek', () => seek(page));
    await run('quality', () => quality(page, HDR_VIDEO ?? BASE_VIDEO));
    await run('midroll', () => midroll(page));
    await run('longplay', () => longplay(page));
  } catch (error) {
    entry.error = error.message;
    console.log(`  FAILED: ${error.message}`);
  } finally {
    browser?.onTop(false);
    await browser?.close().catch(() => undefined);
  }
  writeFileSync(out, JSON.stringify(report, null, 1));
}
releaseDisplay();
